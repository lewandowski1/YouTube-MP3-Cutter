import { HOST, RUN_INSTALLER, SETTINGS, chapterAt, chapterTimes, formatTime, friendlyError, parseTime, sharedStorage, videoIdFromUrl } from './common.js';

// The extension API: `browser` in Firefox, `chrome` in Chrome. Both return promises.
const chrome = globalThis.browser ?? globalThis.chrome;
const shared = sharedStorage(chrome); // the job and each video's times (see common.js)

const $ = (id) => document.getElementById(id);

const PHASES = {
  starting: 'Starting helper…',
  resolving: 'Finding the audio stream…',
  waiting: 'Waiting for YouTube…',
  downloading: 'Cutting and encoding…',
  gif: 'Making the GIF…', // no percentage: a GIF's frames all come out at the end
};

const POPOUT_URL = chrome.runtime.getURL('popup.html?popout=1');
const popout = location.href === POPOUT_URL;

let tab = null; // the active tab, only when it's showing a YouTube video
const video = { id: null, title: '', duration: null, time: null, chapters: [] };
let targetLoaded = false;
let draftKey = 'draft:link';
let helperMissing = false;
let job = null;

// Runs inside the YouTube page (main world) so it can use the player's own API,
// which reports the video's time even while an ad is playing.
function playerState() {
  const shorts = location.pathname.startsWith('/shorts/');
  const player = document.querySelector(shorts ? '#shorts-player' : '#movie_player');
  const media = player?.querySelector('video') ?? document.querySelector('video');
  const data = player?.getVideoData?.() ?? {};
  // Answered by player-bridge.js, on the pages it runs on.
  let chapters = null;
  const listen = (event) => { chapters = JSON.parse(event.detail); };
  document.addEventListener('ymc:chapters', listen);
  document.dispatchEvent(new CustomEvent('ymc:ask-chapters'));
  document.removeEventListener('ymc:chapters', listen);
  return {
    time: player?.getCurrentTime?.() ?? media?.currentTime ?? null,
    duration: player?.getDuration?.() || media?.duration || null,
    title: data.title || null,
    videoId: data.video_id || null,
    chapters: chapters && chapters.videoId === data.video_id ? chapters.chapters : [],
  };
}

async function readPlayer() {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: playerState,
    });
    // Right after navigating, the player can still be on the previous video.
    return result?.videoId && result.videoId !== video.id ? null : result;
  } catch {
    return null;
  }
}

async function findActiveTab() {
  if (!popout) return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  // The pop-out is a window of its own, so follow the browser window used most recently.
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    return (await chrome.tabs.query({ active: true, windowId: win.id }))[0];
  } catch {
    return null; // no browser windows are open
  }
}

// Points the form at the active tab's video. Re-run by the pop-out when you switch tabs
// or videos; the times are only reloaded when the video actually changes.
async function loadTarget() {
  const active = await findActiveTab();
  const id = (active && videoIdFromUrl(active.url)) || null;
  const changed = !targetLoaded || id !== video.id;
  targetLoaded = true;
  tab = id ? active : null;
  if (changed) {
    video.id = id;
    video.title = '';
    video.duration = null;
    video.time = null;
    video.chapters = [];
    beforeChapter = null;
    draftKey = id ? `draft:${id}` : 'draft:link';
  }
  if (tab) {
    video.title = tab.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube( Music)?$/, '');
    const state = await readPlayer();
    if (state) {
      video.title = state.title || video.title;
      video.duration = state.duration || video.duration;
      video.time = state.time ?? video.time;
      video.chapters = state.chapters ?? [];
    }
  }

  renderVideo();
  if (changed) await loadDraft();
  else validate();
}

const selectedFormat = () => document.querySelector('input[name=format]:checked').value;

function renderFormat() {
  $('download').textContent = `Download ${selectedFormat().toUpperCase()}`;
  validate(); // a GIF needs an End
}

