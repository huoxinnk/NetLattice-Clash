#!/system/bin/sh
# shellcheck shell=sh
#
# KernelSU / APatch / Magisk module installer for NetLattice Clash.
# All runtime components are bundled; installation does not use the network.
#
# The module also installs the small NetLatticeClashWebUI launcher APK. The
# launcher writes a private trigger file; the module's root daemon responds by
# opening the manager's module WebUI. A root-only open-webui.sh is generated
# here so the launcher itself never needs root or cross-app launch permission.
# KernelSU-family managers use an intent_token deep link; APatch's WebUIActivity
# is not exported and takes id/name extras, so it gets a dedicated root launch
# branch. Magisk has no built-in module WebUI and requires KsuWebUIStandalone,
# which is also offered as a fallback for APatch and KernelSU-family managers.

case "${0}" in
    */*) SCRIPT_DIR="${0%/*}" ;;
    *) SCRIPT_DIR="$(pwd)" ;;
esac
MODDIR="${MODPATH:-${SCRIPT_DIR}}"
DATA_DIR=/data/adb/netlattice-clash
APP_PKG=com.netlattice.clash.shortcut
APP_APK="${MODDIR}/NetLatticeClashWebUI.apk"
MODULE_ID=netlattice_clash
MODULE_NAME="NetLattice Clash"
APATCH_PKG=me.bmax.apatch
APATCH_COMPONENT="${APATCH_PKG}/.ui.WebUIActivity"
MAGISK_MARKER=magisk
MANAGER_PACKAGES="com.sukisu.ultra me.weishu.kernelsu com.sukisu.nova me.yuki.fina com.rifsxd.ksunext"
SELECTED_MANAGER=""
SELECTED_COMPONENT=""
SELECTED_TOKEN=""

if ! command -v ui_print >/dev/null 2>&1; then
    ui_print() { printf '%s\n' "$*"; }
fi
if ! command -v abort >/dev/null 2>&1; then
    abort() { ui_print "! $*"; exit 1; }
fi

# Reads the per-install intent token that KernelSU / SukiSU managers store in
# their own private SharedPreferences. Only the root installer reads it; it is
# never printed. The token is later written into the root-only launch script.
manager_token() {
    pkg="$1"
    for base in /data/user/0 /data/user_de/0; do
        xml="${base}/${pkg}/shared_prefs/settings.xml"
        [ -f "${xml}" ] || continue
        value="$(sed -n 's:.*<string name="intent_token">\([^<]*\)</string>.*:\1:p' "${xml}" 2>/dev/null | head -n 1)"
        [ -n "${value}" ] || continue
        case "${value}" in
            *[!0-9a-fA-F]*) continue ;;
        esac
        printf '%s' "${value}"
        return 0
    done
    return 1
}

# Resolves the manager's exported ksu://webui handler. The fallback table keeps
# older systems working where `cmd package resolve-activity -p` is unavailable.
manager_handler() {
    pkg="$1"
    if command -v cmd >/dev/null 2>&1; then
        out="$(cmd package resolve-activity --brief -a android.intent.action.VIEW \
            -d 'ksu://webui?id=netlattice_clash' -p "${pkg}" 2>/dev/null)"
        comp="$(printf '%s\n' "${out}" | tail -n 1)"
        case "${comp}" in
            "${pkg}"/*)
                printf '%s' "${comp}"
                return 0
                ;;
        esac
    fi
    case "${pkg}" in
        com.sukisu.ultra) printf '%s' 'com.sukisu.ultra/.ui.jeksggvxarxActivity' ;;
        me.weishu.kernelsu) printf '%s' 'me.weishu.kernelsu/.ui.MainActivity' ;;
        com.sukisu.nova) printf '%s' 'com.sukisu.nova/.ui.dyljqwxtaoeActivity' ;;
        me.yuki.fina) printf '%s' 'me.yuki.fina/me.weishu.kernelsu.ui.MainActivity' ;;
        *) return 1 ;;
    esac
    return 0
}

# APatch exports APATCH=true (and KERNELPATCH=true) to module installer scripts.
# APATCH_VER_CODE is checked as a fallback for wrappers that keep the version
# variable but drop the boolean.
is_apatch() {
    [ "${APATCH:-}" = "true" ] || [ -n "${APATCH_VER_CODE:-}" ]
}

# APatch and some KernelSU builds also export MAGISK_VER_CODE/MAGISK_VER for
# compatibility, so exclude APatch and KernelSU here. Magisk sets
# MAGISK_VER_CODE and MAGISK_VER for customize.sh.
is_magisk() {
    if is_apatch; then
        return 1
    fi
    if [ "${KSU:-}" = "true" ] || [ -n "${KSU_VER_CODE:-}" ] || [ -n "${KSU_VER:-}" ] || [ -n "${KSU_KERNEL_VER_CODE:-}" ]; then
        return 1
    fi
    [ -n "${MAGISK_VER_CODE:-}" ] || [ -n "${MAGISK_VER:-}" ]
}

# Prefer the manager that is currently foreground (the one that launched the
# installer), then fall back to a stable priority order. A candidate needs both
# its intent token and a resolvable deep-link handler.
# APatch is different: its WebUIActivity is not exported and needs id/name
# extras instead of a token, so it is selected directly when the installer runs
# under APatch. The root daemon is allowed to start a non-exported activity.
# Magisk likewise has no token/deep link; its branch launches the user-installed
# KsuWebUIStandalone host.
select_manager() {
    if is_apatch; then
        SELECTED_MANAGER="${APATCH_PKG}"
        SELECTED_COMPONENT="${APATCH_COMPONENT}"
        SELECTED_TOKEN=""
        return 0
    fi

    if is_magisk; then
        SELECTED_MANAGER="${MAGISK_MARKER}"
        SELECTED_COMPONENT=""
        SELECTED_TOKEN=""
        return 0
    fi

    top="$(dumpsys activity activities 2>/dev/null | sed -n 's/.*topResumedActivity=.* u0 \([^ ]*\)\/.*/\1/p' | head -n 1)"
    for pkg in ${top} ${MANAGER_PACKAGES}; do
        [ -n "${pkg}" ] || continue
        case " ${MANAGER_PACKAGES} " in
            *" ${pkg} "*) ;;
            *) continue ;;
        esac
        token="$(manager_token "${pkg}")" || continue
        component="$(manager_handler "${pkg}")" || continue
        case "${component}" in
            *[!A-Za-z0-9._/-]*|"") continue ;;
        esac
        SELECTED_MANAGER="${pkg}"
        SELECTED_COMPONENT="${component}"
        SELECTED_TOKEN="${token}"
        return 0
    done
    return 1
}

