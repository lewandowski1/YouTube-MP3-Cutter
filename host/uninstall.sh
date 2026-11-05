#!/bin/bash
# Unregisters the helper from Chrome. ffmpeg and the .venv folder are left in place;
# delete the project folder (and `brew uninstall ffmpeg`) to remove everything.
#
#   bash host/uninstall.sh

host_name=com.youtubecutter.host
if [ "$(uname -s)" = Darwin ]; then
    rm -f "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/$host_name.json"
else
    rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/google-chrome/NativeMessagingHosts/$host_name.json"
fi
echo 'Helper unregistered from Chrome.'
