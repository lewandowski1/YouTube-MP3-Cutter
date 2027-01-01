export const HOST = 'com.youtubecutter.host';

// Settings in chrome.storage.local, with the values used until someone changes them.
// Pass this to chrome.storage.local.get() to get every setting with its default filled in.
export const SETTINGS = {
  format: 'mp3',            // the popup's MP3/MP4/GIF switch (the player's Download asks each time)
  playerButtons: true,      // Start/End/Download buttons on the YouTube player
  buttonsPosition: 'bar',   // 'video', 'bar' or 'below'
  arrowsOnHover: true,      // the ‹ › next to Start and End only show while pointed at
  coverArt: true,           // MP3s get the video's thumbnail as cover art (the helper adds ~50 KB)
  folder: '',               // where the helper saves files: a full path, or '' for the Downloads folder
};

// Where the popup, the player buttons and the background share the current download ("job") and
// each video's times ("draft:<id>"). In Chrome that's session storage, which empties when the
// browser closes and which background.js opens to the player buttons. Firefox doesn't let
// content scripts use session storage, so its build (the one with browser_specific_settings, see
// site/make-zip.ps1) uses local storage instead, and background.js clears those keys when Firefox
// starts.
export const sharedStorage = (api) =>
  api.runtime.getManifest().browser_specific_settings?.gecko ? api.storage.local : api.storage.session;

// Accepts 83, 83.5, 1:23, 1:23.5, 1:02:03, 1,5 (comma decimals) and 1h2m3s / 2m / 90s.
// Returns seconds, null for empty input, or NaN if it can't be parsed.
export function parseTime(text) {
  const s = String(text ?? '').trim().toLowerCase().replace(',', '.');
  if (!s) return null;

  const units = s.match(/^(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+(?:\.\d+)?)m)?\s*(?:(\d+(?:\.\d+)?)s)?$/);
  if (units && /[hms]$/.test(s)) {
    return (+units[1] || 0) * 3600 + (+units[2] || 0) * 60 + (+units[3] || 0);
  }

  const parts = s.split(':');
  const valid = parts.length <= 3 && parts.every((p, i) =>
    (i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p));
  if (!valid) return NaN;
  return parts.reduce((total, p) => total * 60 + parseFloat(p), 0);
}

// 83.46 -> "1:23.5", 3723 -> "1:02:03"
export function formatTime(seconds) {
  const tenths = Math.round(seconds * 10);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  const h = Math.floor(whole / 3600);
  const m = Math.floor(whole / 60) % 60;
  const sec = String(whole % 60).padStart(2, '0') + (frac ? `.${frac}` : '');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// The chapter playing at `time`, as its place in the list; the first one before the first begins.
export const chapterAt = (chapters, time) => Math.max(0, chapters.findLastIndex((chapter) => chapter.start <= time + 0.05));

// The Start and End of the chapters from place `first` to `last`, as the times are kept in a draft.
// The last chapter runs to the end of the video.
export function chapterTimes(chapters, first, last, duration) {
  return { start: formatTime(chapters[first].start), end: formatTime(Math.min(chapters[last + 1]?.start ?? duration, duration)) };
}

export function videoIdFromUrl(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  let id = null;
  if (host === 'youtu.be') {
    id = url.pathname.split('/')[1];
  } else if (host === 'youtube.com') {
    id = url.pathname === '/watch'
      ? url.searchParams.get('v')
      : url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?#]+)/)?.[1];
  }
  return /^[\w-]{11}$/.test(id ?? '') ? id : null;
}

// The helper's files, written the way this computer writes paths.
const PLATFORM = navigator.userAgentData?.platform ?? navigator.platform ?? '';
const WINDOWS = /^win/i.test(PLATFORM);
const MAC = /^mac/i.test(PLATFORM);
const hostFile = (name) => (WINDOWS ? `host\\${name}` : `host/${name}`);

// How to (re)install the helper: on Windows and on a Mac, a double-click file in the folder the
// extension was unzipped into (it runs host\install.ps1 or host/install.sh); on Linux, the script.
export const RUN_INSTALLER = WINDOWS || MAC
  ? `double-click "Install helper (${WINDOWS ? 'Windows' : 'Mac'})" in the folder you unzipped`
  : 'run bash host/install.sh';

// The browsers word these differently: Chrome says "Specified native messaging host not found." and
// "Access to the specified native messaging host is forbidden.", Firefox "No such native
// application …" and "… does not have permission to use native application …".
export function friendlyError(message = '') {
  if (/host not found|no such native application/i.test(message)) {
    return `The helper app isn't installed. To install it, ${RUN_INSTALLER}, then try again.`;
  }
  if (/forbidden|permission to use native/i.test(message)) {
    return `The helper app is registered for a different extension. To fix it, ${RUN_INSTALLER} again.`;
  }
  if (/exited|communicating/i.test(message)) {
    return `The helper app stopped unexpectedly. Details are in ${hostFile('host.log')}.`;
  }
  return message || 'Something went wrong.';
}