# Generates the root-only launcher run by the daemon. The authenticated deep
# link is tried first (works for original KernelSU/SukiSU with URL scheme
# support); APatch and Magisk get dedicated branches. Known WebUI hosts are
# compatibility fallbacks.
write_webui_open_script() {
    target="${DATA_DIR}/open-webui.sh"
    tmp="${target}.tmp"
    {
        printf '%s\n' '#!/system/bin/sh'
        printf '%s\n' '# Generated by customize.sh; root-only. KernelSU/SukiSU entries contain a per-install token.'
        printf '%s\n' 'am_bin=/system/bin/am'
        cat <<'EOF'
finish_webui_launch() {
    "$am_bin" force-stop com.netlattice.clash.shortcut >/dev/null 2>&1
    exit 0
}

# `am start` often exits 0 even when it prints an error. Treat error output as
# a failure so the next launcher candidate can be tried.
try_webui_start() {
    out="$("$am_bin" start --user 0 "$@" 2>&1)"
    rc=$?
    case "$out" in
        *Error*|*Exception*|*"does not exist"*|*"Unable to find"*|*"Permission Denial"*)
            return 1
            ;;
        *)
            return "$rc"
            ;;
    esac
}

launch_ksuwebui() {
    try_webui_start -n 'io.github.a13e300.ksuwebui/.WebUIActivity' -e id 'netlattice_clash'
}

EOF
        if [ "${SELECTED_MANAGER}" = "${APATCH_PKG}" ]; then
            cat <<EOF
# APatch's WebUIActivity is not exported, but this script runs in the root
# daemon and Android permits the root UID to start it. APatch reads the module
# id/name from these extras instead of using a KernelSU intent token.
if try_webui_start -n '${APATCH_COMPONENT}' -d 'apatch://webui/${MODULE_ID}' --es id '${MODULE_ID}' --es name '${MODULE_NAME}'; then
    finish_webui_launch
fi
EOF
        elif [ "${SELECTED_MANAGER}" = "${MAGISK_MARKER}" ]; then
            cat <<'EOF'
# Magisk has no built-in module WebUI. KsuWebUIStandalone is required.
if launch_ksuwebui; then
    finish_webui_launch
fi
EOF
        elif [ -n "${SELECTED_COMPONENT}" ] && [ -n "${SELECTED_TOKEN}" ]; then
            printf "component='%s'\n" "${SELECTED_COMPONENT}"
            printf "token='%s'\n" "${SELECTED_TOKEN}"
            cat <<'EOF'
