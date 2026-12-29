#!/system/bin/sh
# shellcheck shell=sh
#
# KernelSU hot-install hook (MODULE_HOT_RUN_SCRIPT). The manager replaces the
# module directory first, then runs this script from the new module directory.
# The old daemon is still running from the old files: stop it, then start the
# new daemon through service.sh. Managers without hot install do not run this
# hook, and the update takes effect on the next boot as before.

case "${0}" in
    */*) MODDIR="${0%/*}" ;;
    *) MODDIR="$(pwd)" ;;
esac
export PATH="/data/adb/ksu/bin:/data/adb/magisk:/system/bin:/system/xbin:/vendor/bin:${PATH}"

# service.sh stops any old daemon (cross-version shutdown), clears logs for this
# activation, and starts the new daemon in the background with nohup. KernelSU
# waits for this hook, not for the daemon.
[ -f "${MODDIR}/service.sh" ] || exit 0
sh "${MODDIR}/service.sh" || true

echo "NetLattice Clash: 后台控制器已切换到新版本"