async function init() {
  document.body.classList.toggle('popout', popout);
  $('popout').hidden = popout;
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
  const { format, playerButtons, buttonsPosition, arrowsOnHover, coverArt, folder: savedFolder } = await chrome.storage.local.get(SETTINGS);
  folder = savedFolder;
  renderFolder();
  document.querySelector(`input[name=format][value=${format}]`).checked = true;
  renderPlayerButtons(playerButtons, buttonsPosition);
  $('arrows-on-hover').checked = arrowsOnHover;
  $('cover-art').checked = coverArt;
  renderFormat();
  await loadTarget();
  const { job: stored } = await shared.get('job');
  renderJob(stored);
  checkHelper();
  checkVersion();

  // Keep an empty (following) time in step with playback. Otherwise look about once a second: for the
  // chapter that's playing, and for what the page didn't know yet when this opened.
  let ticks = 0;
  setInterval(() => {
    if (tab && (following() || ++ticks % 4 === 0)) refreshLiveTime();
  }, 300);

  if (popout) {
    let queue = Promise.resolve();
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { queue = queue.then(loadTarget); }, 200);
    };
    chrome.tabs.onActivated.addListener(refresh);
    chrome.windows.onFocusChanged.addListener(refresh);
    chrome.tabs.onUpdated.addListener((_tabId, change) => {
      if (change.url || change.title || change.status === 'complete') refresh();
    });
  }
}

async function openPopout() {
  // An open pop-out is brought forward instead of opening a second one (where the browser can
  // list its own pages; otherwise a new one opens).
  let existing = null;
  try {
    [existing] = (await chrome.runtime.getContexts?.({ contextTypes: ['TAB'], documentUrls: [POPOUT_URL] })) ?? [];
  } catch {}
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    const current = await chrome.windows.getCurrent();
    await chrome.windows.create({
      url: POPOUT_URL,
      type: 'popup',
      width: 380,
      height: 580,
      left: current.left + current.width - 400,
      top: current.top + 80,
    });
  }
  window.close();
}

function renderVideo() {
  $('video').hidden = !tab;
  $('url-field').hidden = !!tab;
  for (const button of document.querySelectorAll('.now')) button.hidden = !tab;
  if (tab) {
    $('video-title').textContent = video.title;
    $('video-meta').textContent = video.duration ? `Length ${formatTime(video.duration)}` : '';
  }
  renderPlaceholders();
}

// Like the points on the player buttons: on a video, once one of Start and End is filled in, the
// other one follows the video's current time while it's empty, and its placeholder shows that
// time. With both empty (or with a pasted link, where there's no player), empty means the start
// or end of the video.
const following = () => !!tab && !$('start').value.trim() !== !$('end').value.trim();

function renderPlaceholders() {
  const live = video.time != null ? formatTime(Math.floor(video.time)) : 'now';
  $('start').placeholder = following() ? live : '0:00';
  $('end').placeholder = following() ? live : 'end';
}

async function refreshLiveTime() {
  const state = await readPlayer();
  if (state?.time == null) return;
  video.time = state.time;
  video.chapters = state.chapters ?? [];
  const late = state.duration && !video.duration;
  if (late) {
    video.duration = state.duration;
    renderVideo();
  }
  if (late || following()) validate();
  else renderChapter();
}

async function loadDraft() {
  const { [draftKey]: draft } = await shared.get(draftKey);
  $('start').value = draft?.start ?? '';
  $('end').value = draft?.end ?? '';
  $('url').value = draft?.url ?? '';
  validate();
}

// Times set with the buttons on the YouTube player (or in another popup) show up live.
function applyDraft(draft) {
  for (const id of ['start', 'end', 'url']) {
    const input = $(id);
    if (draft?.[id] != null && input.value !== draft[id] && document.activeElement !== input) {
      input.value = draft[id];
    }
  }
  validate();
}

// Remembered per video, because the popup closes whenever you click back into the page
// (and so the pop-out picks up where the popup left off).
function saveDraft() {
  shared.set({
    [draftKey]: { start: $('start').value, end: $('end').value, url: $('url').value },
  });
}

