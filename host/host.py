"""Native messaging host for the YouTube MP3 Cutter extension.

Chrome starts this through run_host.bat (Windows) or run_host.sh (Mac, Linux) and
talks to it over stdin/stdout with length-prefixed JSON messages. A download resolves the audio stream with yt-dlp,
then cuts and encodes the requested range to MP3 or MP4 with ffmpeg in one pass, which
keeps the cut points accurate (yt-dlp's own --download-sections stream-copies
and can start several seconds early). MP3s get the song's title and artist, and the
video's thumbnail as cover art.
"""
import http.client
import json
import math
import os
import re
import shutil
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOG_PATH = HERE / "host.log"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
YOUTUBE_URL = re.compile(r"^https://(www\.|m\.|music\.)?(youtube\.com|youtu\.be)/")
CHILD_ENV = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
INSTALLER = "host\\install.ps1" if os.name == "nt" else "host/install.sh"
# How to update the helper, in the words the toolbar panel uses (see common.js).
UPDATE_HELPER = {"win32": 'double-click "Install helper (Windows)" in the folder you unzipped',
                 "darwin": 'double-click "Install helper (Mac)" in the folder you unzipped'}.get(
                     sys.platform, "run bash host/install.sh")


def tls_context():
    """certifi's certificates (installed with yt-dlp) where there are any: the Python from
    python.org on a Mac doesn't use the system's, so HTTPS fails without them."""
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except (ImportError, OSError):
        return ssl.create_default_context()


TLS = tls_context()

_send_lock = threading.Lock()
_out = None
config = {}


class UserError(Exception):
    """An error whose message is shown to the user as-is."""


class Refused(UserError):
    """YouTube answered 403 to a stream's address. A newly looked up address often works."""

    def __init__(self):
        super().__init__(f"YouTube refused the download. If it keeps happening, {UPDATE_HELPER} "
                         "to update the helper, then try again.")


class Cancelled(Exception):
    pass


def setup_stdio():
    """Keep a private handle to the real stdout for Chrome, and point fd 1/2 at the
    log so stray output (ours or a child's) can never corrupt the message stream."""
    global _out
    if os.name == "nt":
        import msvcrt

        msvcrt.setmode(0, os.O_BINARY)
        msvcrt.setmode(1, os.O_BINARY)
    _out = os.fdopen(os.dup(1), "wb")
    try:
        if LOG_PATH.stat().st_size > 1_000_000:
            LOG_PATH.unlink()
    except OSError:
        pass
    log_file = open(LOG_PATH, "a", encoding="utf-8", buffering=1)
    os.dup2(log_file.fileno(), 1)
    os.dup2(log_file.fileno(), 2)
    sys.stdout = sys.stderr = log_file


def log(message):
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} [{os.getpid()}] {message}", flush=True)


def read_exact(size):
    # Raw os.read rather than sys.stdin.buffer: a thread blocked on the buffered
    # reader makes the interpreter abort at shutdown.
    data = b""
    while len(data) < size:
        chunk = os.read(0, size - len(data))
        if not chunk:
            break
        data += chunk
    return data


def read_message():
    header = read_exact(4)
    if len(header) < 4:
        return None
    (length,) = struct.unpack("<I", header)
    return json.loads(read_exact(length).decode("utf-8"))


def send(message):
    data = json.dumps(message).encode("utf-8")
    with _send_lock:
        try:
            _out.write(struct.pack("<I", len(data)) + data)
            _out.flush()
        except OSError:
            pass  # Chrome already closed the connection


