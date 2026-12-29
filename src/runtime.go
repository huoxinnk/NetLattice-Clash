package main

import (
	"errors"
	"os"
	"strconv"
)

var errDaemonAlreadyRunning = errors.New("daemon already running")
var errUnknownProxy = errors.New("unknown proxy")

func writePIDFile(path string, pid int) error {
	return atomicWriteFile(path, []byte(strconv.Itoa(pid)+"\n"), 0o600)
}

func removeFile(path string) {
	_ = os.Remove(path)
}

// daemonRunningPID returns the PID only when the PID file names a live,
// command-line-verified instance of our daemon.
func daemonRunningPID() int {
	pid := parsePIDFile(paths.DaemonPID)
	if pid > 0 && ownedDaemonPID(pid) {
		return pid
	}
	return 0
}

// engineRunningPID returns the PID only when it is a live Mihomo process
// started for this module's runtime directory.
func engineRunningPID() int {
	pid := parsePIDFile(paths.EnginePID)
	if pid > 0 && ownedMihomoPID(pid) {
		return pid
	}
	return 0
}
