// Start / End / Download buttons on the YouTube player, shown together with YouTube's own
// controls when "Buttons on the YouTube player" is turned on in the popup. The selected clip is
// also marked on the progress bar, where it can be dragged. Times are shared with the popup
// through the per-video draft in shared storage (see sharedStorage in common.js), so changes on
// either side show up live on the other.
//
// A point that hasn't been set ("live") follows the video's current time. Setting it locks it;
// the lock button frees it again. In the draft, an empty string means "not set".
(async () => {
  // The extension API: `browser` in Firefox, `chrome` in Chrome. Both return promises.
  const chrome = globalThis.browser ?? globalThis.chrome;

  // Only the newest copy of this script may run. A tab can get two copies (the manifest's and the
  // one injected into already-open tabs on install), and reloading the extension leaves the old
  // copy behind. The marker lives in the DOM, so every copy sees it whichever world it runs in.
  const instance = String(Math.random());
  document.documentElement.dataset.ymcInstance = instance;
  const superseded = () => document.documentElement.dataset.ymcInstance !== instance || !chrome.runtime?.id;
  let dead = false;

  const { SETTINGS, chapterAt, chapterTimes, formatTime, parseTime, sharedStorage, videoIdFromUrl } = await import(chrome.runtime.getURL('common.js'));
  const shared = sharedStorage(chrome); // the job and each video's times (see common.js)

  // An older copy may have left its UI behind.
  for (const stale of document.querySelectorAll('.ymc-root, .ymc-band, .ymc-handle, .ymc-scrub, .ymc-levels, .ymc-corner')) stale.remove();

  await chrome.runtime.sendMessage({ type: 'hello' });

  let enabled = false; // until the settings are read
  let position = SETTINGS.buttonsPosition; // where the buttons go: 'video', 'bar' or 'below' (see mount())
  let arrowsOnHover = SETTINGS.arrowsOnHover; // false: the ‹ › next to Start and End always show
  let choosing = false; // Download was clicked and MP3 / MP4 is being asked
  let videoId = null;
  let draft = null;
  let job = null;
  let notice = null; // { text, kind }, shown next to the buttons for a few seconds
  let noticeTimer;
  let saved = null; // the name of a file that was just saved, shown for a few seconds
  let savedTimer;
  let drag = null; // see "Dragging the band" below
  let chapters = []; // see "Chapters" below

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (tag === 'button') node.type = 'button';
    if (text) node.textContent = text;
    return node;
  };

  const root = el('div', 'ymc-root');
  const startMark = markControls('start', 'Start');
  const endMark = markControls('end', 'End');
  // While a download runs, the button shows a spinner and what it's doing, and fills up with the
  // progress. Once the file is saved, a tooltip above it names the file.
  const download = el('button', 'ymc-download');
  const downloadLabel = el('span', 'ymc-download-label');
  download.append(el('span', 'ymc-spinner'), downloadLabel);
  const tip = el('div', 'ymc-tip');
  const tipFile = el('span', 'ymc-tip-file');
  tip.append(el('span', 'ymc-tip-title', '✓ Downloaded'), tipFile);

  // YouTube hides its controls, and these buttons with them, while a video plays and the pointer
  // is away. Meanwhile this badge in the player's corner shows the download's progress, and then
  // that it was saved (content.css only shows it while the controls are hidden).
  const corner = el('div', 'ymc-corner');
  const cornerText = el('span', 'ymc-corner-text');
  corner.append(el('span', 'ymc-spinner'), cornerText);

  // Download asks for the format in place: MP3 | MP4 | GIF | ×. With neither Start nor End set
  // it downloads the whole video, as MP3 or MP4 only: a GIF is for short clips.
  const choice = el('div', 'ymc-choice');
  const picks = [
    ['mp3', 'MP3', 'Download the audio as MP3'],
    ['mp4', 'MP4', 'Download the video as MP4'],
    ['gif', 'GIF', 'Download the video as an animated GIF, without sound'],
  ].map(([format, label, title]) => {
    const pick = el('button', 'ymc-pick', label);
    pick.title = title;
    pick.addEventListener('click', () => { closeChoice(); startDownload(format); });
    return pick;
  });
  const gifPick = picks[2];
  const pickCancel = el('button', 'ymc-pick ymc-pick-cancel', '×');
  pickCancel.title = 'Cancel';
  choice.append(...picks, pickCancel);

  const status = el('span', 'ymc-status');
  const action = el('div', 'ymc-action'); // Download or the choice, and the tooltip
  action.append(download, choice, tip);
  const chapterGroup = el('div', 'ymc-chapter');
  const chapterSet = el('button', 'ymc-chapter-set');
  const chapterMore = el('button', 'ymc-chapter-more');
  const chapterList = el('div', 'ymc-chapters');
  root.append(chapterGroup, startMark.group, endMark.group, action, status);

  // The band and its handles are siblings on the progress bar rather than nested, so the handles
  // can sit above YouTube's playhead while the band sits below it (see content.css).
  const band = el('div', 'ymc-band');
  const startHandle = el('div', 'ymc-handle ymc-handle-start');
  const endHandle = el('div', 'ymc-handle ymc-handle-end');
  startHandle.title = 'Drag to move the start';
  endHandle.title = 'Drag to move the end';
  band.title = 'Drag to move the clip';
  const timelineParts = [band, startHandle, endHandle];

  // Keep clicks from reaching the player (play/pause, fullscreen), and don't take keyboard
  // focus, so YouTube's shortcuts like space and arrow keys keep working after a click.
  root.addEventListener('mousedown', (event) => {
    if (!event.target.closest('.ymc-time-input')) event.preventDefault(); // the time box needs focus
    event.stopPropagation();
  });
  for (const type of ['click', 'dblclick', 'mouseup', 'pointerdown', 'pointerup']) {
    root.addEventListener(type, (event) => event.stopPropagation());
  }
  download.addEventListener('click', () => {
    const issue = problem();
    if (issue) return showNotice(issue, 'error');
    choosing = true;
    openChapters(false);
    notice = null; // an earlier warning no longer applies
    render();
  });
  function closeChoice() {
    choosing = false;
    render();
  }
  pickCancel.addEventListener('click', closeChoice);
  // A click anywhere else closes the choice too.
  function onOutsidePointer(event) {
    if (choosing && !root.contains(event.target)) closeChoice();
    if (!chapterList.hidden && !chapterGroup.contains(event.target)) openChapters(false);
  }

  function lockIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('aria-hidden', 'true');
    const shackle = document.createElementNS(ns, 'path');
    shackle.setAttribute('d', 'M5 7V5a3 3 0 0 1 6 0v2');
    shackle.setAttribute('fill', 'none');
    shackle.setAttribute('stroke', 'currentColor');
    shackle.setAttribute('stroke-width', '1.8');
    const body = document.createElementNS(ns, 'rect');
    for (const [name, value] of Object.entries({ x: 3, y: 7, width: 10, height: 8, rx: 1.5, fill: 'currentColor' })) {
      body.setAttribute(name, value);
    }
    svg.append(shackle, body);
    return svg;
  }

  // ‹ 🔒 Start 1:23 ›: the arrows move the point 0.1 s, or 1 s with Shift. Unless the popup's
  // setting says to always show them, they only slide out while the pointer is on the group
  // (see .ymc-wing in content.css).
  function markControls(field, name) {
    const group = el('div', 'ymc-mark');
    const lock = el('button', 'ymc-lock');
    const set = el('button', 'ymc-set');
    lock.title = `${name} is locked. Click to unlock it, so it follows the video again`;
    set.title = `Set the ${field} to the current time (Shift-click to type a time)`;
    lock.append(lockIcon());
    lock.addEventListener('click', () => saveDraft({ [field]: '' }));
    set.addEventListener('click', (event) => {
      if (event.shiftKey) return editMark(field);
      const state = player();
      if (state?.time == null) return showNotice("Couldn't read the player's time", 'error');
      setMark(field, state.time);
    });

    // Sliding out moves the buttons under the pointer: a quick click on "Start" could land on the
    // 🔒 or an arrow instead. So a click right after the pointer comes onto the group goes to the
    // button that was under it when it arrived (or nowhere, if that was the padding).
    let entered = { at: 0, aimed: null };
    group.addEventListener('pointerenter', (event) => {
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest('button');
      entered = { at: performance.now(), aimed: hit && group.contains(hit) ? hit : null };
    });
    group.addEventListener('click', (event) => {
      if (event.target.closest('.ymc-time-input')) return;
      if (performance.now() - entered.at > 250 || event.target.closest('button') === entered.aimed) return;
      event.stopImmediatePropagation(); // capture phase: the button's own listener doesn't run
      entered.aimed?.click();
    }, true);
    const arrow = (text, sign) => {
      const button = el('button', 'ymc-nudge', text);
      button.title = `Move the ${field} 0.1 s ${sign < 0 ? 'earlier' : 'later'} (Shift: 1 s)`;
      button.addEventListener('click', (event) => nudge(field, sign * (event.shiftKey ? 1 : 0.1)));
      return button;
    };
    const before = el('span', 'ymc-wing');
    const after = el('span', 'ymc-wing');
    before.append(arrow('‹', -1));
    after.append(arrow('›', 1));
    group.append(before, lock, set, after);
    return { group, lock, set, name };
  }

  // The player's time and length, from player-bridge.js in the page's own world. Only trusted
  // while the player is on this page's video (it briefly isn't, right after navigating).
  function player() {
    let answer = null;
    const listen = (event) => { answer = event.detail; };
    document.addEventListener('ymc:answer', listen);
    document.dispatchEvent(new CustomEvent('ymc:ask'));
    document.removeEventListener('ymc:answer', listen);
    try {
      const state = JSON.parse(answer);
      return state?.videoId === videoId ? state : null;
    } catch {
      return null;
    }
  }

  const seek = (seconds) => document.dispatchEvent(new CustomEvent('ymc:seek', { detail: seconds }));
  const pause = () => document.dispatchEvent(new CustomEvent('ymc:pause'));
  const play = () => document.dispatchEvent(new CustomEvent('ymc:play'));
  const watchUrl = () => `https://www.youtube.com/watch?v=${videoId}`;

  // The clip as shown: set points from the draft, live ones at the current time, and while a
  // drag is under way, the dragged positions. A drag freezes both points (it seeks the video,
  // which would otherwise drag a live point along) and locks both when it ends.
  function marks() {
    const state = player();
    const duration = state?.duration > 0 ? state.duration : null;
    const now = state?.time ?? null;
    if (drag?.moved) return { start: drag.start, end: drag.end, startSet: true, endSet: true, duration, now };
    const startSet = !!draft?.start;
    const endSet = !!draft?.end;
    const start = startSet ? parseTime(draft.start) : now;
    const end = endSet ? parseTime(draft.end) : now;
    return { start, end, startSet, endSet, duration, now };
  }

  // Neither point set (and nothing being dragged) means the whole video.
  const wholeVideo = () => !drag?.moved && !draft?.start && !draft?.end;

  function problem() {
    const { start, end, duration } = marks();
    if (wholeVideo()) return null;
    if (start == null || end == null) return "Couldn't read the player's time";
    if (Number.isNaN(start) || Number.isNaN(end)) return 'Fix the times in the popup';
    if (duration && start >= duration) return 'Start is past the end';
    if (end - start < 0.099) return 'End must be after start'; // 0.099: float slack
    return null;
  }

  function saveDraft(patch) {
    draft = { url: '', start: '', end: '', ...draft, ...patch };
    shared.set({ [`draft:${videoId}`]: draft });
    render();
  }

  function setMark(field, seconds) {
    const { duration } = marks();
    saveDraft({ [field]: formatTime(Math.max(0, duration ? Math.min(seconds, duration) : seconds)) });
  }

  // Shift-click on Start or End: its label turns into a box to type a time in (any form the
  // popup takes: 1:23, 1:23.5, 83, 2m30s). Enter or clicking away sets and locks it, an empty box
  // unlocks it, Esc keeps it as it was. YouTube's controls stay up and its shortcuts stay quiet
  // meanwhile (see .ymc-editing in content.css).
  let editing = null; // { field, mark, input }

  function editMark(field) {
    finishEdit(false);
    const mark = field === 'start' ? startMark : endMark;
    const { [field]: value } = marks();
    const input = el('input', 'ymc-time-input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.value = value == null || Number.isNaN(value) ? '' : formatTime(value);
    input.setAttribute('aria-label', `${mark.name} time`);
    input.title = 'Type a time like 1:23, 1:23.5 or 83 and press Enter. Esc cancels';
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finishEdit(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finishEdit(false);
      }
    });
    for (const type of ['keyup', 'keypress']) input.addEventListener(type, (event) => event.stopPropagation());
    input.addEventListener('blur', () => finishEdit(true));
    mark.set.hidden = true;
    mark.set.after(input);
    editing = { field, mark, input };
    document.querySelector('#movie_player')?.classList.add('ymc-editing');
    input.focus();
    input.select();
  }

  function finishEdit(apply) {
    if (!editing) return;
    const { field, mark, input } = editing;
    editing = null;
    document.querySelector('#movie_player')?.classList.remove('ymc-editing');
    if (apply) {
      const seconds = parseTime(input.value);
      if (seconds == null) saveDraft({ [field]: '' });
      else if (Number.isNaN(seconds)) showNotice(`Couldn't read "${input.value.trim()}". Try 1:23 or 1:23.5`, 'error');
      else setMark(field, seconds);
    }
    input.remove();
    mark.set.hidden = false;
    render();
  }

  // Chapters: when the video has them, a button selects the one that's playing, by setting Start and End
  // to its edges. Those are ordinary times: they can be moved or unlocked as ever. The same click again
  // brings back the times from before. The arrow next to it lists all chapters; Shift-click there
  // takes in all from the selected one to that one.
  let chaptersOf = null; // the video that `chapters` was read for
  let before = null; // { start, end } from before a chapter was selected

  chapterSet.append(chapterIcon('M4 3.5h8v9.5L8 10.3 4 13z'), el('span', 'ymc-chapter-name', 'Chapter'));
  chapterMore.append(chapterIcon('M4 9.8 8 6l4 3.8'));
  chapterMore.title = 'All chapters';
  chapterGroup.append(chapterSet, chapterMore, chapterList);
  chapterList.hidden = true;
  chapterSet.addEventListener('click', () => {
    const now = player()?.time;
    if (now == null) return showNotice("Couldn't read the player's time", 'error');
    const at = chapterAt(chapters, now);
    selectChapters(at, at);
  });
  chapterMore.addEventListener('click', () => openChapters(chapterList.hidden));
  // The list scrolls, not the page or YouTube's fullscreen view.
  chapterList.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true });

  function chapterIcon(path) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' })) svg.setAttribute(name, value);
    const line = document.createElementNS(ns, 'path');
    for (const [name, value] of Object.entries({ d: path, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) line.setAttribute(name, value);
    svg.append(line);
    return svg;
  }

  // Asked for once a second until the page has them (see mount()).
  function readChapters() {
    if (!videoId || chaptersOf === videoId) return;
    let answer = null;
    const listen = (event) => { answer = event.detail; };
    document.addEventListener('ymc:chapters', listen);
    document.dispatchEvent(new CustomEvent('ymc:ask-chapters'));
    document.removeEventListener('ymc:chapters', listen);
    let read = null;
    try {
      read = JSON.parse(answer);
    } catch {
      // an old bridge, or none yet
    }
    if (read?.videoId !== videoId) return;
    chaptersOf = videoId;
    chapters = read.chapters;
    fillChapters();
    render();
  }

  // The selected chapters as [first, last], or null when Start and End aren't on chapter edges.
  function selectedChapters(duration) {
    if (!chapters.length || !duration || !draft?.start || !draft?.end) return null;
    const first = chapters.findIndex((chapter) => formatTime(chapter.start) === draft.start);
    if (first < 0) return null;
    const last = chapters.findIndex((_, i) => i >= first && chapterTimes(chapters, first, i, duration).end === draft.end);
    return last < 0 ? null : [first, last];
  }

  function selectChapters(first, last) {
    const duration = player()?.duration;
    if (!(duration > 0)) return showNotice("Couldn't read the video's length", 'error');
    const selected = selectedChapters(duration);
    if (selected?.[0] === first && selected[1] === last) {
      saveDraft(before ?? { start: '', end: '' });
      before = null;
      return;
    }
    if (!selected) before = { start: draft?.start ?? '', end: draft?.end ?? '' };
    saveDraft(chapterTimes(chapters, first, last, duration));
    if (chapterList.hidden) showNotice(chapters[first].title, 'chapter', 2500); // the open list shows it itself
  }

  function fillChapters() {
    openChapters(false);
    const rows = el('div', 'ymc-chapters-rows');
    rows.append(...chapters.map((chapter, i) => {
      const row = el('button', 'ymc-chapters-row');
      const picture = el(chapter.picture ? 'img' : 'span', 'ymc-chapters-picture');
      if (chapter.picture) {
        picture.loading = 'lazy';
        picture.alt = '';
        picture.src = chapter.picture;
      }
      const text = el('span', 'ymc-chapters-text');
      text.append(el('span', 'ymc-chapters-title', chapter.title), el('span', 'ymc-chapters-time'));
      row.append(picture, text);
      row.addEventListener('click', (event) => {
        const selected = event.shiftKey && selectedChapters(player()?.duration);
        if (selected) selectChapters(Math.min(selected[0], i), Math.max(selected[1], i));
        else selectChapters(i, i);
      });
      return row;
    }));
    chapterList.replaceChildren(rows, el('div', 'ymc-chapters-hint'));
  }

  function openChapters(open) {
    if (open === !chapterList.hidden) return;
    chapterList.hidden = !open;
    const playerElement = document.querySelector('#movie_player');
    playerElement?.classList.toggle('ymc-listing', open); // YouTube's controls stay up (content.css)
    if (!open) return;
    choosing = false;
    render();
    // Start with the chapter that's playing in the middle.
    const rows = chapterList.firstElementChild;
    const current = rows.querySelector('.current');
    if (current) rows.scrollTop = current.offsetTop - (rows.clientHeight - current.offsetHeight) / 2;
  }

  // As high as there's room for between the buttons and the top of the player, or under the buttons below
  // the video. Checked again while it's open: the player can change size, or go fullscreen.
  function fitChapters() {
    const group = chapterGroup.getBoundingClientRect();
    const top = document.querySelector('#movie_player')?.getBoundingClientRect().top ?? 0;
    // Not for the rows: the gap to the buttons (content.css), the line at the bottom, the rows' own
    // padding (12) and a little air at the top (8).
    const room = position === 'below'
      ? Math.max(160, window.innerHeight - group.bottom - 60)
      : Math.max(90, group.top - top - (position === 'video' ? 10 : 26) - chapterList.lastElementChild.offsetHeight - 20);
    chapterList.firstElementChild.style.maxHeight = `${Math.min(360, room)}px`;
  }

  // YouTube draws a video with chapters as pieces with gaps between them, so a time isn't quite where it
  // would be on a plain timeline. [{ time, x }]: the edges of the pieces, x from 0 to 1.
  function timelineEdges(duration) {
    const bar = band.parentElement?.getBoundingClientRect();
    const plain = [{ time: 0, x: 0 }, { time: duration, x: 1 }];
    const pieces = band.parentElement?.querySelectorAll('.ytp-chapter-hover-container') ?? [];
    if (!bar?.width || pieces.length < 2 || pieces.length !== chapters.length) return plain;
    const edges = [...pieces].flatMap((piece, i) => {
      const box = piece.getBoundingClientRect();
      return [{ time: chapters[i].start, x: (box.left - bar.left) / bar.width }, { time: chapters[i + 1]?.start ?? duration, x: (box.right - bar.left) / bar.width }];
    });
    return edges.every((edge, i) => !i || (edge.x >= edges[i - 1].x && edge.time >= edges[i - 1].time)) ? edges : plain;
  }

  // From a time to its x or back, between two edges. Where two pieces meet, a start belongs to the piece
  // after the gap (`side` 1) and an end to the one before it (`side` 0).
  function alongTimeline(edges, from, to, value, side = 1) {
    let i = side ? edges.findLastIndex((edge) => edge[from] <= value) : edges.findIndex((edge) => edge[from] >= value) - 1;
    i = Math.min(Math.max(i, 0), edges.length - 2);
    const [a, b] = [edges[i], edges[i + 1]];
    return a[to] + (b[from] > a[from] ? (value - a[from]) / (b[from] - a[from]) : 0) * (b[to] - a[to]);
  }

  function renderChapters(duration, now) {
    chapterGroup.hidden = !chapters.length;
    if (!chapters.length) return;
    const at = now == null ? 0 : chapterAt(chapters, now);
    const selected = drag?.moved ? null : selectedChapters(duration);
    const here = selected?.[0] === at && selected[1] === at;
    chapterGroup.classList.toggle('on', !!selected);
    chapterSet.title = here ? 'Selected. Click again for your own times' : `Select this chapter: ${chapters[at].title}`;
    if (chapterList.hidden) return;
    chapterList.lastElementChild.textContent = !selected ? 'Click a chapter to select it' : selected[0] === selected[1]
      ? 'Shift-click another to select everything up to it'
      : `${selected[1] - selected[0] + 1} chapters selected · ${formatTime(parseTime(draft.end) - parseTime(draft.start))} long`;
    fitChapters();
    for (const [i, row] of [...chapterList.firstElementChild.children].entries()) {
      row.classList.toggle('current', i === at);
      row.classList.toggle('selected', !!selected && i >= selected[0] && i <= selected[1]);
      const end = chapters[i + 1]?.start ?? duration;
      row.querySelector('.ymc-chapters-time').textContent = `${formatTime(chapters[i].start)}${end ? ` · ${formatTime(Math.round(end - chapters[i].start))} long` : ''}`;
    }
  }

  function nudge(field, delta) {
    const { [field]: value } = marks();
    if (value == null || Number.isNaN(value)) return;
    setMark(field, Math.round((value + delta) * 10) / 10);
  }

  async function startDownload(format) {
    const issue = problem();
    if (issue) return showNotice(issue, 'error');
    // Live points are taken at the current time; the whole video runs from 0 to the end (null).
    const { start, end } = wholeVideo() ? { start: 0, end: null } : marks();
    const res = await chrome.runtime.sendMessage({
      type: 'start',
      url: watchUrl(),
      start,
      end,
      format,
      title: document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, ''),
    });
    if (!res?.ok) showNotice(res?.error ?? 'Could not start the download', 'error');
  }

  function showNotice(text, kind, ms = 4000) {
    notice = { text, kind };
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice = null;
      render();
    }, ms);
    render();
  }

  // A long name is cut short in its title, so the clip's times and the format at the end
  // ("Title [1m00s-1m03s] (2).mp3") stay visible.
  function showSaved(file) {
    const name = file.split(/[\\/]/).pop();
    const cut = name.search(/( \[[^\]]*\])?( \(\d+\))?\.\w+$/);
    const title = cut > 0 ? name.slice(0, cut) : name;
    saved = title.length > 34 ? `${title.slice(0, 32).trimEnd()}…${name.slice(title.length)}` : name;
    notice = null;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => {
      saved = null;
      render();
    }, 6000);
  }

  // The page showed this download's progress (even when it's of another video), so it also
  // shows how it ended.
  function onJob(previous, next) {
    job = next ?? null;
    if (previous?.status === 'running' && job && job.status !== 'running') {
      if (job.status === 'done') showSaved(job.file ?? '');
      else if (job.status === 'error') showNotice(job.error, 'error', 8000);
      else showNotice('Cancelled', '');
    }
    render();
  }

  // What a running download is doing, for the Download button and the corner badge.
  function progress() {
    if (job?.status !== 'running') return null;
    const percent = job.phase === 'downloading' ? Math.round((job.percent ?? 0) * 100) : null;
    const doing = job.phase === 'gif' ? 'Making GIF…' : percent == null ? 'Preparing…' : `${percent}%`;
    return { percent, doing, here: job.url === watchUrl() };
  }

  // Dragging the band: a handle moves that point, the middle moves the whole clip, and a plain
  // click on the middle seeks there like a click on YouTube's own timeline. YouTube's playhead
  // sits above the middle, so it can still be grabbed inside the clip.
  //
  // Like YouTube's precise seeking, pulling the pointer up away from the timeline makes the steps
  // finer, and the video shows the frame at the point being dragged (paused meanwhile, resumed
  // after). FINE_STEPS are seconds per pixel, starting this far above the timeline; on the
  // timeline itself the clip follows the pointer. During a drag, a dashed line across the player
  // marks where each step size starts.
  const FINE_STEPS = [{ above: 40, step: 1, name: 'Fine' }, { above: 100, step: 0.25, name: 'Finer' },
    { above: 170, step: 0.1, name: 'Finest' }];
  const stepLabel = (fine) => `${fine.name} · ${fine.step} s steps`;
  const scrub = el('div', 'ymc-scrub');
  const scrubTime = el('span', 'ymc-scrub-time');
  const scrubHint = el('span', 'ymc-scrub-hint');
  scrub.append(scrubTime, scrubHint);
  const levels = el('div', 'ymc-levels');

  // Draws the level lines for this drag inside the player, so they also show in fullscreen.
  function showLevels(playerElement) {
    const box = playerElement.getBoundingClientRect();
    levels.replaceChildren(...drag.fine.map((fine) => {
      const line = el('div', 'ymc-level');
      line.style.top = `${drag.barTop - fine.above - box.top}px`;
      line.append(el('span', 'ymc-level-name', stepLabel(fine)));
      return line;
    }));
    levels.style.left = `${drag.barLeft - box.left}px`;
    levels.style.width = `${drag.width}px`;
    playerElement.append(levels);
  }

  function onPointerDown(event) {
    const { start, end, duration } = marks();
    if (event.button !== 0 || !duration) return;
    event.preventDefault(); // also stops the mousedown that would start YouTube's own scrubbing
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const target = event.currentTarget;
    const mode = target === startHandle ? 'start' : target === endHandle ? 'end' : 'move';
    const bar = band.parentElement.getBoundingClientRect();
    // On a short video, following the pointer can already be finer than some levels; skip those.
    const follow = duration / bar.width;
    drag = {
      mode, duration, start, end, moved: false, x0: event.clientX, y0: event.clientY,
      width: bar.width, barTop: bar.top, barLeft: bar.left, playing: !!player()?.playing, lastSeek: 0,
      edges: timelineEdges(duration), follow, fine: FINE_STEPS.filter((fine) => fine.step < follow),
      anchor: { x: event.clientX, level: 0, start, end }, // re-set whenever the step size changes
    };
  }

  function onPointerMove(event) {
    if (!drag) return;
    // YouTube's timeline would show its own preview for wherever the pointer is, which isn't
    // where a fine drag puts the point. Keep the moves from it, and hide its preview (content.css).
    event.stopPropagation();
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x0, event.clientY - drag.y0) < 3) return;
      drag.moved = true;
      if (drag.playing) pause();
      const playerElement = document.querySelector('#movie_player');
      if (playerElement) {
        playerElement.classList.add('ymc-dragging');
        playerElement.append(scrub);
        showLevels(playerElement);
      }
    }

    // Pick the step size from how far above the timeline the pointer is, and start over from
    // here whenever it changes so nothing jumps.
    const above = drag.barTop - event.clientY;
    const level = drag.fine.filter((fine) => above >= fine.above).length;
    if (level !== drag.anchor.level) {
      drag.anchor = { x: event.clientX, level, start: drag.start, end: drag.end };
      for (const [i, line] of [...levels.children].entries()) line.classList.toggle('current', i === level - 1);
    }

    const { mode, duration, anchor } = drag;
    const dx = event.clientX - anchor.x;
    const dragged = mode === 'end' ? anchor.end : anchor.start;
    const from = alongTimeline(drag.edges, 'time', 'x', dragged, mode === 'end' ? 0 : 1);
    const delta = level ? dx * drag.fine[level - 1].step : alongTimeline(drag.edges, 'x', 'time', from + dx / drag.width) - dragged;
    const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
    if (mode === 'start') {
      drag.start = clamp(anchor.start + delta, 0, anchor.end - 0.1);
    } else if (mode === 'end') {
      drag.end = clamp(anchor.end + delta, anchor.start + 0.1, duration);
    } else {
      const shift = clamp(delta, -anchor.start, duration - anchor.end);
      drag.start = anchor.start + shift;
      drag.end = anchor.end + shift;
    }

    // Show the frame at the point being dragged (the start when moving the whole clip).
    const shown = mode === 'end' ? drag.end : drag.start;
    if (performance.now() - drag.lastSeek > 120) {
      drag.lastSeek = performance.now();
      seek(shown);
    }
    const box = scrub.parentElement?.getBoundingClientRect();
    if (box) {
      scrub.style.left = `${clamp(event.clientX - box.left, 80, box.width - 80)}px`;
      scrub.style.top = `${Math.max(event.clientY - box.top - 18, 60)}px`;
    }
    scrubTime.textContent = formatTime(shown);
    scrubHint.textContent = level ? stepLabel(drag.fine[level - 1]) : drag.fine.length ? 'Drag up for finer steps' : '';
    render();
  }

  function endDrag(event) {
    if (!drag) return;
    const finished = drag;
    drag = null;
    scrub.remove();
    levels.remove();
    document.querySelector('#movie_player')?.classList.remove('ymc-dragging');
    if (finished.moved) {
      seek(finished.mode === 'end' ? finished.end : finished.start);
      if (finished.playing) play();
      saveDraft({ start: formatTime(finished.start), end: formatTime(finished.end) });
    } else if (event.type === 'pointerup' && finished.mode === 'move') {
      const bar = band.parentElement.getBoundingClientRect();
      seek(alongTimeline(timelineEdges(finished.duration), 'x', 'time', (event.clientX - bar.left) / bar.width));
    }
  }

  for (const part of timelineParts) {
    part.addEventListener('pointerdown', onPointerDown);
    part.addEventListener('pointermove', onPointerMove);
    part.addEventListener('pointerup', endDrag);
    part.addEventListener('pointercancel', endDrag);
    part.addEventListener('lostpointercapture', endDrag); // e.g. switching windows mid-drag
    for (const type of ['mousedown', 'click']) part.addEventListener(type, (event) => event.stopPropagation());
    part.addEventListener('mousemove', (event) => { if (drag) event.stopPropagation(); });
  }

  function renderMark(mark, value, locked) {
    mark.lock.hidden = !locked;
    mark.set.classList.toggle('live', !locked);
    // Live times tick along with playback; whole seconds keep them from flickering.
    const shown = value == null ? '–' : Number.isNaN(value) ? '?' : formatTime(locked ? value : Math.floor(value));
    mark.set.textContent = `${mark.name} ${shown}`;
  }

  function render() {
    if (dead) return;
    // Inside the player, CSS hides the buttons during ads; below it, the player's class can't reach.
    const ad = position === 'below' && !!document.querySelector('#movie_player.ad-showing');
    root.hidden = !(enabled && videoId) || ad;
    if (!(enabled && videoId)) {
      for (const part of timelineParts) part.hidden = true;
      corner.hidden = true;
      return;
    }

    const { start, end, startSet, endSet, duration, now } = marks();
    renderChapters(duration, now);
    renderMark(startMark, start, startSet);
    renderMark(endMark, end, endSet);

    // Mark the timeline once a point has been set; with both live it would have no width.
    const issue = problem();
    const valid = duration && !issue;
    for (const part of timelineParts) part.hidden = !(startSet || endSet) || !valid;
    band.classList.toggle('dragging', !!drag?.moved);
    if (!band.hidden) {
      const edges = timelineEdges(duration);
      const left = alongTimeline(edges, 'time', 'x', start) * 100;
      const right = alongTimeline(edges, 'time', 'x', Math.min(end, duration), 0) * 100;
      band.style.left = `${left}%`;
      band.style.width = `${right - left}%`;
      startHandle.style.left = `${left}%`;
      endHandle.style.left = `${right}%`;
    }

    const running = progress();
    const whole = wholeVideo();
    if (running) choosing = false;
    download.hidden = choosing;
    download.title = whole ? 'Download the whole video as MP3 or MP4' : 'Download the clip as MP3, MP4 or GIF';
    choice.hidden = !choosing;
    gifPick.hidden = whole;
    download.disabled = !!running;
    download.classList.toggle('busy', !!running);
    download.classList.toggle('determinate', running?.percent != null);
    download.style.setProperty('--progress', `${running?.percent ?? 0}%`);
    downloadLabel.textContent = !running ? 'Download' : running.here ? running.doing : 'Busy…';
    tip.hidden = !saved;
    tipFile.textContent = saved ?? '';

    const format = (job?.format ?? 'mp3').toUpperCase();
    const cornerMessage = running
      ? (running.here && job.phase === 'gif' ? 'Making GIF…' : `Saving ${running.here ? format : 'another video'} · ${running.doing}`)
      : saved ? `✓ Downloaded · ${saved}` : notice?.text;
    cornerText.textContent = cornerMessage ?? '';
    corner.className = `ymc-corner ${running ? 'busy' : saved ? 'ok' : notice?.kind ?? ''}`;
    corner.hidden = position === 'below' || !cornerMessage;

    // A live point can be "wrong" for a moment while you scrub, so only nag once both are set.
    const message = notice
      ?? (issue && startSet && endSet ? { text: issue, kind: 'error' } : null)
      ?? (choosing && whole ? { text: 'Whole video · no Start or End set', kind: '' } : null);
    status.textContent = message?.text ?? '';
    status.className = `ymc-status ${message?.kind ?? ''}`;
  }

  // Live points follow playback and scrubbing; the band also needs the video's length.
  function onTime(event) {
    if (event.type === 'durationchange' || !draft?.start || !draft?.end || chapters.length) render();
  }

  // Puts the buttons where the popup's Position setting says, and the band on the timeline.
  // YouTube can rebuild parts of the page, so this also re-attaches anything that went missing.
  //  - video: floating above the timeline, inside YouTube's controls so they fade together
  //  - bar:   in the control bar, between YouTube's left and right button groups
  //  - below: under the player, above the video's title, always visible
  function mount() {
    if (dead) return;
    readChapters();
    const player = document.querySelector('#movie_player');
    const bar = player?.querySelector('.ytp-progress-bar');
    for (const part of timelineParts) {
      if (bar && part.parentElement !== bar) bar.append(part);
    }
    if (player && corner.parentElement !== player) player.append(corner);

    root.className = `ymc-root ymc-${position}${arrowsOnHover ? '' : ' ymc-arrows-always'}`;
    // A small player's control bar has no room for the word "Chapter", only for its icon.
    root.classList.toggle('ymc-narrow', position === 'bar' && !(player?.clientWidth >= 1100));
    if (position === 'bar') {
      const right = player?.querySelector('.ytp-chrome-controls > .ytp-right-controls');
      if (right && root.nextElementSibling !== right) right.before(root);
    } else if (position === 'below') {
      const below = document.querySelector('ytd-watch-flexy #below');
      if (below && below.firstElementChild !== root) below.prepend(root);
    } else {
      const controls = player?.querySelector('.ytp-chrome-bottom');
      if (controls && root.parentElement !== controls) controls.append(root);
    }
  }

  // YouTube navigates between videos without reloading the page.
  async function onNavigate() {
    const id = location.pathname === '/watch' ? videoIdFromUrl(location.href) : null;
    if (id !== videoId) {
      finishEdit(false);
      videoId = id;
      drag = null;
      chapters = [];
      chaptersOf = null;
      before = null;
      openChapters(false);
      draft = id ? (await shared.get(`draft:${id}`))[`draft:${id}`] ?? null : null;
    }
    mount();
    render();
  }

  const tick = setInterval(() => {
    if (superseded()) return teardown();
    mount();
    // Below the video: picks up ads starting and ending. The list and the band: the player changing size.
    if (position === 'below' || !chapterList.hidden || !band.hidden) render();
  }, 1000);

  const mediaEvents = ['timeupdate', 'seeking', 'seeked', 'durationchange'];

  function teardown() {
    dead = true;
    clearInterval(tick);
    document.removeEventListener('yt-navigate-finish', onNavigate);
    document.removeEventListener('pointerdown', onOutsidePointer, true);
    for (const type of mediaEvents) document.removeEventListener(type, onTime, true);
    try {
      chrome.storage.local.onChanged.removeListener(onLocalChange);
      shared.onChanged.removeListener(onSessionChange);
    } catch {
      // the extension context is already gone
    }
    root.remove();
    corner.remove();
    scrub.remove();
    levels.remove();
    document.querySelector('#movie_player')?.classList.remove('ymc-dragging', 'ymc-editing', 'ymc-listing');
    for (const part of timelineParts) part.remove();
  }

  function onLocalChange(changes) {
    if (changes.playerButtons) enabled = changes.playerButtons.newValue ?? SETTINGS.playerButtons;
    if (changes.buttonsPosition) position = changes.buttonsPosition.newValue ?? SETTINGS.buttonsPosition;
    if (changes.arrowsOnHover) arrowsOnHover = changes.arrowsOnHover.newValue ?? SETTINGS.arrowsOnHover;
    if (changes.buttonsPosition || changes.arrowsOnHover) mount();
    render();
  }

  function onSessionChange(changes) {
    const key = `draft:${videoId}`;
    if (videoId && changes[key]) {
      draft = changes[key].newValue ?? null;
      render();
    }
    if (changes.job) onJob(changes.job.oldValue, changes.job.newValue);
  }

  // Listen before reading, so a setting changed while this loads isn't missed. (A change made
  // during the reads arrives after them, so the newer value wins.)
  chrome.storage.local.onChanged.addListener(onLocalChange);
  shared.onChanged.addListener(onSessionChange);
  ({ playerButtons: enabled, buttonsPosition: position, arrowsOnHover } = await chrome.storage.local.get(SETTINGS));
  ({ job = null } = await shared.get('job'));
  if (superseded()) return; // a newer copy started while this one loaded; this copy's tick tears it down

  document.addEventListener('yt-navigate-finish', onNavigate);
  document.addEventListener('pointerdown', onOutsidePointer, true);
  // Media events don't bubble, but they do pass through a capturing listener on the document.
  for (const type of mediaEvents) document.addEventListener(type, onTime, true);

  onNavigate();
})();