def load_config():
    try:
        return json.loads((HERE / "config.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}


def find_ffmpeg():
    for candidate in (config.get("ffmpeg"), shutil.which("ffmpeg")):
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def downloads_dir():
    if os.name == "nt":
        import winreg

        try:
            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
            ) as key:
                value, _ = winreg.QueryValueEx(key, "{374DE290-123F-4565-9164-39C4925E467B}")
                return Path(os.path.expandvars(value))
        except OSError:
            pass
    return Path.home() / "Downloads"


def output_dir(chosen=None):
    """Where files go: the folder chosen in the toolbar panel, else config.json's output_dir, else
    Downloads."""
    if not chosen:
        return Path(config.get("output_dir") or downloads_dir())
    path = Path(chosen)
    if not path.is_absolute():
        raise UserError("The folder chosen in the toolbar panel isn't a full path. Choose it again there.")
    try:
        path.mkdir(parents=True, exist_ok=True)
    except OSError:
        raise UserError(f"Can't save to {path}. Choose another folder in the toolbar panel, or go back to Downloads.")
    if not os.access(path, os.W_OK):
        raise UserError(f"Can't save to {path}: it's read-only. Choose another folder in the toolbar panel.")
    return path


def choose_folder(start=None):
    """Asks where to save files, in the system's own folder dialog. Answers with the folder, or with
    "cancelled" when the dialog is closed."""
    # The browser closes the connection when it quits or the extension reloads: nobody is left to
    # answer then, so the dialog goes too.
    threading.Thread(target=lambda: (read_exact(1), os._exit(0)), daemon=True).start()
    first = Path(start) if start and Path(start).is_dir() else output_dir()
    title = "Where should YouTube MP3 Cutter save files?"
    path = None
    if sys.platform == "darwin":
        # Asked of the app in front (the browser), so the dialog shows on top of it.
        script = (f"tell application (path to frontmost application as text) to POSIX path of "
                  f"(choose folder with prompt {json.dumps(title)} default location (POSIX file {json.dumps(str(first))}))")
        result = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
        path = result.stdout.strip() if result.returncode == 0 else None
    else:
        dialogs = [] if os.name == "nt" else [
            ["zenity", "--file-selection", "--directory", f"--title={title}", f"--filename={first}/"],
            ["kdialog", "--getexistingdirectory", str(first), "--title", title],
        ]
        tool = next((d for d in dialogs if shutil.which(d[0])), None)
        if tool:
            result = subprocess.run(tool, capture_output=True, text=True)
            path = result.stdout.strip() if result.returncode == 0 else None
        else:
            import tkinter
            from tkinter import filedialog

            # A hidden window that stays on top, so the dialog doesn't open behind the browser.
            root = tkinter.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            root.update()
            try:
                path = filedialog.askdirectory(parent=root, initialdir=str(first), title=title, mustexist=True)
            finally:
                root.destroy()
    if not path:
        return {"type": "cancelled"}
    return {"type": "folder", "path": str(Path(path))}


def safe_name(title):
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", title)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return name[:120].rstrip(" .") or "audio"


def stamp(seconds):
    """83.5 -> '1m23.5s'; filenames can't contain ':' on Windows."""
    whole, tenths = divmod(round(seconds * 10), 10)
    hours, rest = divmod(whole, 3600)
    minutes, secs = divmod(rest, 60)
    text = f"{hours}h{minutes:02d}m{secs:02d}" if hours else f"{minutes}m{secs:02d}"
    return text + (f".{tenths}" if tenths else "") + "s"


def unique_path(path):
    candidate, n = path, 2
    while candidate.exists() or candidate.with_name(candidate.name + ".part").exists():
        candidate = path.with_name(f"{path.stem} ({n}){path.suffix}")
        n += 1
    return candidate


GIF_DEFAULTS = {"gif_width": 480, "gif_fps": 15, "gif_max_seconds": 30}


def gif_setting(name):
    """GIF size settings, which config.json can override."""
    return config.get(name) or GIF_DEFAULTS[name]


def check_gif_length(length):
    limit = gif_setting("gif_max_seconds")
    if length > limit + 0.05:
        raise UserError(f"GIFs can be up to {limit:g} seconds long and this clip is {length:.1f}. "
                        "Shorten it, or download it as MP4.")


def song_tags(info, title):
    """The tags music players show. YouTube's music details (the song, artists and album it lists
    for a song) are used where it has them. Otherwise the artist is the channel ("Adele" for
    "AdeleVEVO" or "Adele - Topic"), and the song is the video's title, less the artist in front of it
    ("Adele - Hello" on Adele's channel) and a trailing "(Official Video)" or the like."""
    artist = ", ".join(info.get("artists") or []) or info.get("artist") or info.get("creator") \
        or info.get("uploader") or info.get("channel") or ""
    artist = re.sub(r"(?: - Topic|VEVO)$", "", artist).strip()
    song = info.get("track")
    if not song:
        song = title
        if artist and song.lower().startswith(f"{artist.lower()} - "):
            song = song[len(artist) + 3:]
        song = re.sub(r"\s*[(\[](?:official\s+)?(?:music\s+|lyric\s+|hd\s+)?"
                      r"(?:video|audio|visuali[sz]er|lyrics?)[)\]]\s*$", "", song, flags=re.I).strip() or title
    tags = {"title": song, "artist": artist}
    if info.get("album"):
        tags["album"] = info["album"]
    return tags


COVER_WIDTH = 720  # wide enough for any music player, small enough to add only ~50 KB


def make_cover(ffmpeg, info):
    """The video's thumbnail as a JPEG for the MP3's cover art, or None if there's none to get.
    YouTube serves its thumbnails as WebP or JPEG and in several sizes, some of which don't exist
    for every video, so the 16:9 ones are tried largest first. Cover art is a nicety: anything
    going wrong here only means an MP3 without it."""
    video_id = info.get("id") or ""
    candidates = [info.get("thumbnail")] + [
        f"https://i.ytimg.com/vi/{video_id}/{name}.jpg" for name in ("maxresdefault", "hq720", "mqdefault")]
    image = None
    for url in dict.fromkeys(c for c in candidates if c):
        try:
            with urllib.request.urlopen(url, timeout=10, context=TLS) as response:
                data = response.read(5 << 20)
            if len(data) > 2000:  # YouTube's "no thumbnail" placeholder is about 1 KB
                image = data
                break
        except (OSError, http.client.HTTPException) as e:
            log(f"no thumbnail at {url}: {e}")
    if not image:
        return None
    # ffmpeg reads an image by its file's extension, so it gets the right one.
    kind = ".webp" if image[8:12] == b"WEBP" else ".png" if image.startswith(b"\x89PNG") else ".jpg"
    fd, raw_name = tempfile.mkstemp(prefix="cover-", suffix=kind)
    raw = Path(raw_name)
    cover = raw.with_name(f"{raw.stem}-front.jpg")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(image)
        result = subprocess.run(
            [ffmpeg, "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-i", str(raw), "-frames:v", "1",
             "-vf", f"scale='min({COVER_WIDTH},iw)':-2", "-q:v", "3", "-pix_fmt", "yuvj420p", str(cover)],
            stdin=subprocess.DEVNULL, capture_output=True, timeout=30, creationflags=NO_WINDOW)
        if result.returncode != 0 or not cover.is_file():
            log(f"couldn't convert the thumbnail: {result.stderr.decode('utf-8', 'replace')[-500:]}")
            cover.unlink(missing_ok=True)
            return None
        return cover
    except (OSError, subprocess.SubprocessError) as e:
        log(f"couldn't make the cover: {e}")
        cover.unlink(missing_ok=True)
        return None
    finally:
        raw.unlink(missing_ok=True)


def kill_tree(proc):
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=NO_WINDOW,
        )
    if proc.poll() is None:
        proc.kill()


