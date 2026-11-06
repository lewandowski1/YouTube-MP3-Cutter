#!/bin/sh
# Chrome starts the helper through this file on a Mac or Linux (install.sh registers it).
here=$(dirname "$0")
exec "$here/.venv/bin/python" -u "$here/host.py" "$@"
