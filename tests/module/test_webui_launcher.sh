#!/system/bin/sh
# shellcheck shell=sh
#
# Offline tests for the WebUI launcher generation in module/customize.sh.
# No module is installed and no real manager/am command is touched: the
# generated open-webui.sh is run with a fake `am`.
#
# Run with a POSIX shell:
#   sh tests/module/test_webui_launcher.sh

set -u

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)" || exit 1
ROOT="$(CDPATH= cd -- "${SCRIPT_DIR}/../.." && pwd)" || exit 1
CUSTOMIZE="${ROOT}/module/customize.sh"
WORK="${TMPDIR:-/tmp}/netlattice-webui-test.$$"

cleanup() {
    rm -rf "${WORK}"
}
trap cleanup EXIT HUP INT TERM

mkdir -p "${WORK}" || exit 1

# Source only helper definitions; the installer body starts at
# install_launcher_app() and must not run here.
sed '/^install_launcher_app() {/,$d' "${CUSTOMIZE}" > "${WORK}/functions.sh" || exit 1
. "${WORK}/functions.sh"

passed=0
failed=0

ok() {
    passed=$((passed + 1))
    printf 'ok %s - %s\n' "$((passed + failed))" "$1"
}

not_ok() {
    failed=$((failed + 1))
    printf 'not ok %s - %s\n' "$((passed + failed))" "$1"
}

check_contains() {
    # check_contains <file> <literal> <label>
    if grep -Fq -- "$2" "$1" 2>/dev/null; then
        ok "$3"
    else
        not_ok "$3"
    fi
}

check_not_contains() {
    # check_not_contains <file> <literal> <label>
    if grep -Fq -- "$2" "$1" 2>/dev/null; then
        not_ok "$3"
    else
        ok "$3"
    fi
}

count_lines_matching() {
    # count_lines_matching <file> <literal>
    grep -Fc -- "$2" "$1" 2>/dev/null || true
}

first_line_contains() {
    # first_line_contains <file> <literal> <label>
    first="$(sed -n '1p' "$1" 2>/dev/null)"
    case "${first}" in
        *"$2"*) ok "$3" ;;
        *) not_ok "$3" ;;
    esac
}

line_contains() {
    # line_contains <file> <line-number> <literal> <label>
    line="$(sed -n "${2}p" "$1" 2>/dev/null)"
    case "${line}" in
        *"$3"*) ok "$4" ;;
        *) not_ok "$4" ;;
    esac
}

fake_am="${WORK}/fake-am"
if [ -x /system/bin/sh ]; then
    fake_shebang='#!/system/bin/sh'
else
    fake_shebang='#!/bin/sh'
fi
printf '%s\n' "${fake_shebang}" > "${fake_am}" || exit 1
cat >> "${fake_am}" <<'EOF'
log="${FAKE_AM_LOG:?}"
printf '%s\n' "$*" >> "${log}"
mode="${FAKE_AM_MODE:-ok}"
case "${mode}" in
    fail-all)
        printf '%s\n' 'Error: Activity not started'
        exit 1
        ;;
    first-fail)
        count_file="${FAKE_AM_COUNT:?}"
        n=0
        [ -f "${count_file}" ] && n="$(cat "${count_file}")"
        n=$((n + 1))
        printf '%s\n' "${n}" > "${count_file}"
        if [ "${n}" -eq 1 ]; then
            printf '%s\n' 'Error: Activity not started'
            exit 1
        fi
        ;;
    fail-apatch-standalone)
        case "$*" in
            *me.bmax.apatch*)
                printf '%s\n' 'SecurityException: Permission Denial: not exported'
                exit 1
                ;;
            *io.github.a13e300.ksuwebui*) ;;
            *)
                printf '%s\n' 'Error: Activity not started'
                exit 1
                ;;
        esac
        ;;
esac
exit 0
EOF
chmod 0755 "${fake_am}" || exit 1

prepare_runner() {
    # prepare_runner <generated-script> <dest>
    sed "s#^am_bin=.*#am_bin='${fake_am}'#" "$1" > "$2" || return 1
    chmod 0755 "$2"
}

run_runner() {
    # run_runner <script> <tag> <fake-am-mode>
    run_log="${WORK}/am-${2}.log"
    run_count="${WORK}/am-${2}.count"
    : > "${run_log}"
    rm -f "${run_count}"
    FAKE_AM_LOG="${run_log}" \
        FAKE_AM_COUNT="${run_count}" \
        FAKE_AM_MODE="$3" \
        sh "$1"
    run_rc=$?
}