class StreamProxy:
    """Serves a YouTube stream on localhost so ffmpeg can seek in it as usual, while
    fetching from YouTube in bounded chunks: requests for more than ~10 MB get
    throttled to about playback speed (yt-dlp chunks its downloads for the same reason)."""

    CHUNK = 10 << 20

    def __init__(self, remote_url, headers, size):
        proxy = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                proxy.serve(self)

            def log_message(self, *args):
                pass

        self.remote_url, self.headers, self.size = remote_url, headers, size
        self.refused = False  # YouTube answered 403; ffmpeg only sees the stream end
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/stream"

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def serve(self, request):
        match = re.match(r"bytes=(\d+)-(\d*)", request.headers.get("Range", ""))
        first = int(match.group(1)) if match else 0
        last = min(int(match.group(2) or self.size - 1) if match else self.size - 1, self.size - 1)
        if first > last:
            request.send_response(416)
            request.send_header("Content-Range", f"bytes */{self.size}")
            request.end_headers()
            return

        request.send_response(206 if match else 200)
        request.send_header("Accept-Ranges", "bytes")
        request.send_header("Content-Length", str(last - first + 1))
        if match:
            request.send_header("Content-Range", f"bytes {first}-{last}/{self.size}")
        request.end_headers()
        try:
            for data in self.read_upstream(first, last):
                request.wfile.write(data)
        except ConnectionError:
            pass  # ffmpeg hung up, which it does whenever it seeks
        except Exception as e:
            self.refused = self.refused or getattr(e, "code", None) == 403
            log(f"proxy gave up at byte range {first}-{last}: {e}")

    def read_upstream(self, first, last):
        position, failures = first, 0
        while position <= last:
            chunk_end = min(position + self.CHUNK, last + 1) - 1
            upstream = urllib.request.Request(
                self.remote_url, headers={**self.headers, "Range": f"bytes={position}-{chunk_end}"})
            before = position
            try:
                with urllib.request.urlopen(upstream, timeout=30, context=TLS) as response:
                    while data := response.read(64 * 1024):
                        position += len(data)
                        yield data
                if position == before:
                    raise OSError("YouTube returned no data")
            except (OSError, http.client.HTTPException) as e:
                failures += 1
                # Asking again for an address that YouTube refuses rarely helps: once, then a new one.
                if failures > (1 if getattr(e, "code", None) == 403 else 3):
                    raise
                log(f"upstream error at byte {position}, retrying: {e}")
                time.sleep(1)


