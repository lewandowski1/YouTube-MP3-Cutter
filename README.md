# YouTube MP3 Cutter

A Chrome extension that saves part of a YouTube video as an MP3 (audio), an MP4 (video) or a GIF. You pick a start and end time, click **Download**, and the clip is saved to your Downloads folder, or to any folder you choose.

Chrome extensions can't download YouTube's streams by themselves, so the extension works with a small local helper app (`host/`). The helper uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) to find the streams and ffmpeg to cut and encode them. Cuts are exact (to the sample for audio, to the frame for video), and only the part of the stream that's needed gets downloaded.

## Setup (one time)

1. **Install the helper.** Double-click **Install helper (Windows)** or, on a Mac, **Install helper (Mac)**. Nothing has to be installed first, and it needs no administrator rights or password. It takes about a minute, and when it's done it opens Chrome's extensions page and shows the `extension` folder.

   It runs `host\install.ps1` (Windows) or `host/install.sh` (Mac and Linux). The script downloads [uv](https://docs.astral.sh/uv/), which fetches a Python of the helper's own. It then installs yt-dlp, ffmpeg (from the [imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg) package) and Deno (the JavaScript runtime that yt-dlp needs for YouTube) into `host\.venv`, and registers the helper with Chrome and with Firefox. Everything stays inside `host\`: uv and Python go in `host\tools`. It all comes to about 100 MB of downloads.

   - **If Windows blocks it** ("Smart App Control blocked a file", with no way to run it anyway): right-click the zip you downloaded, choose **Properties**, tick **Unblock**, click **OK** and unzip it again. Windows blocks script files that came from the internet, and Unblock removes that mark. If Windows asks instead, click **Run**, or **More info** and then **Run anyway**.
   - **If your Mac won't open it** (it can't check files from developers who aren't registered with Apple): in **System Settings**, open **Privacy & Security**, scroll down and click **Open Anyway**. On macOS 14 or older, right-click the file and choose **Open**.
   - **From a terminal:** `powershell -ExecutionPolicy Bypass -File host\install.ps1` on Windows, or `bash host/install.sh` on a Mac or Linux. Add `-NoOpen` (Windows) or `--no-open` (Mac) to skip opening Chrome and the folder at the end. On Linux the script works the same way and doesn't open anything.

2. **Load the extension.** On `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the `extension` folder. Pin the extension so its icon is easy to reach.

## Usage

1. Open a YouTube video and click the extension icon.
2. Set **Start** and **End**. Type a time (`1:23`, `1:23.5`, `83`, `2m30s`), or press **Now** to use the video's current position. Once one of them is filled in, the other one follows the video's current time while it's empty, which its grey placeholder shows. Leave both empty to download the whole video.
3. Pick **MP3 audio**, **MP4 video** or **GIF**, then click **Download**. The file is saved as `Title [1m23s-2m45s].mp3` (or `.mp4`, `.gif`) in your Downloads folder (or the folder chosen under **Save to**), or as `Title.mp3` for the whole video.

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
- **Shift-click** **Start** or **End** to type a time instead: its label turns into a box with the current time in it. Type any form the popup takes (`1:23`, `1:23.5`, `83`, `2m30s`) and press Enter (or click elsewhere) to set and lock it. Esc keeps the old time, and an empty box unlocks the point. YouTube's controls stay up while you type, and its keyboard shortcuts don't fire.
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

### Chapters

On a video with chapters (the pieces its timeline is cut into, usually from timestamps in the description), a **Chapter** button shows up next to Start and End:

- Click it to select the chapter that's playing: Start and End are set to its edges and locked. Click it again to go back to the times you had before.
- The arrow next to it lists all chapters, with their pictures, times and lengths. Click one to select it. Shift-click another to select everything from the one to the other.
- Everything else works as before: after selecting a chapter you can drag its edges, move them with the arrows or unlock them.

The popup has the same for the chapter that's playing. Without chapters, neither shows. When YouTube hasn't made chapters of the timestamps in a video's description, they're read from there.

### Pop-out mode

Click the pop-out button (↗) in the popup's top-right corner to open the cutter in its own small window. That window stays open while you scrub and play the video, so you can press **Now** for the start, keep watching, and press **Now** again for the end. The pop-out follows the active tab in your browser window, so switching tabs or videos switches what it cuts.

Chrome can't keep extension windows on top of other windows, so put the pop-out beside the browser window or on a second screen.

### Where files go

**Save to**, under the Download button, says where clips are saved: **Downloads** at first. Click it to open your system's own folder picker. Any folder works, since the helper app writes the files itself. The arrow next to **Change** goes back to Downloads. The choice is kept in the extension's storage, and the helper creates the folder again if it's gone. The dialog is asked for through the background script, because the popup can close when the dialog takes the focus; the popup then opens again once a folder is chosen (where the browser allows it).

A helper from before 1.5.0 can't open the picker and saves to Downloads whatever the popup says: double-click **Install helper** in the new download to update it.

### MP3 notes

MP3s are tagged so music players show them properly:

- **Title and artist:** the song and artist when YouTube lists them for the video. Otherwise the artist is the channel ("Adele" for "AdeleVEVO" or "Adele - Topic"), and the title is the video's title, without the artist in front of it ("Adele - Hello" on Adele's channel) or a trailing "(Official Video)", "(Lyrics)" and the like. The album is added when YouTube has one. The file name stays the video's full title.
- **Cover art:** the video's thumbnail, 720 pixels wide, as the MP3's front cover. That adds about 50 KB, roughly 1–3% of a song. Switch off **Cover art in MP3s** in the popup to leave it out. If the thumbnail can't be fetched, the MP3 is saved without one.

MP4 clips get the same title and artist. A helper from before 1.4.0 ignores the switch and adds no cover art: double-click **Install helper** in the new download to update it.

### MP4 notes

MP4 clips are re-encoded (H.264 + AAC) so that they start and end on the exact frame you picked. That takes longer than MP3: on this PC a 1-minute 1080p60 clip takes about 10 seconds. The whole video has nothing to cut, so its video is copied as YouTube sends it: that's about as quick as the download itself, and keeps the original quality. Video is capped at 1080p by default. See `mp4_max_height` below.

### GIF notes

GIFs have no sound. By default they're 480 pixels wide at 15 frames per second, loop forever, and can be up to 30 seconds long. That's why a GIF always needs a Start and End: the whole video is offered as MP3 or MP4 only.

The GIF format itself has almost no size limit (up to 65,535 × 65,535 pixels, any number of frames). The real limit is file size, because GIF stores video inefficiently: only 256 colors per frame and little compression between frames. Expect roughly 0.2 to 1 MB per second at the default settings, depending on how much moves in the picture. For example, a busy 10-second scene came out at 10.6 MB, and a calm 20-second one at 4.2 MB. Many chat apps and sites limit uploads to around 10 MB, so short GIFs work best. To make smaller files, lower `gif_width` or `gif_fps` (see below), or download an MP4 instead. It's much smaller for the same clip, and it has sound.

The 30-second limit also keeps the helper's memory use in check: it holds all frames while it picks the 256 colors.

## When downloads stop working

YouTube changes things regularly, and yt-dlp releases fixes soon after. Double-click **Install helper** again to update it (or run `host\install.ps1` / `host/install.sh`). Your settings in `host\config.json` are kept.

With an outdated yt-dlp, YouTube refuses some of the downloads (403). The helper then looks the video up again, up to three more times, before it says so.

After replacing the files with a newer version, reload the extension: the popup shows **Reload** when the files are newer than the version that's running. Until then the browser shows the new popup but keeps running the old background script.

The helper writes errors to `host\host.log`.

## Options

`host\config.json` is created by the installer. You can add:

- `output_dir`: save somewhere other than Downloads when the popup's **Save to** says Downloads (on a Mac, for example `"/Users/you/Music/Clips"`). A folder chosen in the popup comes first.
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

## Firefox

The extension also runs in Firefox 140 and later, with the same helper. `site\make-zip.ps1` also builds `store\youtube-mp3-cutter-firefox.zip`: the `extension` folder with Firefox's settings in `manifest.json` (its add-on ID `youtube-mp3-cutter@nikma.xyz`, which the helper's installer allows and which must never change, the minimum version, the statement that it collects no data, and its background script as a plain script instead of Chrome's service worker; Chrome's `key` is left out). Firefox only installs extensions that Mozilla has signed, so that zip goes to Mozilla for signing.

The code works in both browsers as it is: it calls the extension API through `browser` where it exists (Firefox) and `chrome` otherwise. The one difference is where the popup, the player buttons and the background share the current download and each video's times. Chrome uses session storage, and Firefox's build uses local storage, because Firefox doesn't let the player buttons (a content script) use session storage. There, background.js clears those keys whenever Firefox starts (`sharedStorage` in `common.js`).

To try the Firefox build without signing: in Firefox, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and pick `manifest.json` inside the unzipped Firefox zip. Firefox removes temporary add-ons when it closes.

## Support and website links

At the bottom of the popup, **Support the creator** opens the donate page on nikma.xyz (Ko-fi and crypto), **Visit creator website** opens the extensions site and **Contact the creator on X** opens @xnikma on X. The addresses are in `LINKS` at the bottom of `extension/popup.js`; while one is `null`, its button shows "Coming soon".

## Notes

- After updating the extension's files, click the reload button on its card in `chrome://extensions`. Open YouTube tabs get the player buttons without a page reload.
- If you move this folder, double-click **Install helper** again, because the browsers store the helper's location.
- On a Mac, **Show in folder** shows the file in Finder.
- Age-restricted, members-only and private videos need a signed-in session and won't work. Neither will live streams while they're live.
- The extension's ID is fixed by the `key` in `extension/manifest.json` (`fkhbpcchgimkomopejfdihjokdmkafpn`), and its Firefox build's ID is `youtube-mp3-cutter@nikma.xyz`. The helper only accepts connections from those two.
- To remove the helper from Chrome and Firefox, run `host\uninstall.ps1` (on a Mac, `bash host/uninstall.sh`), then delete the folder: the helper's Python, ffmpeg and Deno are all inside it.
- `install.sh`, the other `.sh` files and `Install helper (Mac).command` need Unix line endings (LF), and the Mac needs them marked as executable. `site\make-zip.ps1` takes care of both when it packs the zip, whatever an editor on Windows saved.
- On Windows the helper's environment is made with Python's own `venv` rather than `uv venv`: Windows 11's Smart App Control blocks the launcher that `uv venv` puts in it.

Only download content you have the right to use.

## Source and license

The source is on GitHub: https://github.com/lewandowski1/YouTube-MP3-Cutter

The code is under the MIT license (see `LICENSE`). The demo video in `site/` uses footage from Blender Studio's *Spring*, under CC BY 4.0.
