#!/usr/bin/env sh
export PYTHONDONTWRITEBYTECODE=1
if command -v python3 >/dev/null 2>&1; then
  exec python3 "$@"
elif command -v python >/dev/null 2>&1; then
  exec python "$@"
else
  echo "Python 3 is required." >&2
  exit 127
fi
