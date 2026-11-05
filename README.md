# YouTube MP3 Cutter

A Chrome extension that saves part of a YouTube video as an MP3 (audio), an MP4 (video) or a GIF. You pick a start and end time, click **Download**, and the clip is saved to your Downloads folder.

Chrome extensions can't download YouTube's streams by themselves, so the extension works with a small local helper app (`host/`). The helper uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) to find the streams and ffmpeg to cut and encode them. Cuts are exact (to the sample for audio, to the frame for video), and only the part of the stream that's needed gets downloaded.

## Setup (one time)

1. **Install the helper.**

   **On Windows**, in PowerShell, from this folder:

   ```powershell
   powershell -ExecutionPolicy Bypass -File host\install.ps1
   ```

   This creates a Python environment in `host\.venv` with yt-dlp, installs ffmpeg through winget if it's missing (plus Deno if neither Deno nor Node.js is installed), and registers the helper with Chrome. It needs Python 3.10 or newer.

   **On a Mac**, in Terminal, from this folder:

   ```sh
   bash host/install.sh
   ```

   (Or type `bash ` with a space, drag `install.sh` from the `host` folder into the Terminal window, and press Return.) This does the same as on Windows, with [Homebrew](https://brew.sh) instead of winget: anything missing (Python 3.10 or newer, ffmpeg, and Deno if neither Deno nor Node.js is installed) is installed with `brew`. Install Homebrew first if you don't have it. The Python that comes with macOS is too old, so the script skips it.

   The same script works on Linux, except that it can't install what's missing: it tells you which package to install (for example `sudo apt install ffmpeg`) and stops.

2. **Load the extension.** Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the `extension` folder. Pin the extension so its icon is easy to reach.

## Usage

1. Open a YouTube video and click the extension icon.
2. Set **Start** and **End**. Type a time (`1:23`, `1:23.5`, `83`, `2m30s`), or press **Now** to use the video's current position. Once one of them is filled in, the other one follows the video's current time while it's empty, which its grey placeholder shows. Leave both empty to download the whole video.
3. Pick **MP3 audio**, **MP4 video** or **GIF**, then click **Download**. The file is saved as `Title [1m23s-2m45s].mp3` (or `.mp4`, `.gif`) in your Downloads folder, or as `Title.mp3` for the whole video.

The popup remembers your times for each video, even though it closes when you click back into the page. You can close it while a download runs, and you'll get a notification when the file is saved. If you open the popup on a page that isn't a YouTube video, it asks for a YouTube link instead.

### Buttons on the YouTube player

The extension adds its buttons to YouTube's player, in the control bar unless you choose otherwise. You can turn them off with **Start/End buttons on the YouTube player** at the bottom of the popup. Under that switch, choose where the buttons go:

- **In bar** (the default): in YouTube's control bar, between its own buttons. They show and hide with YouTube's controls. On a narrow player, YouTube's chapter title gets cut short to make room.
- **On video**: floating just above YouTube's timeline. They also show and hide with the controls.
- **Below video**: under the player, above the video's title. They're always visible, in YouTube's light or dark theme.

Below that, **Show the ‹ › arrows only on hover** (on by default) keeps the arrows next to Start and End hidden until you point at them. Turn it off to always show them.

Then you can mark the clip while you watch and scrub:

- Until you set them, **Start** and **End** follow the video and show its current time, dimmed.
- Click **Start** or **End** to lock that point at the current time. A 🔒 appears next to it. Click the 🔒 to unlock it, so it follows the video again.
- Point at **Start** or **End** and an arrow slides out on each side (unless you've set them to always show): **‹** and **›** move that point by 0.1 s. Hold Shift while you click to move it by 1 s.
- **Download** asks **MP3**, **MP4** or **GIF**, then saves the clip. Click **×** or anywhere else to back out. A point that isn't locked is taken at the moment you pick the format.
- With neither point locked, **Download** saves the whole video, as **MP3** or **MP4**.
- While it works, the button shows a spinner and the progress, and fills up as it goes. When YouTube hides its controls (while the video plays and the pointer is elsewhere), a small badge in the player's top-right corner shows the progress instead. When the file is saved, a tooltip names it for a few seconds.

Once a point is locked, the clip is marked in yellow on YouTube's timeline. With only Start locked, the yellow band grows from Start to the playhead as the video plays. You can drag on the band:

- Drag either yellow handle to move Start or End.
- Drag the middle to move the whole clip.
- For precise cuts, pull the pointer up away from the timeline while you drag. The steps get finer the higher you go: **Fine** (1 s per pixel), **Finer** (0.25 s) and **Finest** (0.1 s). Dashed lines across the player show where each one starts, and the one you're in turns yellow. A label next to the pointer shows the time and the current step size. On a short video, the levels that wouldn't be finer than the timeline itself are left out. The video jumps to the point you're dragging so you see the exact frame. If it was playing, it pauses while you drag and resumes afterwards.
- A plain click on the band seeks there, like clicking YouTube's timeline. You can still grab YouTube's playhead inside the band.

Dragging locks both Start and End.

The times are the same ones the popup uses, and changes on either side show up on the other right away. The buttons hide during ads.

### Pop-out mode

Click the pop-out button (↗) in the popup's top-right corner to open the cutter in its own small window. That window stays open while you scrub and play the video, so you can press **Now** for the start, keep watching, and press **Now** again for the end. The pop-out follows the active tab in your browser window, so switching tabs or videos switches what it cuts.

Chrome can't keep extension windows on top of other windows, so put the pop-out beside the browser window or on a second screen.

### MP4 notes

MP4 clips are re-encoded (H.264 + AAC) so that they start and end on the exact frame you picked. That takes longer than MP3: on this PC a 1-minute 1080p60 clip takes about 10 seconds. The whole video has nothing to cut, so its video is copied as YouTube sends it: that's about as quick as the download itself, and keeps the original quality. Video is capped at 1080p by default. See `mp4_max_height` below.

### GIF notes

GIFs have no sound. By default they're 480 pixels wide at 15 frames per second, loop forever, and can be up to 30 seconds long. That's why a GIF always needs a Start and End: the whole video is offered as MP3 or MP4 only.

The GIF format itself has almost no size limit (up to 65,535 × 65,535 pixels, any number of frames). The real limit is file size, because GIF stores video inefficiently: only 256 colors per frame and little compression between frames. Expect roughly 0.2 to 1 MB per second at the default settings, depending on how much moves in the picture. For example, a busy 10-second scene came out at 10.6 MB, and a calm 20-second one at 4.2 MB. Many chat apps and sites limit uploads to around 10 MB, so short GIFs work best. To make smaller files, lower `gif_width` or `gif_fps` (see below), or download an MP4 instead. It's much smaller for the same clip, and it has sound.

The 30-second limit also keeps the helper's memory use in check: it holds all frames while it picks the 256 colors.

## When downloads stop working

YouTube changes things regularly, and yt-dlp releases fixes soon after. Re-run the installer to update it:

```powershell
powershell -ExecutionPolicy Bypass -File host\install.ps1
```

On a Mac or Linux: `bash host/install.sh`.

The helper writes errors to `host\host.log`.

## Options

`host\config.json` is created by the installer. You can add:

- `output_dir`: save somewhere other than Downloads (on a Mac, for example `"/Users/you/Music/Clips"`).
- `mp4_max_height`: the highest video resolution for MP4 clips (default `1080`). Higher resolutions encode more slowly.
- `gif_width`: GIF width in pixels (default `480`). The height follows the video's shape.
- `gif_fps`: GIF frames per second (default `15`). Lower values give smaller files and choppier motion.
- `gif_max_seconds`: the longest GIF allowed (default `30`).

```json
{
  "ffmpeg": "...",
  "js_runtime": "...",
  "output_dir": "D:\\Music\\Clips",
  "mp4_max_height": 1440,
  "gif_width": 360,
  "gif_fps": 12
}
```

The helper reads this file at the start of every download, so changes apply right away.

## Download page

`site/` is a one-page website for the extension: a looping demo video (`demo.mp4`, with `poster.webp` as its first frame; the footage is Blender Studio's *Spring*, CC BY 4.0, credited at the bottom of the page), the logo (`icon.png`) and name, a short description, a download link and the install tutorial. The hub's card plays `card.mp4`, a smaller copy of the demo (see `../extensions-site/README.md`). `screenshot.webp` is a still picture of the extension; the pages don't use it. It's plain static files, so any static host can serve the folder as-is (GitHub Pages, Netlify, your own server). After changing the extension or the helper, raise `version` in `extension/manifest.json` (the popup shows it next to the name), then rebuild the download, which also updates the version and size shown on the page:

```powershell
powershell -ExecutionPolicy Bypass -File site\make-zip.ps1
```

The page is also linked from the hub site in `../extensions-site`, which copies it in. The install tutorial at the bottom of the page comes from `../extensions-site/install.html`: edit it there, and its `build.ps1` updates this page.

## Support and website links

At the bottom of the popup, **Support the creator** opens the Ko-fi page and **Visit creator website** opens the extensions site. Both addresses are in `LINKS` at the bottom of `extension/popup.js`; while one is `null`, its button shows "Coming soon".

## Notes

- After updating the extension's files, click the reload button on its card in `chrome://extensions`. Open YouTube tabs get the player buttons without a page reload.
- If you move this folder, re-run the installer (`install.ps1`, or `install.sh` on a Mac), because Chrome stores the helper's location.
- On a Mac, **Show in folder** shows the file in Finder.
- Age-restricted, members-only and private videos need a signed-in session and won't work. Neither will live streams while they're live.
- The extension's ID is fixed by the `key` in `extension/manifest.json` (`fkhbpcchgimkomopejfdihjokdmkafpn`). The helper only accepts connections from that ID.
- To remove the helper from Chrome, run `host\uninstall.ps1` (on a Mac, `bash host/uninstall.sh`).
- `install.sh` and the other `.sh` files need Unix line endings (LF). `site\make-zip.ps1` converts them when it packs the zip, in case an editor on Windows saved them with CRLF.

Only download content you have the right to use.

## Source and license

The source is on GitHub: https://github.com/lewandowski1/YouTube-MP3-Cutter

The code is under the MIT license (see `LICENSE`). The demo video in `site/` uses footage from Blender Studio's *Spring*, under CC BY 4.0.