function readForm() {
  let url = tab && `https://www.youtube.com/watch?v=${video.id}`;
  if (!tab) {
    const text = $('url').value.trim();
    const id = videoIdFromUrl(text);
    if (!id) {
      return text
        ? { error: "That doesn't look like a YouTube video link.", field: 'url' }
        : { error: 'Paste a YouTube video link.', field: 'url', soft: true };
    }
    url = `https://www.youtube.com/watch?v=${id}`;
  }

  const startText = $('start').value.trim();
  const endText = $('end').value.trim();
  const live = following() ? video.time : null;
  const start = parseTime(startText) ?? live ?? 0;
  let end = parseTime(endText) ?? live; // null: to the end of the video
  const duration = video.duration;
  if (Number.isNaN(start)) return { error: 'Start should look like 1:23 or 83.5', field: 'start' };
  if (Number.isNaN(end)) return { error: 'End should look like 1:23 or 83.5', field: 'end' };
  if (duration && start >= duration) {
    return { error: `Start is past the end of the video (${formatTime(duration)}).`, field: 'start' };
  }
  if (duration && end > duration + 1) {
    return { error: `End is past the end of the video (${formatTime(duration)}).`, field: 'end' };
  }
  if (duration && end != null) end = Math.min(end, duration);
  if (end != null && end - start < 0.099) return { error: 'End must be after start.', field: 'end' }; // float slack
  if (end == null && selectedFormat() === 'gif') {
    return start
      ? { error: 'For a GIF, set an End too. GIFs are for short clips.', field: 'end', soft: true }
      : { error: 'For a GIF, set a Start and End. The whole video can be an MP3 or MP4.', soft: true };
  }
  return { url, start, end };
}

function validate() {
  renderPlaceholders();
  renderChapter();
  const form = readForm();
  for (const id of ['url', 'start', 'end']) {
    $(id).setAttribute('aria-invalid', String(form.field === id && !form.soft));
  }

  const hint = $('clip-hint');
  hint.classList.toggle('error', !!form.error && !form.soft);
  if (form.error) hint.textContent = form.error;
  else if (form.end == null && !form.start) hint.textContent = `The whole video${tab ? ' · set a Start or End to cut a clip' : ''}`;
  else if (form.end == null) hint.textContent = `From ${formatTime(form.start)} to the end of the video`;
  else hint.textContent = `Clip length ${formatTime(form.end - form.start)}${following() ? ' · the empty time follows the video' : ''}`;

  $('download').disabled = !!form.error || helperMissing || job?.status === 'running';
  return form;
}

function showHintError(message) {
  const hint = $('clip-hint');
  hint.classList.add('error');
  hint.textContent = message;
}

function renderJob(next) {
  job = next ?? null;
  $('job').hidden = !job;
  renderReload();
  validate();
  if (!job) return;

  const running = job.status === 'running';
  const determinate = running && job.phase === 'downloading';
  const percent = Math.round((job.percent ?? 0) * 100);
  const clip = !job.start && job.end == null ? 'whole video' : `${formatTime(job.start)}–${job.end != null ? formatTime(job.end) : 'end'}`;

  $('job').className = `job ${job.status}`;
  $('cancel').hidden = !running;
  $('reveal').hidden = job.status !== 'done';
  $('bar').hidden = !running;
  $('bar').classList.toggle('indeterminate', running && !determinate);
  $('bar-fill').style.width = determinate ? `${percent}%` : '';

  const [label, detail] = {
    running: [`${PHASES[job.phase] ?? 'Working…'}${determinate ? ` ${percent}%` : ''}`, `${job.title} (${clip})`],
    done: ['Saved', job.file?.split(/[\\/]/).pop()],
    cancelled: ['Cancelled', `${job.title} (${clip})`],
    error: ['Download failed', job.error],
  }[job.status] ?? ['', ''];
  $('job-label').textContent = label;
  $('job-detail').textContent = detail ?? '';
}

async function checkHelper() {
  const banner = $('banner');
  try {
    const res = await chrome.runtime.sendNativeMessage(HOST, { action: 'ping' });
    if (!res?.ffmpeg) {
      banner.textContent = `The helper app can't find ffmpeg. To fix it, ${RUN_INSTALLER} again.`;
      banner.hidden = false;
    }
    // A helper from before 1.5.0 saves to Downloads whatever the popup says.
    helperSavesAnywhere = res?.folders === true;
    renderFolder();
  } catch (err) {
    helperMissing = true;
    banner.textContent = friendlyError(err.message);
    banner.hidden = false;
    validate();
  }
}

for (const id of ['url', 'start', 'end']) {
  $(id).addEventListener('input', () => {
    saveDraft();
    validate();
  });
}

// ---------- chapters ----------
// The same as the player's Chapter button (see "Chapters" in content.js), for the chapter that's playing.