write_case() {
    # write_case <tag>
    data_dir="${WORK}/data-$1"
    mkdir -p "${data_dir}" || return 1
    DATA_DIR="${data_dir}"
    write_webui_open_script
}

# --- APatch manager selection ------------------------------------------------

APATCH=true
APATCH_VER_CODE=11307
MAGISK_VER_CODE=30700
MAGISK_VER=30.7
SELECTED_MANAGER=""
SELECTED_COMPONENT=""
SELECTED_TOKEN="stale-token"
if select_manager; then
    [ "${SELECTED_MANAGER}" = "me.bmax.apatch" ] && ok "APatch is selected" || not_ok "APatch is selected"
    [ "${SELECTED_COMPONENT}" = "me.bmax.apatch/.ui.WebUIActivity" ] && ok "APatch WebUIActivity component is used" || not_ok "APatch WebUIActivity component is used"
    [ -z "${SELECTED_TOKEN}" ] && ok "APatch path does not retain a KernelSU token" || not_ok "APatch path does not retain a KernelSU token"
else
    not_ok "select_manager recognizes APatch"
    not_ok "APatch WebUIActivity component is used"
    not_ok "APatch path does not retain a KernelSU token"
fi

# --- APatch generated script -------------------------------------------------

unset APATCH APATCH_VER_CODE MAGISK_VER_CODE MAGISK_VER
SELECTED_MANAGER="me.bmax.apatch"
SELECTED_COMPONENT="me.bmax.apatch/.ui.WebUIActivity"
SELECTED_TOKEN=""
if write_case apatch; then
    apatch_script="${data_dir}/open-webui.sh"
else
    apatch_script=""
    not_ok "generate APatch open-webui.sh"
fi

[ -n "${apatch_script}" ] && [ -f "${apatch_script}" ] && ok "APatch open-webui.sh exists" || not_ok "APatch open-webui.sh exists"
[ "$(stat -c %a "${apatch_script}" 2>/dev/null)" = "700" ] && ok "APatch open-webui.sh is mode 0700" || not_ok "APatch open-webui.sh is mode 0700"
[ "$(count_lines_matching "${apatch_script}" "me.bmax.apatch/.ui.WebUIActivity")" = "1" ] && ok "APatch primary entry appears once" || not_ok "APatch primary entry appears once"
check_contains "${apatch_script}" -- "--es id 'netlattice_clash'" "APatch launch passes module id extra"
check_contains "${apatch_script}" -- "--es name 'NetLattice Clash'" "APatch launch passes module name extra"
check_contains "${apatch_script}" -- "-d 'apatch://webui/netlattice_clash'" "APatch launch sets apatch:// data"
check_not_contains "${apatch_script}" "token=" "APatch generated script contains no KernelSU token"
check_contains "${apatch_script}" "io.github.a13e300.ksuwebui/.WebUIActivity" "APatch generated script has KsuWebUI fallback"
sh -n "${apatch_script}" 2>/dev/null && ok "APatch open-webui.sh syntax is valid" || not_ok "APatch open-webui.sh syntax is valid"

if prepare_runner "${apatch_script}" "${WORK}/run-apatch.sh"; then
    run_runner "${WORK}/run-apatch.sh" apatch-ok ok
    [ "${run_rc}" -eq 0 ] && ok "APatch runner exits successfully" || not_ok "APatch runner exits successfully"
    [ "$(wc -l < "${run_log}" | tr -d ' ')" = "2" ] && ok "APatch success attempts only the primary entry" || not_ok "APatch success attempts only the primary entry"
    first_line_contains "${run_log}" "me.bmax.apatch/.ui.WebUIActivity" "APatch primary launch is attempted first"
    first_line_contains "${run_log}" "--es id netlattice_clash" "APatch launch passes id to am"
    first_line_contains "${run_log}" "--es name NetLattice Clash" "APatch launch passes name to am"
    check_contains "${run_log}" "force-stop com.netlattice.clash.shortcut" "APatch success force-stops the launcher"

    run_runner "${WORK}/run-apatch.sh" apatch-standalone fail-apatch-standalone
    [ "${run_rc}" -eq 0 ] && ok "APatch fallback runner exits successfully" || not_ok "APatch fallback runner exits successfully"
    [ "$(count_lines_matching "${run_log}" "me.bmax.apatch/.ui.WebUIActivity")" = "1" ] && ok "APatch primary is not duplicated in fallback list" || not_ok "APatch primary is not duplicated in fallback list"
    check_contains "${run_log}" "io.github.a13e300.ksuwebui/.WebUIActivity" "KsuWebUI fallback is reached when APatch launch fails"
    [ "$(tail -n 1 "${run_log}")" = "force-stop com.netlattice.clash.shortcut" ] && ok "KsuWebUI fallback success force-stops the launcher" || not_ok "KsuWebUI fallback success force-stops the launcher"

