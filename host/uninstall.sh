#!/bin/bash
# Unregisters the helper from Chrome and Firefox. Its Python, ffmpeg and Deno are all inside this
# folder (in .venv and tools): delete the folder you unzipped to remove everything.
#
#   bash host/uninstall.sh

host_name=com.youtubecutter.host
if [ "$(uname -s)" = Darwin ]; then
    rm -f "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/$host_name.json"
    rm -f "$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/$host_name.json"
else
    rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/google-chrome/NativeMessagingHosts/$host_name.json"
    rm -f "$HOME/.mozilla/native-messaging-hosts/$host_name.json"
fi
echo 'Helper unregistered from Chrome and Firefox.'