let beforeChapter = null; // the times from before it was selected

const isSelected = (times) => $('start').value.trim() === times.start && $('end').value.trim() === times.end;

function currentChapter() {
  if (!tab || !video.chapters.length || !video.duration) return null;
  const at = chapterAt(video.chapters, video.time ?? 0);
  return { title: video.chapters[at].title, times: chapterTimes(video.chapters, at, at, video.duration) };
}

function renderChapter() {
  const chapter = currentChapter();
  $('chapter').hidden = !chapter;
  if (!chapter) return;
  const on = isSelected(chapter.times);
  $('chapter').classList.toggle('on', on);
  $('chapter').title = on ? 'Click again for your own times' : 'Set Start and End to this chapter';
  $('chapter-label').textContent = on ? 'Chapter selected' : 'Select this chapter';
  $('chapter-name').textContent = chapter.title;
  $('chapter-time').textContent = `${chapter.times.start} – ${chapter.times.end}`;
}

$('chapter').addEventListener('click', () => {
  const chapter = currentChapter();
  if (!chapter) return;
  const mine = { start: $('start').value, end: $('end').value };
  const next = isSelected(chapter.times) ? beforeChapter ?? { start: '', end: '' } : chapter.times;
  beforeChapter = next === chapter.times ? mine : null;
  $('start').value = next.start;
  $('end').value = next.end;
  saveDraft();
  validate();
});

for (const button of document.querySelectorAll('.now')) {
  button.addEventListener('click', async () => {
    const state = await readPlayer();
    if (state?.time == null) {
      showHintError("Couldn't read the player's time. Reload the YouTube tab and try again.");
      return;
    }
    if (state.duration) video.duration = state.duration;
    $(button.dataset.target).value = formatTime(state.time);
    saveDraft();
    validate();
  });
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (following()) await refreshLiveTime(); // the empty time is taken at this moment
  const form = validate();
  if (form.error || $('download').disabled) return;
  const res = await chrome.runtime.sendMessage({
    type: 'start',
    url: form.url,
    start: form.start,
    end: form.end,
    title: video.title || form.url,
    format: selectedFormat(),
  });
  if (!res?.ok) showHintError(res?.error ?? 'Could not start the download.');
});

for (const radio of document.querySelectorAll('input[name=format]')) {
  radio.addEventListener('change', () => {
    chrome.storage.local.set({ format: selectedFormat() });
    renderFormat();
  });
}

// The position choice and the arrows switch only show while the player buttons are on.
function renderPlayerButtons(on, position) {
  $('player-buttons').checked = on;
  $('player-options').hidden = !on;
  if (position) document.querySelector(`input[name=position][value=${position}]`).checked = true;
}

$('arrows-on-hover').addEventListener('change', (event) => chrome.storage.local.set({ arrowsOnHover: event.target.checked }));
$('cover-art').addEventListener('change', (event) => chrome.storage.local.set({ coverArt: event.target.checked }));

// ---------- where files go ----------

let folder = SETTINGS.folder;
let helperSavesAnywhere = true;
const UPDATE_HELPER = `To save anywhere but Downloads, update the helper app: download the new zip from nikma.xyz and ${RUN_INSTALLER}.`;

// The folder's own name, with the folder it's in above it, and the whole path on hover.
function renderFolder() {
  const [, parent, name] = folder.match(/^(.*?)[\\/]*([^\\/]+)[\\/]*$/) ?? [];
  $('folder-name').textContent = folder ? name ?? folder : 'Downloads';
  $('folder-parent').hidden = !parent;
  const path = document.createElement('bdi');
  path.textContent = parent ?? '';
  $('folder-parent').replaceChildren(path);
  $('choose-folder').title = folder ? `${folder}\nClick to choose another folder` : 'Your Downloads folder. Click to choose another';
  $('reset-folder').hidden = !folder;
  if (folder && !helperSavesAnywhere) showFolderHint(UPDATE_HELPER);
}

function showFolderHint(text, reload = false) {
  $('folder-hint-text').textContent = text;
  $('folder-hint').querySelector('.reload').hidden = !reload;
  $('folder-hint').hidden = !text;
}