else
    not_ok "prepare APatch test runner"
fi

# --- Magisk branch: host apps are required -----------------------------------

unset APATCH APATCH_VER_CODE
MAGISK_VER_CODE=30700
MAGISK_VER=30.7
SELECTED_MANAGER=""
SELECTED_COMPONENT="stale-component"
SELECTED_TOKEN="stale-token"
if select_manager; then
    [ "${SELECTED_MANAGER}" = "magisk" ] && ok "Magisk is selected from MAGISK_VER_CODE" || not_ok "Magisk is selected from MAGISK_VER_CODE"
    [ -z "${SELECTED_COMPONENT}" ] && ok "Magisk path clears any stale component" || not_ok "Magisk path clears any stale component"
    [ -z "${SELECTED_TOKEN}" ] && ok "Magisk path does not retain a KernelSU token" || not_ok "Magisk path does not retain a KernelSU token"
else
    not_ok "select_manager recognizes Magisk"
    not_ok "Magisk path clears any stale component"
    not_ok "Magisk path does not retain a KernelSU token"
fi

unset MAGISK_VER_CODE MAGISK_VER
SELECTED_MANAGER="magisk"
SELECTED_COMPONENT=""
SELECTED_TOKEN=""
if write_case magisk; then
    magisk_script="${data_dir}/open-webui.sh"
else
    magisk_script=""
    not_ok "generate Magisk open-webui.sh"
fi

[ -n "${magisk_script}" ] && [ -f "${magisk_script}" ] && ok "Magisk open-webui.sh exists" || not_ok "Magisk open-webui.sh exists"
[ "$(stat -c %a "${magisk_script}" 2>/dev/null)" = "700" ] && ok "Magisk open-webui.sh is mode 0700" || not_ok "Magisk open-webui.sh is mode 0700"
check_not_contains "${magisk_script}" "token=" "Magisk generated script contains no KernelSU token"
check_not_contains "${magisk_script}" "component=" "Magisk generated script contains no manager component"
check_contains "${magisk_script}" "io.github.a13e300.ksuwebui/.WebUIActivity" "Magisk generated script supports KsuWebUIStandalone"
check_contains "${magisk_script}" "me.bmax.apatch/.ui.WebUIActivity" "Magisk generated script keeps APatch as a fallback"
sh -n "${magisk_script}" 2>/dev/null && ok "Magisk open-webui.sh syntax is valid" || not_ok "Magisk open-webui.sh syntax is valid"

if prepare_runner "${magisk_script}" "${WORK}/run-magisk.sh"; then
    run_runner "${WORK}/run-magisk.sh" magisk-ok ok
    [ "${run_rc}" -eq 0 ] && ok "Magisk runner exits successfully with KsuWebUI" || not_ok "Magisk runner exits successfully with KsuWebUI"
    [ "$(wc -l < "${run_log}" | tr -d ' ')" = "2" ] && ok "Magisk+KsuWebUI success runs primary host then force-stop" || not_ok "Magisk+KsuWebUI success runs primary host then force-stop"
    first_line_contains "${run_log}" "io.github.a13e300.ksuwebui/.WebUIActivity" "KsuWebUI is the first Magisk host"
    first_line_contains "${run_log}" "-e id netlattice_clash" "KsuWebUI launch passes id"
    check_contains "${run_log}" "force-stop com.netlattice.clash.shortcut" "Magisk success force-stops the launcher"

else
    not_ok "prepare Magisk test runner"
fi

# KernelSU can also export MAGISK_VER_CODE/MAGISK_VER; it must still be KernelSU.

unset APATCH APATCH_VER_CODE
KSU=true
KSU_VER_CODE=30000
MAGISK_VER_CODE=30700
MAGISK_VER=30.7
if is_magisk; then
    not_ok "KernelSU environment is not misclassified as Magisk"
else
    ok "KernelSU environment is not misclassified as Magisk"
fi

# --- KernelSU token path remains intact --------------------------------------

SELECTED_MANAGER="com.sukisu.ultra"
SELECTED_COMPONENT="com.sukisu.ultra/.ui.jeksggvxarxActivity"
SELECTED_TOKEN="0123456789abcdef"
if write_case ksu; then
    ksu_script="${data_dir}/open-webui.sh"
