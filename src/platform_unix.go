//go:build !windows

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func acquireDaemonLock() (*os.File, error) {
	if err := paths.ensure(); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(paths.DaemonLock, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, errDaemonAlreadyRunning
		}
		return nil, err
	}
	return f, nil
}

func releaseDaemonLock(f *os.File) {
	if f == nil {
		return
	}
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
	_ = f.Close()
}

func signalReload(pid int) error {
	if pid <= 0 {
		return errors.New("invalid pid")
	}
	return syscall.Kill(pid, syscall.SIGHUP)
}

func signalTerminate(pid int) error {
	if pid <= 0 {
		return errors.New("invalid pid")
	}
	return syscall.Kill(pid, syscall.SIGTERM)
}

func signalKill(pid int) error {
	if pid <= 0 {
		return errors.New("invalid pid")
	}
	return syscall.Kill(pid, syscall.SIGKILL)
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	if err != nil && !errors.Is(err, syscall.EPERM) {
		return false
	}
	// A zombie still accepts signal 0 but is not a live process for our
	// ownership/lifecycle purposes; its cmdline is empty anyway.
	return readProcCmdline(pid) != ""
}

func readProcCmdline(pid int) string {
	if pid <= 0 {
		return ""
	}
	data, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	if err != nil || len(data) == 0 {
		return ""
	}
	parts := strings.Split(string(data), "\x00")
	cleaned := make([]string, 0, len(parts))
	for _, part := range parts {
		if part != "" {
			cleaned = append(cleaned, part)
		}
	}
	return strings.Join(cleaned, " ")
}

func ownedMihomoPID(pid int) bool {
	if !processAlive(pid) {
		return false
	}
	cmd := readProcCmdline(pid)
	if cmd == "" || !strings.Contains(cmd, paths.MihomoPath) {
		return false
	}
	return strings.Contains(cmd, paths.RuntimeDir) || strings.Contains(cmd, paths.RuntimeConfig)
}

func ownedDaemonPID(pid int) bool {
	if !processAlive(pid) {
		return false
	}
	cmd := readProcCmdline(pid)
	return strings.Contains(cmd, "netlattice-clash") &&
		strings.Contains(cmd, "daemon") &&
		(strings.Contains(cmd, paths.ModuleDir) || strings.Contains(cmd, "netlattice-clash"))
}

func tunPresent() bool {
	if strings.EqualFold(os.Getenv("NETLATTICE_CLASH_SKIP_TUN_CHECK"), "1") {
		return true
	}
	if paths.TunInterface == "" {
		return false
	}
	_, err := os.Stat(filepath.Join("/sys/class/net", filepath.Base(paths.TunInterface)))
	return err == nil
}

func runDumpsys(args ...string) (string, error) {
	bin := "/system/bin/dumpsys"
	if _, err := os.Stat(bin); err != nil {
		found, lookErr := exec.LookPath("dumpsys")
		if lookErr != nil {
			return "", fmt.Errorf("dumpsys not available: %w", lookErr)
		}
		bin = found
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	out, err := cmd.Output()
	if ctx.Err() == context.DeadlineExceeded {
		return "", errors.New("dumpsys timed out")
	}
	if err != nil {
		return "", err
	}
	return string(out), nil
}

func foregroundPackage() (string, error) {
	var failures []string
	activityOK := false
	if out, err := runDumpsys("activity", "activities"); err == nil {
		activityOK = true
		if pkg := parseForegroundFromActivityDump(out); pkg != "" {
			return pkg, nil
		}
	} else {
		failures = append(failures, "activity: "+err.Error())
	}
	for _, args := range [][]string{{"window", "windows"}, {"window"}} {
		if out, err := runDumpsys(args...); err == nil {
			if pkg := parseForegroundFromWindowDump(out); pkg != "" {
				return pkg, nil
			}
		} else {
			failures = append(failures, strings.Join(args, " ")+": "+err.Error())
		}
	}
	// A successful dump with no parseable record can legitimately happen while
	// the screen is transitioning or locked. Do not turn that into a permanent
	// error banner. Only report an error if every dump command failed.
	if activityOK || len(failures) < 3 {
		return "", nil
	}
	return "", errors.New("无法读取前台应用：" + strings.Join(failures, "; "))
}

func runningPackages(pkgs []string) (map[string]bool, error) {
	result := make(map[string]bool, len(pkgs))
	if len(pkgs) == 0 {
		return result, nil
	}
	wanted := make(map[string]bool, len(pkgs))
	for _, pkg := range pkgs {
		if pkg != "" {
			wanted[pkg] = true
		}
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, fmt.Errorf("读取 /proc 失败: %w", err)
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if _, err := strconv.Atoi(entry.Name()); err != nil {
			continue
		}
		pid, _ := strconv.Atoi(entry.Name())
		name := readProcCmdline(pid)
		if name == "" {
			continue
		}
		base := processBaseName(name)
		if wanted[base] {
			result[base] = true
		}
	}
	return result, nil
}

// installedPackagesSet is the fail-closed safety check before creating TUN. If
// every include-package name fails to resolve, sing-tun would emit no UID
// exclusion rules and could capture all local apps. Requiring at least one
// resolvable selected package prevents that degraded mode.
func installedPackagesSet() (map[string]bool, error) {
	pm := "/system/bin/pm"
	if _, err := os.Stat(pm); err != nil {
		found, lookErr := exec.LookPath("pm")
		if lookErr != nil {
			return nil, errors.New("pm command not available")
		}
		pm = found
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, pm, "list", "packages").Output()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, errors.New("pm list packages timed out")
	}
	if err != nil {
		return nil, err
	}
	installed := map[string]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "package:") {
			continue
		}
		name := strings.TrimSpace(strings.TrimPrefix(line, "package:"))
		if name != "" {
			installed[name] = true
		}
	}
	if len(installed) == 0 {
		return nil, errors.New("pm returned no installed packages")
	}
	return installed, nil
}