REFUSED_TRIES = 4  # with an outdated yt-dlp, YouTube refuses about one address in three


class Download:
    def __init__(self):
        self.cancelled = threading.Event()
        self.lock = threading.Lock()
        self.proc = None
        self.folder = None  # where to save, from the toolbar panel; None for the usual place

    def cancel(self):
        with self.lock:
            self.cancelled.set()
            if self.proc and self.proc.poll() is None:
                kill_tree(self.proc)

    def spawn(self, cmd):
        with self.lock:
            if self.cancelled.is_set():
                raise Cancelled
            self.proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=CHILD_ENV,
                creationflags=NO_WINDOW,
            )
            return self.proc

    def run(self, url, start, end, fmt, cover_art=True):
        if not YOUTUBE_URL.match(url):
            raise UserError("That isn't a YouTube link.")
        ffmpeg = find_ffmpeg()
        if not ffmpeg:
            raise UserError(f"ffmpeg wasn't found. Re-run {INSTALLER}.")
        if fmt == "gif" and end is not None:
            check_gif_length(end - start)  # before the lookup, so a too-long GIF fails right away

        for tries_left in range(REFUSED_TRIES - 1, -1, -1):
            try:
                return self.attempt(ffmpeg, url, start, end, fmt, cover_art)
            except Refused:
                if not tries_left:
                    raise
                log("YouTube refused the stream; looking it up again")
                if self.cancelled.wait(1):
                    raise Cancelled

    def attempt(self, ffmpeg, url, start, end, fmt, cover_art):
        send({"type": "status", "phase": "resolving"})
        info = self.resolve(url, fmt)
        streams = info.get("requested_formats") or [info]  # MP4 downloads use separate video and audio streams
        title = info.get("title") or info.get("id") or "audio"
        if info.get("is_live"):
            raise UserError("Live streams can't be cut while they're live.")

        duration = info.get("duration")
        if duration:
            if start >= duration:
                raise UserError("Start is past the end of the video.")
            if end is not None and end >= duration:
                end = None  # to the end: the streams can run a little past the rounded duration
        if end is not None and end - start < 0.099:  # 0.099: float slack for a 0.1 s clip
            raise UserError("End must be after start.")
        stop = end if end is not None else duration
        if fmt == "gif" and stop:
            check_gif_length(stop - start)

        # YouTube only accepts stream requests a few seconds after the player
        # response was issued; yt-dlp records when in "available_at".
        wait = max(s.get("available_at") or 0 for s in [info, *streams]) - time.time()
        if wait > 0:
            send({"type": "status", "phase": "waiting", "seconds": math.ceil(wait), "title": title})
            if self.cancelled.wait(wait + 1):
                raise Cancelled

        cover = make_cover(ffmpeg, info) if fmt == "mp3" and cover_art else None
        send({"type": "status", "phase": "gif" if fmt == "gif" else "downloading", "title": title})
        try:
            return self.encode(ffmpeg, info, streams, title, start, end, fmt, cover)
        finally:
            if cover:
                cover.unlink(missing_ok=True)

    def resolve(self, url, fmt):
        if fmt == "mp4":
            h = int(config.get("mp4_max_height") or 1080)
            # Prefer H.264 sources: they're quick to decode, and always SDR.
            selector = f"bv*[height<={h}][vcodec^=avc1]+ba/bv*[height<={h}]+ba/b[height<={h}]/b"
        elif fmt == "gif":
            # Video only, and no bigger than a GIF needs.
            selector = "bv*[height<=720][vcodec^=avc1]/bv*[height<=720]/b[height<=720]/b"
        else:
            selector = "bestaudio/best"
        cmd = [sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-playlist", "--no-warnings",
               "-f", selector, "-j"]
        if config.get("js_runtime"):
            cmd += ["--js-runtimes", config["js_runtime"]]
        cmd += ["--", url]

        proc = self.spawn(cmd)
        out, err = proc.communicate()
        if self.cancelled.is_set():
            raise Cancelled
        if proc.returncode != 0:
            err = err.decode("utf-8", "replace")
            log(f"yt-dlp failed ({proc.returncode}):\n{err}")
            errors = [line for line in err.splitlines() if line.startswith("ERROR:")]
            message = errors[-1] if errors else "yt-dlp couldn't read this video."
            message = re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?", "", message)
            raise UserError(message)
        return json.loads(out.decode("utf-8"))

    def encode(self, ffmpeg, info, streams, title, start, end, fmt, cover=None):
        out_dir = output_dir(self.folder)
        out_dir.mkdir(parents=True, exist_ok=True)
        duration = info.get("duration")
        whole = start == 0 and end is None
        # A clip is named after its times; the whole video just after its title.
        clip = "" if whole else f" [{stamp(start)}-{stamp(end) if end is not None else 'end'}]"
        target = unique_path(out_dir / f"{safe_name(title)}{clip}.{fmt}")
        part = target.with_name(target.name + ".part")
        length = end - start if end is not None else None

        cmd = [ffmpeg, "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-nostats"]
        proxies = []
        for stream in streams:
            if stream.get("protocol") in ("http", "https") and stream.get("filesize"):
                proxies.append(StreamProxy(stream["url"], stream.get("http_headers") or {}, stream["filesize"]))
                source = proxies[-1].url
            else:
                source = stream["url"]
                headers = "".join(f"{k}: {v}\r\n" for k, v in (stream.get("http_headers") or {}).items())
                if headers:
                    cmd += ["-headers", headers]
            # -ss before -i seeks the input; because we re-encode, ffmpeg then decodes
            # forward to the exact timestamp instead of snapping to a packet/keyframe boundary.
            cmd += ["-ss", f"{start:.3f}"]
            if length is not None:
                cmd += ["-t", f"{length:.3f}"]
            cmd += ["-i", source]
        if cover:
            cmd += ["-i", str(cover)]  # the last input, without the clip's -ss/-t

        if fmt == "mp4":
            audio_input = len(streams) - 1  # the audio stream comes last when they're separate
            cmd += ["-map", "0:v:0", "-map", f"{audio_input}:a:0?"]
            # The whole video has nothing to cut, so H.264 video is copied as it is: much
            # quicker than re-encoding, and no quality is lost.
            if whole and (streams[0].get("vcodec") or "").startswith("avc1"):
                cmd += ["-c:v", "copy"]
            else:
                cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"]
            cmd += ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4"]
        elif fmt == "gif":
            # A GIF has 256 colors per frame, so pick the best 256 for this clip (palettegen)
            # and dither with them (paletteuse). palettegen has to see every frame first, so
            # ffmpeg holds the scaled frames in memory; the length limit keeps that bounded.
            graph = (f"[0:v:0]fps={gif_setting('gif_fps')},scale={gif_setting('gif_width')}:-2:flags=lanczos,"
                     "split[a][b];[a]palettegen=stats_mode=diff[p];"
                     "[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle[gif]")
            cmd += ["-filter_complex", graph, "-map", "[gif]", "-loop", "0", "-f", "gif"]
        else:
            cmd += ["-map", "0:a:0"]
            if cover:
                # The cover goes in as an ID3 picture (APIC, "front cover"), as music players expect.
                cmd += ["-map", f"{len(streams)}:v:0", "-c:v", "copy", "-disposition:v:0", "attached_pic",
                        "-metadata:s:v:0", "title=Album cover", "-metadata:s:v:0", "comment=Cover (front)"]
            else:
                cmd += ["-vn"]
            cmd += ["-c:a", "libmp3lame", "-q:a", "0", "-id3v2_version", "3"]
            if (info.get("audio_channels") or 2) > 2:
                cmd += ["-ac", "2"]  # MP3 is stereo at most; some videos have 5.1 audio
            cmd += ["-f", "mp3"]
        if fmt != "gif":
            for key, value in song_tags(info, title).items():
                cmd += ["-metadata", f"{key}={value}"]
        cmd.append(str(part))

        try:
            proc = self.spawn(cmd)
            errors = []
            reader = threading.Thread(
                target=lambda: errors.extend(proc.stderr.read().decode("utf-8", "replace").splitlines()))
            reader.start()

            total = length or (duration - start if duration else None)
            encoded = 0.0
            last_sent = 0.0
            for raw in proc.stdout:
                key, _, value = raw.decode("utf-8", "replace").strip().partition("=")
                if key != "out_time_us" or not value.isdigit():
                    continue
                encoded = int(value) / 1e6
                now = time.monotonic()
                # A GIF's frames only come out once all of them have been read (see above), so
                # there's no meaningful percentage to show for it.
                if total and fmt != "gif" and now - last_sent >= 0.25:
                    last_sent = now
                    send({"type": "progress", "percent": min(encoded / total, 1.0)})
            code = proc.wait()
            reader.join()
        finally:
            for proxy in proxies:
                proxy.close()

        failed = self.cancelled.is_set() or code != 0 or (total and encoded < total - 1.5)
        if failed:
            part.unlink(missing_ok=True)
        if self.cancelled.is_set():
            raise Cancelled
        if failed and any(proxy.refused for proxy in proxies):
            raise Refused
        if code != 0:
            log(f"ffmpeg failed ({code}):\n" + "\n".join(errors))
            detail = next((line for line in reversed(errors) if line.strip()), "")
            if "403" in detail:
                raise Refused
            raise UserError(f"ffmpeg failed: {detail or f'exit code {code}'}")
        if failed:
            log(f"stream ended early: got {encoded:.1f}s of {total:.1f}s\n" + "\n".join(errors))
            raise UserError("The download from YouTube stopped early. Please try again.")

        os.replace(part, target)
        return target