# Authenticated KernelSU/SukiSU deep link.
if try_webui_start -n "$component" -a android.intent.action.VIEW -d "ksu://webui?id=netlattice_clash&token=$token" --activity-clear-task; then
    finish_webui_launch
fi
EOF
        fi
        cat <<'EOF'
# Fallback 1: WebUI activities of known KernelSU-family managers. This also
# covers older managers/installers where no token was available.
for target in \
    com.sukisu.ultra/.ui.webui.aoiswwnqeowActivity \
    me.weishu.kernelsu/.ui.webui.WebUIActivity \
    com.rifsxd.ksunext/.ui.webui.WebUIActivity; do
    if try_webui_start -n "$target" -d 'ksu://webui?id=netlattice_clash'; then
        finish_webui_launch
    fi
done
EOF
        if [ "${SELECTED_MANAGER}" != "${MAGISK_MARKER}" ]; then
            cat <<'EOF'
# Fallback 2: optional KsuWebUIStandalone for APatch. It is tried only when
# installed; KsuWebUIStandalone has an exported WebUIActivity.
if launch_ksuwebui; then
    finish_webui_launch
fi
EOF
        fi
        if [ "${SELECTED_MANAGER}" != "${APATCH_PKG}" ]; then
            cat <<EOF
# Fallback 3: APatch manager. This helps when the module was flashed with
# another manager and the user later switches to APatch without reflashing.
if try_webui_start -n '${APATCH_COMPONENT}' -d 'apatch://webui/${MODULE_ID}' --es id '${MODULE_ID}' --es name '${MODULE_NAME}'; then
    finish_webui_launch
fi
EOF
        fi
        cat <<'EOF'
exit 1
EOF
    } > "${tmp}" || return 1
    chmod 0700 "${tmp}" || return 1
    mv -f "${tmp}" "${target}"
}

install_launcher_app() {
    [ -f "${APP_APK}" ] || return 1
    pm_bin="$(command -v pm 2>/dev/null || true)"
    [ -n "${pm_bin}" ] || pm_bin=/system/bin/pm
    [ -x "${pm_bin}" ] || return 1
    size="$(wc -c < "${APP_APK}" 2>/dev/null | tr -d ' ')"
    [ -n "${size}" ] || return 1

    # KernelSU installers can stream the APK to pm, which avoids SELinux issues
    # with copying module files. Fall back to the path form on older managers.
    out="$("${pm_bin}" install -r --user 0 -S "${size}" < "${APP_APK}" 2>&1)" || true
    case "${out}" in
        *Success*) return 0 ;;
    esac
    out="$("${pm_bin}" install -r --user 0 "${APP_APK}" 2>&1)" || true
    case "${out}" in
        *Success*) return 0 ;;
    esac
    ui_print "! 自动安装 WebUI 启动器失败：$(printf '%s' "${out}" | tr '\n' ' ' | cut -c 1-160)"
    return 1
}

ui_print "*******************************"
ui_print " NetLattice Clash v0.1.4"
ui_print " Mihomo v1.19.36 · arm64-v8a"
ui_print "*******************************"

ABI="$(getprop ro.product.cpu.abi 2>/dev/null || true)"
case "${ABI:-}" in
    arm64-v8a)
        ;;
    "")
        ui_print "- 无法读取设备 ABI；安装包仅包含 arm64-v8a 二进制"
        ;;
    *)
        abort "仅支持 arm64-v8a 设备（当前 ABI: ${ABI}）"
        ;;
esac

for required in \
    "bin/netlattice-clash" \
    "bin/mihomo" \
    "libexec/network-policy-bridge.jar" \
    "webroot/index.html" \
    "webroot/app.js" \
    "webroot/styles.css" \
    "webroot/modules/keyboard.js" \
    "NetLatticeClashWebUI.apk" \
    "service.sh" \
    "hotinstall.sh" \
    "uninstall.sh"; do
    [ -f "${MODDIR}/${required}" ] || abort "安装包缺少文件: ${required}"
done

if [ ! -e /dev/tun ] && [ ! -e /dev/net/tun ]; then
    ui_print "! 警告: 未发现 /dev/tun，TUN 可能不可用；仍会继续安装"
fi

chmod 0755 "${MODDIR}/bin/netlattice-clash" "${MODDIR}/bin/mihomo" \
    "${MODDIR}/service.sh" "${MODDIR}/hotinstall.sh" "${MODDIR}/uninstall.sh" || abort "设置可执行权限失败"
