#!/bin/bash
# Sets up the helper app that the YouTube MP3 Cutter extension uses to download and cut audio,
# on a Mac (or Linux). Safe to re-run: it also updates yt-dlp, which needs updating whenever
# YouTube changes something.
#
#   bash host/install.sh
#
# On a Mac, anything missing (Python 3.10+, ffmpeg, Deno) is installed with Homebrew.
# (Written for the bash 3.2 that comes with macOS.)

set -e

here=$(cd "$(dirname "$0")" && pwd)
host_name=com.youtubecutter.host
extension_id=fkhbpcchgimkomopejfdihjokdmkafpn  # fixed by the "key" in extension/manifest.json
system=$(uname -s)

fail() {
    printf '\n%s\n' "$*" >&2
    exit 1
}

# Homebrew, even when it isn't on this shell's PATH yet (right after installing it).
brew=$(command -v brew 2>/dev/null || true)
for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -z "$brew" ] && [ -x "$candidate" ]; then brew=$candidate; fi
done
brew_bin=
if [ -n "$brew" ]; then brew_bin="$("$brew" --prefix)/bin"; fi

# Installs a Homebrew package, or explains how to get it where there's no Homebrew.
need() {
    package=$1
    linux_hint=$2
    if [ -n "$brew" ]; then
        "$brew" install "$package" || fail "Installing $package with Homebrew failed."
    elif [ "$system" = Darwin ]; then
        fail "This needs $package, which is installed with Homebrew. Install Homebrew from https://brew.sh, then run this script again."
    else
        fail "Please install $linux_hint, then run this script again."
    fi
}

# The first of these commands that exists, on PATH or in Homebrew's folder.
find_command() {
    for name in "$@"; do
        found=$(command -v "$name" 2>/dev/null || true)
        if [ -z "$found" ] && [ -n "$brew_bin" ] && [ -x "$brew_bin/$name" ]; then found="$brew_bin/$name"; fi
        if [ -n "$found" ]; then
            printf '%s\n' "$found"
            return 0
        fi
    done
    return 1
}

# A Python 3.10 or newer. The python3 that comes with macOS (/usr/bin/python3) is older,
# and running it without Apple's developer tools pops up an install dialog, so it's skipped.
find_python() {
    for name in python3.14 python3.13 python3.12 python3.11 python3.10 python3; do
        for path in "$(command -v "$name" 2>/dev/null || true)" "${brew_bin:+$brew_bin/$name}"; do
            if [ -z "$path" ] || [ ! -x "$path" ]; then continue; fi
            if [ "$system" = Darwin ] && [ "$path" = /usr/bin/python3 ]; then continue; fi
            if "$path" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
                printf '%s\n' "$path"
                return 0
            fi
        done
    done
    return 1
}

echo '[1/4] Python environment + yt-dlp'
venv="$here/.venv"
python="$venv/bin/python"
# A missing or broken environment (say, one whose Python was upgraded away) is made afresh.
if ! "$python" -c '' 2>/dev/null; then
    base=$(find_python) || {
        need python 'Python 3.10 or newer (for example: sudo apt install python3 python3-venv)'
        base=$(find_python) || fail "Python 3.10 or newer couldn't be found after installing it."
    }
    rm -rf "$venv"
    "$base" -m venv "$venv" || fail "Creating the Python environment failed. (On Debian or Ubuntu: sudo apt install python3-venv)"
fi
"$python" -m pip install --disable-pip-version-check --quiet --upgrade 'yt-dlp[default]' ||
    fail 'Installing yt-dlp failed.'

echo '[2/4] ffmpeg'
ffmpeg=$(find_command ffmpeg) || {
    need ffmpeg 'ffmpeg (for example: sudo apt install ffmpeg)'
    ffmpeg=$(find_command ffmpeg) || fail "ffmpeg couldn't be found after installing it."
}

echo '[3/4] JavaScript runtime (yt-dlp needs one for YouTube)'
if deno=$(find_command deno || { [ -x "$HOME/.deno/bin/deno" ] && echo "$HOME/.deno/bin/deno"; }); then
    js_runtime="deno:$deno"
elif node=$(find_command node); then
    js_runtime="node:$node"
else
    need deno 'Deno (https://deno.com) or Node.js'
    deno=$(find_command deno) || fail "Deno couldn't be found after installing it."
    js_runtime="deno:$deno"
fi

# Absolute paths, because Chrome starts the helper with a bare-bones PATH (on a Mac, Chrome
# opened from the Dock doesn't see Homebrew's folder).
"$python" - "$here/config.json" "$ffmpeg" "$js_runtime" <<'EOF' || fail "host/config.json isn't valid JSON. Fix it (or delete it), then run this script again."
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
    xattr -dr com.apple.quarantine "$here" 2>/dev/null || true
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
echo "Done. ffmpeg: $ffmpeg"
echo "      JS runtime: $js_runtime"
echo 'Now load the extension folder in chrome://extensions (Developer mode > Load unpacked).'
