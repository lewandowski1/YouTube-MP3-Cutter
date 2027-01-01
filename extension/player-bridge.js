// Runs in the YouTube page's own JavaScript world (not the extension's isolated one), so it can
// use the player's API. content.js asks for the player's state with a "ymc:ask" event and gets the
// answer back synchronously as a JSON string in a "ymc:answer" event. "ymc:seek" (detail: seconds),
// "ymc:pause" and "ymc:play" control the player. "ymc:ask-chapters" is answered the same way with a
// "ymc:chapters" event: the video's chapters, or null while the page is still loading them.
//
// The player API is the reliable source: the <video> element's own clock can be reset when
// YouTube reloads the stream, and it plays ads too.
//
// Bump the version in the guard when changing this file: a copy injected by an older version of
// the extension stays in open tabs, and the new one has to be allowed to register next to it.
if (!window.__ymcPlayerBridge4) {
  window.__ymcPlayerBridge4 = true;
  const player = () => document.querySelector('#movie_player');
  document.addEventListener('ymc:ask', () => {
    const p = player();
    const answer = p?.getCurrentTime
      ? {
          time: p.getCurrentTime(),
          duration: p.getDuration(),
          videoId: p.getVideoData?.()?.video_id ?? null,
          playing: p.getPlayerState?.() === 1,
        }
      : null;
    document.dispatchEvent(new CustomEvent('ymc:answer', { detail: JSON.stringify(answer) }));
  });
  document.addEventListener('ymc:seek', (event) => player()?.seekTo?.(Number(event.detail), true));
  document.addEventListener('ymc:pause', () => player()?.pauseVideo?.());
  document.addEventListener('ymc:play', () => player()?.playVideo?.());

  // [{ title, start, picture }] in seconds. The chapters on YouTube's timeline are in the page's data; a
  // video whose description has times that YouTube didn't make chapters of gets them from there.
  function chapters() {
    const id = player()?.getVideoData?.()?.video_id;
    const page = document.querySelector('ytd-watch-flexy')?.data;
    // Right after navigating, both can still be of the previous video.
    if (!id || page?.currentVideoEndpoint?.watchEndpoint?.videoId !== id) return null;
    const markers = page.playerOverlays?.playerOverlayRenderer?.decoratedPlayerBarRenderer
      ?.decoratedPlayerBarRenderer?.playerBar?.multiMarkersPlayerBarRenderer?.markersMap ?? [];
    const own = markers.find((marker) => marker.value?.chapters?.length > 1)?.value.chapters ?? [];
    const found = own.map(({ chapterRenderer: c }) => ({
      title: c?.title?.simpleText ?? c?.title?.runs?.map((run) => run.text).join('') ?? '',
      start: c?.timeRangeStartMillis / 1000,
      picture: c?.thumbnail?.thumbnails?.[0]?.url ?? null,
    })).filter((chapter) => chapter.start >= 0);
    if (found.length > 1) return { videoId: id, chapters: found };
    const details = player().getPlayerResponse?.()?.videoDetails;
    return { videoId: id, chapters: details?.videoId === id ? fromText(details.shortDescription ?? '', +details.lengthSeconds) : [] };
  }

  // Lines like "3:43 Name", "1. Name - 3:43" or "[0:00 - 3:43] Name". They have to go up in time, or
  // it's something else (opening hours, a recipe…).
  function fromText(text, duration) {
    const time = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?![\d:])/;
    const range = new RegExp(`[([]?${time.source}\\s*[-–—]\\s*${time.source}[)\\]]?`);
    const list = [];
    for (const line of text.split('\n')) {
      const hit = line.match(time);
      // At the start of the line (after a number or a symbol at most) or at its end, not inside a sentence.
      if (!hit || (!/^[\s\p{P}\p{S}\d]*$/u.test(line.slice(0, hit.index)) && line.slice(hit.index + hit[0].length).trim().length > 1)) continue;
      const start = (+hit[1] || 0) * 3600 + +hit[2] * 60 + +hit[3];
      const title = line.replace(range, ' ').replace(new RegExp(time, 'g'), ' ').replace(/https?:\S+/g, '').replace(/\(\s*\)|\[\s*\]/g, '')
        .replace(/^[^\p{L}\p{N}"'“(]+/u, '').replace(/^\d{1,3}\s*[.):\-–—]\s+/, '').replace(/^[^\p{L}\p{N}"'“(]+|[\s\-–—|:([]+$/gu, '').trim();
      list.push({ title: title || line.trim(), start, picture: null });
    }
    const rising = list.every((chapter, i) => !i || chapter.start > list[i - 1].start);
    return list.length > 1 && rising && list.at(-1).start < duration ? list : [];
  }

  document.addEventListener('ymc:ask-chapters', () => {
    let answer = null;
    try {
      answer = chapters();
    } catch {
      // YouTube changed its data: no chapters, and everything else keeps working
    }
    document.dispatchEvent(new CustomEvent('ymc:chapters', { detail: JSON.stringify(answer) }));
  });
}