$('choose-folder').addEventListener('click', async () => {
  showFolderHint('');
  $('choose-folder').disabled = true;
  $('choose-folder').textContent = 'Choosing…';
  try {
    // "reopen": the popup closes when the folder picker opens, so background.js opens it again.
    const res = await chrome.runtime.sendMessage({ type: 'choose-folder', reopen: !popout });
    // A background script from before 1.5.0, still running, gives no answer at all.
    if (!res) showFolderHint(OLD_VERSION_RUNNING, true);
    else if (res.type === 'old-helper') showFolderHint(UPDATE_HELPER);
    else if (res.type === 'error') showFolderHint(res.message);
  } catch (err) {
    showFolderHint(friendlyError(err.message));
  } finally {
    $('choose-folder').disabled = false;
    $('choose-folder').textContent = 'Change';
  }
});

$('reset-folder').addEventListener('click', () => chrome.storage.local.set({ folder: '' }));

// ---------- new files, old version running ----------

// An extension loaded from a folder reads this panel from disk each time it opens, but keeps running
// its old background script and manifest until it's reloaded. New files in that folder then give a
// new panel talking to an old background script, which ignores what it doesn't know.
const OLD_VERSION_RUNNING = 'Your browser is still running the old version of this extension. Reload it to finish the update.';

async function checkVersion() {
  try {
    const { version } = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
    const running = chrome.runtime.getManifest().version;
    if (version === running) return;
    $('update-text').textContent = `Version ${version} is ready, but ${running} is still running.`;
    $('update').hidden = false;
  } catch {}
}

// Reloading would stop a running download.
function renderReload() {
  const running = job?.status === 'running';
  for (const button of document.querySelectorAll('.reload')) {
    button.disabled = running;
    button.title = running ? 'Wait until the download is done' : 'Reload the extension';
  }
}

for (const button of document.querySelectorAll('.reload')) {
  button.addEventListener('click', () => chrome.runtime.reload());
}

$('player-buttons').addEventListener('change', (event) => {
  chrome.storage.local.set({ playerButtons: event.target.checked });
  renderPlayerButtons(event.target.checked);
});

for (const radio of document.querySelectorAll('input[name=position]')) {
  radio.addEventListener('change', () => chrome.storage.local.set({ buttonsPosition: radio.value }));
}

$('popout').addEventListener('click', openPopout);

$('cancel').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'cancel' }));

$('reveal').addEventListener('click', async () => {
  try {
    const res = await chrome.runtime.sendNativeMessage(HOST, { action: 'reveal', file: job.file });
    if (res?.type === 'error') $('job-detail').textContent = res.message;
  } catch (err) {
    $('job-detail').textContent = friendlyError(err.message);
  }
});

shared.onChanged.addListener((changes) => {
  if (changes.job) renderJob(changes.job.newValue);
  if (changes[draftKey]) applyDraft(changes[draftKey].newValue);
});

// Settings can also change in the pop-out while this popup is open, and vice versa.
chrome.storage.local.onChanged.addListener((changes) => {
  if (changes.format) {
    document.querySelector(`input[name=format][value=${changes.format.newValue ?? SETTINGS.format}]`).checked = true;
    renderFormat();
  }
  if (changes.playerButtons || changes.buttonsPosition) {
    const on = changes.playerButtons ? (changes.playerButtons.newValue ?? SETTINGS.playerButtons) : $('player-buttons').checked;
    renderPlayerButtons(on, changes.buttonsPosition?.newValue);
  }
  if (changes.arrowsOnHover) $('arrows-on-hover').checked = changes.arrowsOnHover.newValue ?? SETTINGS.arrowsOnHover;
  if (changes.coverArt) $('cover-art').checked = changes.coverArt.newValue ?? SETTINGS.coverArt;
  if (changes.folder) {
    folder = changes.folder.newValue ?? SETTINGS.folder;
    showFolderHint('');
    renderFolder();
  }
});

init();

// Support, website and X buttons. While a link is null its button shows "Coming soon".
const LINKS = {
  donate: 'https://nikma.xyz/donate/',
  website: 'https://nikma.xyz',
  contact: 'https://x.com/xnikma',
};

for (const [id, url] of Object.entries(LINKS)) {
  const link = document.getElementById(id);
  if (url) {
    link.href = url;
    continue;
  }
  link.classList.add('soon');
  link.setAttribute('aria-disabled', 'true');
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = 'Coming soon';
  link.append(badge);
}
