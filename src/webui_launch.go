package main

import (
	"log"
	"os"
	"os/exec"
	"time"
)

const (
	webUIRequestInterval = 200 * time.Millisecond
	webUIRequestTTL      = 20 * time.Second
	webUIRequestMaxSkew  = 5 * time.Second
)

// consumeWebUIRequest reports whether a fresh launcher request exists and
// removes the request in every case. Removing stale requests prevents an old
// tap from opening the WebUI much later (for example after the module was
// inactive), and removing the file is also the completion signal observed by
// the launcher APK.
func consumeWebUIRequest(path string, now time.Time) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	age := now.Sub(info.ModTime())
	fresh := age <= webUIRequestTTL && age >= -webUIRequestMaxSkew
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		log.Printf("remove webui request: %v", err)
		return false
	}
	return fresh
}

// runWebUIOpenScript executes the root-only launcher generated at module
// install time. Output is not logged because the generated am command contains
// the manager's per-install intent token.
func runWebUIOpenScript(script string) error {
	if _, err := os.Stat(script); err != nil {
		return err
	}
	return exec.Command("/system/bin/sh", script).Run()
}

// watchWebUIRequests polls the launcher request file so a tap opens the WebUI
// without the launcher APK having to start another app or obtain root itself.
func watchWebUIRequests(stop <-chan struct{}) {
	for {
		select {
		case <-stop:
			return
		default:
		}
		if consumeWebUIRequest(paths.WebUIRequest, time.Now()) {
			if err := runWebUIOpenScript(paths.WebUIOpenScript); err != nil {
				log.Printf("webui launch request failed: %v", err)
			} else {
				log.Printf("webui launch request handled")
			}
		}
		timer := time.NewTimer(webUIRequestInterval)
		select {
		case <-stop:
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