else
    ksu_script=""
    not_ok "generate KernelSU open-webui.sh"
fi

[ -n "${ksu_script}" ] && [ -f "${ksu_script}" ] && ok "KernelSU open-webui.sh exists" || not_ok "KernelSU open-webui.sh exists"
check_contains "${ksu_script}" "token='0123456789abcdef'" "KernelSU token is written to root-only script"
check_contains "${ksu_script}" "ksu://webui?id=netlattice_clash&token=\$token" "KernelSU uses authenticated deep link"
check_contains "${ksu_script}" "me.bmax.apatch/.ui.WebUIActivity" "KernelSU script keeps APatch as a fallback"
sh -n "${ksu_script}" 2>/dev/null && ok "KernelSU open-webui.sh syntax is valid" || not_ok "KernelSU open-webui.sh syntax is valid"

if prepare_runner "${ksu_script}" "${WORK}/run-ksu.sh"; then
    run_runner "${WORK}/run-ksu.sh" ksu-ok ok
    [ "${run_rc}" -eq 0 ] && ok "KernelSU runner exits successfully" || not_ok "KernelSU runner exits successfully"
    [ "$(wc -l < "${run_log}" | tr -d ' ')" = "2" ] && ok "KernelSU success attempts only the authenticated entry" || not_ok "KernelSU success attempts only the authenticated entry"
    first_line_contains "${run_log}" "com.sukisu.ultra/.ui.jeksggvxarxActivity" "KernelSU token branch uses the resolved component"
    first_line_contains "${run_log}" "token=0123456789abcdef" "KernelSU token branch passes the token"

    run_runner "${WORK}/run-ksu.sh" ksu-token-fail first-fail
    [ "${run_rc}" -eq 0 ] && ok "KernelSU fallback runner exits successfully" || not_ok "KernelSU fallback runner exits successfully"
    first_line_contains "${run_log}" "token=0123456789abcdef" "KernelSU token branch is tried before fallback"
    if sed -n '2p' "${run_log}" | grep -Fq "com.sukisu.ultra/.ui.webui.aoiswwnqeowActivity"; then
        ok "KernelSU Activity fallback runs after token branch failure"
    else
        not_ok "KernelSU Activity fallback runs after token branch failure"
    fi
else
    not_ok "prepare KernelSU test runner"
fi

# --- Generic fallback when no manager is identified --------------------------

SELECTED_MANAGER=""
SELECTED_COMPONENT=""
SELECTED_TOKEN=""
if write_case generic; then
    generic_script="${data_dir}/open-webui.sh"
else
    generic_script=""
    not_ok "generate generic open-webui.sh"
fi

[ -n "${generic_script}" ] && [ -f "${generic_script}" ] && ok "Generic open-webui.sh exists" || not_ok "Generic open-webui.sh exists"
check_not_contains "${generic_script}" "token='0123456789abcdef'" "Generic script carries no stale KernelSU token"
check_not_contains "${generic_script}" "component='com.sukisu.ultra" "Generic script carries no stale manager component"
check_contains "${generic_script}" "me.bmax.apatch/.ui.WebUIActivity" "Generic script can fall back to APatch"
check_contains "${generic_script}" "io.github.a13e300.ksuwebui/.WebUIActivity" "Generic script can fall back to KsuWebUIStandalone"

# --- KernelSU selection still works without APatch --------------------------

unset APATCH APATCH_VER_CODE
# Keep the KernelSU + MAGISK_* compatibility environment from above: KernelSU
# must still win over Magisk compatibility variables.
KSU=true
KSU_VER_CODE=30000
MAGISK_VER_CODE=30700
MAGISK_VER=30.7
dumpsys() { :; }
manager_token() {
    [ "$1" = "com.sukisu.ultra" ] && printf '%s' 'a1b2c3'
}
manager_handler() {
    [ "$1" = "com.sukisu.ultra" ] && printf '%s' 'com.sukisu.ultra/.ui.jeksggvxarxActivity'
}
if select_manager; then
    [ "${SELECTED_MANAGER}" = "com.sukisu.ultra" ] && ok "KernelSU is still selected when APatch is absent" || not_ok "KernelSU is still selected when APatch is absent"
    [ "${SELECTED_TOKEN}" = "a1b2c3" ] && ok "KernelSU selection keeps its token" || not_ok "KernelSU selection keeps its token"
else
    not_ok "KernelSU is still selected when APatch is absent"
    not_ok "KernelSU selection keeps its token"
fi

printf '\nPASS %s / FAIL %s\n' "${passed}" "${failed}"
[ "${failed}" -eq 0 ]
