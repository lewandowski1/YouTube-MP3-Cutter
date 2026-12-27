// Owns the connection to the native helper so a download keeps running after the popup closes.
// The current job lives in shared storage (see sharedStorage in common.js), which the popup and
// player buttons render from.
import { HOST, SETTINGS, friendlyError, sharedStorage } from './common.js';

// The extension API: `browser` in Firefox, `chrome` in Chrome. Both return promises.
const chrome = globalThis.browser ?? globalThis.chrome;
const shared = sharedStorage(chrome);

let port = null;
let job = null;

// The player buttons (a content script) share the job and per-video times with the popup. In
// Chrome that takes opening session storage to them; Firefox's build uses local storage instead.
const sessionShared = Promise.resolve(
  shared === chrome.storage.session
    ? chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
    : null,
).catch(() => {});

// Local storage outlives the browser, so in Firefox the times and the last download are cleared
// when it starts, as session storage would be.
if (shared === chrome.storage.local) {
  chrome.runtime.onStartup.addListener(async () => {
    const stored = await shared.get(null);
    await shared.remove(Object.keys(stored).filter((key) => key === 'job' || key.startsWith('draft:')));
  });
}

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
shared.get('job').then(({ job: stored }) => {
  if (stored?.status === 'running' && !port) {
    shared.set({ job: { ...stored, status: 'error', error: 'The download was interrupted.' } });
  }
});

function update(patch) {
  job = { ...job, ...patch };
  shared.set({ job });
}

function startJob({ url, start, end, title, format }) {
  if (port) return { ok: false, error: 'A download is already running.' };

  job = { id: Date.now(), status: 'running', phase: 'starting', percent: 0, url, title, start, end, format };
  shared.set({ job });

  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener((closed) => {
    // Firefox puts the reason on the port, Chrome in runtime.lastError.
    const reason = (closed?.error ?? chrome.runtime.lastError)?.message;
    port = null;
    if (job?.status === 'running') update({ status: 'error', error: friendlyError(reason) });
  });
  // "cover": the popup's cover art switch. A helper from before 1.4.0 ignores it. "folder": the
  // popup's Save to; a helper from before 1.5.0 ignores it and saves to Downloads.
  chrome.storage.local.get({ coverArt: SETTINGS.coverArt, folder: SETTINGS.folder }).then(({ coverArt, folder }) => {
    port?.postMessage({ action: 'download', url, start, end, format, cover: coverArt, ...(folder && { folder }) });
  });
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
  const { job: stored } = await shared.get('job');
  if (stored?.status === 'running') {
    shared.set({ job: { ...stored, status: 'cancelled' } });
  }
}

async function notifyDone() {
  // The popup already shows the result if it's open (where the browser can tell).
  try {
    const popups = (await chrome.runtime.getContexts?.({ contextTypes: ['POPUP'] })) ?? [];
    if (popups.length) return;
  } catch {}
  const options = {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: `${(job.format ?? 'mp3').toUpperCase()} saved`,
    message: job.file.split(/[\\/]/).pop(),
  };
  // Firefox's notifications have no buttons; clicking the notification itself shows the file there.
  try {
    await chrome.notifications.create(`done:${job.id}`, { ...options, buttons: [{ title: 'Show in folder' }] });
  } catch {
    chrome.notifications.create(`done:${job.id}`, options);
  }
}

async function revealFromNotification(notificationId) {
  chrome.notifications.clear(notificationId);
  const { job: stored } = await shared.get('job');
  if (stored?.file && notificationId === `done:${stored.id}`) {
    chrome.runtime.sendNativeMessage(HOST, { action: 'reveal', file: stored.file }).catch(() => {});
  }
}

chrome.notifications.onClicked.addListener(revealFromNotification);
chrome.notifications.onButtonClicked?.addListener(revealFromNotification);

// The helper asks for a folder in the system's own dialog. Asked from here, not from the popup: the
// popup closes as soon as the dialog takes the focus, and the answer would be lost with it. The
// folder is kept in storage, where the popup reads it.
let choosing = null;
function chooseFolder() {
  choosing ??= new Promise((resolve) => {
    const asked = chrome.runtime.connectNative(HOST);
    let answered = false;
    asked.onMessage.addListener(async (msg) => {
      answered = true;
      if (msg.type === 'folder' && msg.path) await chrome.storage.local.set({ folder: msg.path });
      resolve(msg.type === 'error' && /unknown action/i.test(msg.message ?? '') ? { type: 'old-helper' } : msg);
      asked.disconnect();
    });
    asked.onDisconnect.addListener((closed) => {
      const reason = (closed?.error ?? chrome.runtime.lastError)?.message;
      if (!answered) resolve({ type: 'error', message: friendlyError(reason) });
    });
    chrome.storage.local.get({ folder: SETTINGS.folder }).then(({ folder }) => {
      asked.postMessage({ action: 'choose_folder', ...(folder && { start: folder }) });
    });
  }).finally(() => (choosing = null));
  return choosing;
}

// Opens the popup again after the folder picker closed it, so it shows the folder. The browser only
// does that once its window has the focus back, which takes a moment. Not every browser allows it.
async function reopenPopup() {
  for (let tries = 0; tries < 5; tries++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      if ((await chrome.runtime.getContexts({ contextTypes: ['POPUP'] })).length) return;
      await chrome.action.openPopup();
      return;
    } catch {}
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'choose-folder') {
    chooseFolder().then((answer) => {
      sendResponse(answer);
      if (msg.reopen && answer.type !== 'error') reopenPopup();
    });
    return true;
  }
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
