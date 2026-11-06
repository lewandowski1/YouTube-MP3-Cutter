#!/bin/bash
# Sets up the helper app that the YouTube MP3 Cutter extension uses to download and cut clips, on a
# Mac (or Linux). On a Mac, double-click "Install helper (Mac).command" in the folder above to run
# it; or, in Terminal:
#
#   bash host/install.sh [--no-open]
#
# Everything the helper needs goes into this folder: uv (which fetches the rest), its own Python,
# yt-dlp, ffmpeg and Deno. Nothing has to be installed first (no Homebrew), and it needs no password.
# Safe to re-run: it also updates yt-dlp, which needs updating whenever YouTube changes something.
# On a Mac it ends by showing the extension folder and opening Chrome's extensions page, unless
# --no-open is given. (Written for the bash 3.2 that comes with macOS.)

set -e -o pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
tools="$here/tools"
host_name=com.youtubecutter.host
extension_id=fkhbpcchgimkomopejfdihjokdmkafpn  # fixed by the "key" in extension/manifest.json
system=$(uname -s)

fail() {
    printf '\nInstalling the helper failed: %s\n' "$*" >&2
    exit 1
}

echo '[1/4] uv (it fetches Python and the rest)'
uv="$tools/uv/uv"
if [ ! -x "$uv" ]; then
    case "$system-$(uname -m)" in
        Darwin-arm64) target=aarch64-apple-darwin ;;
        Darwin-x86_64) target=x86_64-apple-darwin ;;
        Linux-x86_64) target=x86_64-unknown-linux-gnu ;;
        Linux-aarch64 | Linux-arm64) target=aarch64-unknown-linux-gnu ;;
        *) fail "there's no helper for this kind of computer ($system $(uname -m))." ;;
    esac
    mkdir -p "$tools/uv"
    curl -fsSL "https://github.com/astral-sh/uv/releases/latest/download/uv-$target.tar.gz" |
        tar -xzf - -C "$tools/uv" --strip-components 1 ||
        fail 'downloading uv failed. Check the internet connection, then run this again.'
    [ -x "$uv" ] || fail "uv wasn't in the download."
fi

# Python goes in this folder too, and uv keeps no download cache, so nothing is left elsewhere.
export UV_PYTHON_INSTALL_DIR="$tools/python"
export UV_PYTHON_PREFERENCE=only-managed
export UV_NO_CACHE=1

echo '[2/4] Python'
venv="$here/.venv"
python="$venv/bin/python"
# A missing or broken environment (say, one whose Python was removed) is made afresh.
if ! "$python" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    rm -rf "$venv"
    "$uv" python install 3.13 --quiet || fail 'downloading Python failed.'
    base=$("$uv" python find --system 3.13 | tail -n 1) || fail "Python couldn't be found after installing it."
    # Python's own venv, as on Windows (see install.ps1).
    "$base" -m venv --without-pip "$venv" || fail 'setting up Python failed.'
fi

# Deno is the JavaScript runtime that yt-dlp needs for YouTube.
echo '[3/4] yt-dlp, ffmpeg and Deno (about 100 MB the first time)'
"$uv" pip install --python "$python" --upgrade 'yt-dlp[default]' imageio-ffmpeg deno ||
    fail 'installing yt-dlp, ffmpeg and Deno failed.'
ffmpeg=$("$python" -c 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())' | tail -n 1) ||
    fail "ffmpeg couldn't be found after installing it."
deno="$venv/bin/deno"
[ -x "$deno" ] || fail "Deno couldn't be found after installing it."

# Absolute paths, because Chrome starts the helper with a bare-bones PATH.
"$python" - "$here/config.json" "$ffmpeg" "deno:$deno" <<'EOF' || fail "host/config.json isn't valid JSON. Fix it (or delete it), then run this again."
import json, sys
path, ffmpeg, js_runtime = sys.argv[1:]
try:
    with open(path, encoding="utf-8-sig") as f:
        config = json.load(f)
except FileNotFoundError:
    config = {}
except ValueError as e:
    sys.exit(f"{path}: {e}")  # keep the user's settings rather than start over
config.update(ffmpeg=ffmpeg, js_runtime=js_runtime)
with open(path, "w", encoding="utf-8") as f:
    json.dump(config, f, indent=2)
EOF

echo '[4/4] Registering the helper with Chrome'
if [ "$system" = Darwin ]; then
    manifest_dir="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    # A downloaded zip marks its files as "from the internet"; that mark can stop Chrome from
    # starting the helper.
    xattr -dr com.apple.quarantine "$root" 2>/dev/null || true
else
    manifest_dir="${XDG_CONFIG_HOME:-$HOME/.config}/google-chrome/NativeMessagingHosts"
fi
chmod +x "$here/run_host.sh"  # unzipping can drop the executable flag
mkdir -p "$manifest_dir"
"$python" - "$manifest_dir/$host_name.json" "$host_name" "$here/run_host.sh" "$extension_id" <<'EOF'
import json, sys
path, name, launcher, extension_id = sys.argv[1:]
manifest = {
    "name": name,
    "description": "YouTube MP3 Cutter helper",
    "path": launcher,
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{extension_id}/"],
}
with open(path, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
EOF

echo
echo 'Done: the helper is installed.'
if [ "$1" = --no-open ] || [ "$system" != Darwin ]; then
    [ "$system" = Darwin ] || echo 'Now load the "extension" folder in Chrome: chrome://extensions > Developer mode > Load unpacked.'
    exit 0
fi

# Chrome's part comes next: loading the extension folder. Show that folder in Finder and open
# Chrome's extensions page.
open -R "$root/extension" 2>/dev/null || true
open -a 'Google Chrome' 'chrome://extensions' 2>/dev/null || true
echo
echo "Now add the extension to Chrome, on its extensions page (it just opened):"
echo '  1. Turn on Developer mode, in the top-right corner.'
echo '  2. Click Load unpacked and choose the "extension" folder, shown in the Finder window that'
echo '     just opened. (You can also drag that folder into the picker.)'
