package main

import (
	"errors"
	"strings"
	"testing"
)

func cliErrorCode(err error) string {
	var ce *CLIError
	if errors.As(err, &ce) {
		return ce.Code
	}
	return ""
}

func TestForceStopValidationAndSuccess(t *testing.T) {
	setupTestEnv(t)
	settings := defaultSettings()
	settings.SelectedPackages = []string{"com.example.one"}
	if err := saveSettings(settings); err != nil {
		t.Fatal(err)
	}
	oldRun := runForceStop
	var called []string
	runForceStop = func(pkg string) error {
		called = append(called, pkg)
		return nil
	}
	t.Cleanup(func() { runForceStop = oldRun })

	if _, err := handleForceStop("not a package"); cliErrorCode(err) != "invalid_argument" {
		t.Fatalf("invalid package error=%v code=%q", err, cliErrorCode(err))
	}
	if _, err := handleForceStop("com.example.two"); cliErrorCode(err) != "not_selected" {
		t.Fatalf("unselected error=%v code=%q", err, cliErrorCode(err))
	}
	if len(called) != 0 {
		t.Fatalf("runForceStop called for rejected packages: %v", called)
	}

	result, err := handleForceStop("com.example.one")
	if err != nil {
		t.Fatal(err)
	}
	if len(called) != 1 || called[0] != "com.example.one" {
		t.Fatalf("called=%v", called)
	}
	if result["package"] != "com.example.one" || result["force_stopped"] != true {
		t.Fatalf("result=%v", result)
	}
}

func TestForceStopFailureIsReported(t *testing.T) {
	setupTestEnv(t)
	settings := defaultSettings()
	settings.SelectedPackages = []string{"com.example.one"}
	if err := saveSettings(settings); err != nil {
		t.Fatal(err)
	}
	oldRun := runForceStop
	runForceStop = func(string) error { return errors.New("am failed") }
	t.Cleanup(func() { runForceStop = oldRun })

	_, err := handleForceStop("com.example.one")
	if cliErrorCode(err) != "force_stop_failed" {
		t.Fatalf("error=%v code=%q", err, cliErrorCode(err))
	}
	if err == nil || !strings.Contains(err.Error(), "强行停止失败") {
		t.Fatalf("error message missing context: %v", err)
	}
}
