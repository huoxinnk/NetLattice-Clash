#!/system/bin/sh
# shellcheck shell=sh
#
# Starts the NetLattice Clash background controller at late boot.
# The controller itself decides when to start Mihomo; Mihomo is never started
# at boot unless a selected app is already in the foreground.

case "${0}" in
    */*) MODDIR="${0%/*}" ;;
    *) MODDIR="${MODDIR:-$(pwd)}" ;;
esac
DATA_DIR=/data/adb/netlattice-clash
BIN="${MODDIR}/bin/netlattice-clash"
LOG="${DATA_DIR}/logs/service.log"

export PATH="/data/adb/ksu/bin:/data/adb/magisk:/system/bin:/system/xbin:/vendor/bin:${PATH}"

# Keep Go/Mihomo timestamps aligned with the device timezone. The controller
# also resolves persist.sys.timezone itself (CLI processes do not go through
# this script); exporting TZ here keeps child processes consistent.
TZ_NAME="$(getprop persist.sys.timezone 2>/dev/null)"
if [ -n "${TZ_NAME}" ]; then
    export TZ="${TZ_NAME}"
fi

[ -x "${BIN}" ] || exit 0

umask 022
mkdir -p "${DATA_DIR}/logs" "${DATA_DIR}/run" "${DATA_DIR}/state" \
    "${DATA_DIR}/runtime" "${DATA_DIR}/cache" "${DATA_DIR}/tmp/uploads" 2>/dev/null
chmod 0700 "${DATA_DIR}" 2>/dev/null

# service.sh runs from the boot service stage, hot-install hooks, AND soft
# reboot flows such as `ksud services`. The latter may leave our background
# daemon alive, so a plain start would hit the old daemon lock and keep the
# old version running. Use the new binary's cross-version shutdown (PID-based,
# waits for exit) before clearing logs and starting the new daemon. This is a
# harmless no-op when no daemon is running.
"${BIN}" shutdown >> "${LOG}" 2>&1 || true

# Clear logs once for each module activation, after the old daemon has stopped.
rm -f "${LOG}" "${LOG}.1" "${DATA_DIR}/logs/mihomo.log" "${DATA_DIR}/logs/mihomo.log.1"

if command -v nohup >/dev/null 2>&1; then
    nohup "${BIN}" daemon >> "${LOG}" 2>&1 < /dev/null &
else
    "${BIN}" daemon >> "${LOG}" 2>&1 < /dev/null &
fi

exit 0
