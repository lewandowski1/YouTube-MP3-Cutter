// Runs in the YouTube page's own JavaScript world (not the extension's isolated one), so it can
// use the player's API. content.js asks for the player's state with a "ymc:ask" event and gets the
// answer back synchronously as a JSON string in a "ymc:answer" event. "ymc:seek" (detail: seconds),
// "ymc:pause" and "ymc:play" control the player.
//
// The player API is the reliable source: the <video> element's own clock can be reset when
// YouTube reloads the stream, and it plays ads too.
//
// Bump the version in the guard when changing this file: a copy injected by an older version of
// the extension stays in open tabs, and the new one has to be allowed to register next to it.
if (!window.__ymcPlayerBridge3) {
  window.__ymcPlayerBridge3 = true;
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
}
