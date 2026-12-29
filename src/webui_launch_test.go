package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestConsumeWebUIRequestFreshStaleAndDirectory(t *testing.T) {
	dir := t.TempDir()
	request := filepath.Join(dir, "webui.open")
	now := time.Now()

	if consumeWebUIRequest(request, now) {
		t.Fatal("missing request must not fire")
	}

	if err := os.WriteFile(request, []byte("open\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !consumeWebUIRequest(request, now) {
		t.Fatal("fresh request should fire")
	}
	if _, err := os.Stat(request); !os.IsNotExist(err) {
		t.Fatalf("request should be removed after firing, stat err=%v", err)
	}

	if err := os.WriteFile(request, []byte("open\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := now.Add(-webUIRequestTTL - time.Second)
	if err := os.Chtimes(request, old, old); err != nil {
		t.Fatal(err)
	}
	if consumeWebUIRequest(request, now) {
		t.Fatal("stale request must not fire")
	}
	if _, err := os.Stat(request); !os.IsNotExist(err) {
		t.Fatalf("stale request should be removed, stat err=%v", err)
	}

	if err := os.WriteFile(request, []byte("open\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	future := now.Add(webUIRequestMaxSkew + time.Second)
	if err := os.Chtimes(request, future, future); err != nil {
		t.Fatal(err)
	}
	if consumeWebUIRequest(request, now) {
		t.Fatal("request with implausible future mtime must not fire")
	}

	dirRequest := filepath.Join(dir, "webui.open-dir")
	if err := os.Mkdir(dirRequest, 0o700); err != nil {
		t.Fatal(err)
	}
	if consumeWebUIRequest(dirRequest, now) {
		t.Fatal("directory must not fire")
	}
	if _, err := os.Stat(dirRequest); err != nil {
		t.Fatalf("directory request must be left alone: %v", err)
	}
}
