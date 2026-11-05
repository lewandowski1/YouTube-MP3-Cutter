// Owns the connection to the native helper so a download keeps running after the popup closes.
// The current job lives in chrome.storage.session, which the popup and player buttons render from.
import { HOST, friendlyError } from './common.js';

let port = null;
let job = null;

// The player buttons (a content script) share the job and per-video times with the popup.
const sessionShared = chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });

// Content scripts only arrive with a page load, so add them to YouTube tabs that are already open.
chrome.runtime.onInstalled.addListener(async () => {
  for (const tab of await chrome.tabs.query({ url: 'https://www.youtube.com/*' })) {
    const target = { tabId: tab.id };
    chrome.scripting.insertCSS({ target, files: ['content.css'] }).catch(() => {});
    chrome.scripting.executeScript({ target, files: ['player-bridge.js'], world: 'MAIN' }).catch(() => {});
    chrome.scripting.executeScript({ target, files: ['content.js'] }).catch(() => {});
  }
});

// A job still marked as running when the worker starts has lost its helper connection.
chrome.storage.session.get('job').then(({ job: stored }) => {
  if (stored?.status === 'running' && !port) {
    chrome.storage.session.set({ job: { ...stored, status: 'error', error: 'The download was interrupted.' } });
  }
});

function update(patch) {
  job = { ...job, ...patch };
  chrome.storage.session.set({ job });
}

function startJob({ url, start, end, title, format }) {
  if (port) return { ok: false, error: 'A download is already running.' };

  job = { id: Date.now(), status: 'running', phase: 'starting', percent: 0, url, title, start, end, format };
  chrome.storage.session.set({ job });

  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message;
    port = null;
    if (job?.status === 'running') update({ status: 'error', error: friendlyError(reason) });
  });
  port.postMessage({ action: 'download', url, start, end, format });
  return { ok: true };
}

function onHostMessage(msg) {
  switch (msg.type) {
    case 'status':
      update({ phase: msg.phase, title: msg.title ?? job.title, wait: msg.seconds });
      break;
    case 'progress':
      update({ percent: msg.percent });
      break;
    case 'done':
      update({ status: 'done', percent: 1, file: msg.file });
      notifyDone();
      break;
    case 'cancelled':
      update({ status: 'cancelled' });
      break;
    case 'error':
      update({ status: 'error', error: msg.message });
      break;
  }
}

async function cancelJob() {
  if (port) {
    port.postMessage({ action: 'cancel' });
    return;
  }
  const { job: stored } = await chrome.storage.session.get('job');
  if (stored?.status === 'running') {
    chrome.storage.session.set({ job: { ...stored, status: 'cancelled' } });
  }
}

async function notifyDone() {
  // The popup already shows the result if it's open.
  const popups = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
  if (popups.length) return;
  chrome.notifications.create(`done:${job.id}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: `${(job.format ?? 'mp3').toUpperCase()} saved`,
    message: job.file.split(/[\\/]/).pop(),
    buttons: [{ title: 'Show in folder' }],
  });
}

async function revealFromNotification(notificationId) {
  chrome.notifications.clear(notificationId);
  const { job: stored } = await chrome.storage.session.get('job');
  if (stored?.file && notificationId === `done:${stored.id}`) {
    chrome.runtime.sendNativeMessage(HOST, { action: 'reveal', file: stored.file }).catch(() => {});
  }
}

chrome.notifications.onClicked.addListener(revealFromNotification);
chrome.notifications.onButtonClicked.addListener(revealFromNotification);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'start') {
    sendResponse(startJob(msg));
  } else if (msg.type === 'cancel') {
    cancelJob().then(() => sendResponse({ ok: true }));
    return true;
  } else if (msg.type === 'hello') {
    // Sent by the player buttons first, so session storage is shared before they read it.
    sessionShared.then(() => sendResponse({ ok: true }));
    return true;
  }
});