chmod 0644 "${MODDIR}/libexec/network-policy-bridge.jar" "${MODDIR}/module.prop" \
    "${APP_APK}" || abort "设置文件权限失败"

umask 022
mkdir -p "${DATA_DIR}" "${DATA_DIR}/logs" "${DATA_DIR}/run" "${DATA_DIR}/state" \
    "${DATA_DIR}/runtime" "${DATA_DIR}/cache" "${DATA_DIR}/tmp/uploads" || abort "创建数据目录失败"
chmod 0700 "${DATA_DIR}" 2>/dev/null

if [ -f "${DATA_DIR}/settings.json" ]; then
    ui_print "- 检测到已有配置：订阅、应用选择与节点选择会被保留"
else
    ui_print "- 首次安装：重启后在 WebUI 导入 Clash YAML 并选择应用"
fi

# Install the launcher APK and prepare its root bridge before activating the
# module. The app itself has no permissions and only writes its private trigger
# file; the daemon does the privileged WebUI launch.
ui_print "- 安装 WebUI 启动器应用（点桌面图标直接进入 WebUI）"
if install_launcher_app; then
    ui_print "- 已安装 NetLattice Clash 启动器"
else
    ui_print "! WebUI 启动器未自动安装；模块其余功能不受影响"
fi

if select_manager; then
    if write_webui_open_script; then
        if [ "${SELECTED_MANAGER}" = "${APATCH_PKG}" ]; then
            ui_print "- WebUI root 启动入口已生成（APatch）"
            ui_print "- 若 APatch 中安装失败或 WebUI 打不开，建议安装 KsuWebUIStandalone，再从宿主应用打开本模块"
        elif [ "${SELECTED_MANAGER}" = "${MAGISK_MARKER}" ]; then
            ui_print "- WebUI root 启动入口已生成（Magisk）"
            ui_print "- Magisk 需要 KsuWebUIStandalone 作为 WebUI 宿主；安装并授予 root 后可从其打开本模块"
        else
            ui_print "- WebUI root 启动入口已生成（${SELECTED_MANAGER}）"
        fi
    else
        ui_print "! WebUI root 启动入口生成失败；点击启动器图标将无法打开 WebUI"
    fi
else
    if write_webui_open_script; then
        ui_print "- 未检测到 KernelSU / APatch token，已生成通用 WebUI 启动入口"
        ui_print "- 若使用 Magisk 或 APatch 打不开 WebUI，请安装 KsuWebUIStandalone 后从宿主应用打开"
    else
        ui_print "! 无法生成 WebUI 启动入口"
    fi
fi

if [ -d /sdcard/Download ]; then
    DL_DIR=/sdcard/Download/NetLattice-Clash
    if mkdir -p "${DL_DIR}" 2>/dev/null && cp -f "${APP_APK}" "${DL_DIR}/NetLatticeClashWebUI.apk" 2>/dev/null; then
        ui_print "- 启动器 APK 副本：${DL_DIR}/NetLatticeClashWebUI.apk"
    fi
fi

# Ask KernelSU to replace the active module and run the hook below. Older
# managers ignore these variables and apply the update after the next reboot.
export MODULE_HOT_INSTALL_REQUEST=true
export MODULE_HOT_RUN_SCRIPT=hotinstall.sh
if [ "${KSU_HAS_HOT_INSTALL:-}" = "true" ]; then
    ui_print "- 安装完成后将热切换到新版本，并自动重启后台控制器"
    ui_print "- 若热切换未生效，请重启设备后再打开 WebUI"
elif is_apatch; then
    ui_print "- APatch 请在安装完成后重启设备，以加载模块与后台服务"
elif is_magisk; then
    ui_print "- Magisk 请在安装完成后重启设备；WebUI 需要 KsuWebUIStandalone 作为宿主"
else
    ui_print "- 请重启设备以加载模块与后台服务"
fi
if [ "${SELECTED_MANAGER}" = "${MAGISK_MARKER}" ]; then
    ui_print "- 打开模块 WebUI：点桌面 NetLattice Clash 图标，或在 KsuWebUIStandalone 中打开"
else
    ui_print "- 打开模块 WebUI：点桌面 NetLattice Clash 图标，或从管理器打开"
fi
ui_print "- 打开任一已选应用会自动连接；应用退到后台保持；"
ui_print "  全部退出约 20 秒后断开，期间重开任一选中应用可继续"
ui_print "- 订阅链接与配置保存在 root 专属目录 ${DATA_DIR}"
ui_print "- 启动器图标仅写入本应用私有请求，由模块 root 服务打开 WebUI"

exit 0
