//go:build windows

package main

import (
	"errors"
	"os"
	"strings"
)

var errUnsupportedPlatform = errors.New("this operation requires Android")

func acquireDaemonLock() (*os.File, error) {
	if err := paths.ensure(); err != nil {
		return nil, err
	}
	return os.OpenFile(paths.DaemonLock, os.O_CREATE|os.O_RDWR, 0o600)
}

func releaseDaemonLock(f *os.File) {
	if f != nil {
		_ = f.Close()
	}
}

func signalReload(pid int) error {
	return nil
}

func signalTerminate(pid int) error {
	if pid <= 0 {
		return errors.New("invalid pid")
	}
	p, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return p.Kill()
}

func signalKill(pid int) error {
	return signalTerminate(pid)
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	_, err := os.Stat("/proc/" + intToString(pid))
	return err == nil
}

func ownedMihomoPID(pid int) bool { return false }
func ownedDaemonPID(pid int) bool { return false }
func tunPresent() bool {
	return strings.EqualFold(os.Getenv("NETLATTICE_CLASH_SKIP_TUN_CHECK"), "1")
}

func foregroundPackage() (string, error) { return "", errUnsupportedPlatform }
func runningPackages(pkgs []string) (map[string]bool, error) {
	return nil, errUnsupportedPlatform
}

func installedPackagesSet() (map[string]bool, error) {
	return nil, errUnsupportedPlatform
}

func intToString(v int) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