def handle_download(message):
    download = Download()

    # Chrome closes stdin when the extension disconnects; treat that like a cancel.
    def watch_stdin():
        while True:
            try:
                incoming = read_message()
            except (OSError, ValueError):
                incoming = None
            if incoming is None or incoming.get("action") == "cancel":
                download.cancel()
                return

    threading.Thread(target=watch_stdin, daemon=True).start()

    try:
        start = max(0.0, float(message.get("start") or 0))
        end = message.get("end")
        end = None if end is None else float(end)
        fmt = message.get("format") if message.get("format") in ("mp4", "gif") else "mp3"
        cover_art = message.get("cover") is not False  # the popup's "Cover art in MP3s", on unless switched off
        download.folder = message.get("folder") or None  # the popup's "Save to"; Downloads without one
        log(f"download {fmt} {message.get('url')} {start}-{end}{'' if cover_art or fmt != 'mp3' else ' (no cover)'}")
        path = download.run(message.get("url", ""), start, end, fmt, cover_art)
        log(f"saved {path}")
        send({"type": "done", "file": str(path)})
    except Cancelled:
        log("cancelled")
        send({"type": "cancelled"})
    except UserError as e:
        log(f"error: {e}")
        send({"type": "error", "message": str(e)})


def ping():
    from yt_dlp.version import __version__ as ytdlp_version

    # "folders": this helper can ask for a folder and save there (the toolbar panel's "Save to").
    return {"type": "pong", "ytdlp": ytdlp_version, "ffmpeg": find_ffmpeg(), "folders": True}


def reveal(file):
    """Shows the file in Explorer or Finder, selected. Linux file managers just open its folder."""
    path = Path(file or "")
    if not path.is_file() and not path.parent.is_dir():
        raise UserError("That file no longer exists.")
    if os.name == "nt":
        if path.is_file():
            subprocess.Popen(f'explorer /select,"{path}"')
        else:
            os.startfile(path.parent)
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(path)] if path.is_file() else ["open", str(path.parent)])
    else:
        subprocess.Popen(["xdg-open", str(path.parent)])
    return {"type": "ok"}


def main():
    global config
    setup_stdio()
    config = load_config()
    message = read_message()
    if not message:
        return
    action = message.get("action")
    try:
        if action == "download":
            handle_download(message)
        elif action == "ping":
            send(ping())
        elif action == "reveal":
            send(reveal(message.get("file")))
        elif action == "choose_folder":
            send(choose_folder(message.get("start")))
        else:
            send({"type": "error", "message": f"Unknown action: {action}"})
    except Exception as e:
        log(traceback.format_exc())
        send({"type": "error", "message": str(e) if isinstance(e, UserError) else f"Unexpected error: {e}"})


if __name__ == "__main__":
    main()
