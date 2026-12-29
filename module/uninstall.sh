#!/system/bin/sh
# shellcheck shell=sh
#
# Stops the controller and Mihomo. User data under /data/adb/netlattice-clash is
# intentionally preserved so reinstalling restores subscriptions and app
# selections. Delete that directory manually if a full wipe is desired.

case "${0}" in
    */*) MODDIR="${0%/*}" ;;
    *) MODDIR="${MODDIR:-$(pwd)}" ;;
esac
DATA_DIR=/data/adb/netlattice-clash
BIN="${MODDIR}/bin/netlattice-clash"

if [ -x "${BIN}" ]; then
    mkdir -p "${DATA_DIR}/logs" 2>/dev/null
    "${BIN}" shutdown >> "${DATA_DIR}/logs/service.log" 2>&1
fi

exit 0
