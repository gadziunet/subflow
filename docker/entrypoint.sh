#!/bin/sh
# Started as root (Unraid template: --user 0:0): make the data folder writable for PUID:PGID,
# then drop privileges before the app starts. Started as a normal user (docker compose: user:),
# nothing changes. Only /data is touched; media folders never are.
set -eu
DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  PUID="${PUID:-1000}"
  PGID="${PGID:-1000}"
  case "$PUID:$PGID" in
    *[!0-9:]*|:*|*:) echo "PUID and PGID must be numbers" >&2; exit 1 ;;
  esac
  if [ "$PUID" = "0" ]; then
    echo "Refusing to run SubFlow as root: set PUID to a normal user (e.g. 99)" >&2
    exit 1
  fi
  mkdir -p "$DATA_DIR"
  if [ "$(stat -c %u:%g "$DATA_DIR")" != "$PUID:$PGID" ]; then
    echo "Setting owner of $DATA_DIR to $PUID:$PGID"
    chown -R "$PUID:$PGID" "$DATA_DIR"
  fi
  exec su-exec "$PUID:$PGID" "$@"
fi

if [ ! -w "$DATA_DIR" ]; then
  echo "No write access to $DATA_DIR for user $(id -u):$(id -g). Give the folder this owner (chown) or start the container as root with PUID/PGID." >&2
fi
exec "$@"
