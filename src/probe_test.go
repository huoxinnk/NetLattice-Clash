package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestPathsForIncludesProbeRequest(t *testing.T) {
	setupTestEnv(t)
	if got, want := paths.ProbeRequest, filepath.Join(paths.StateDir, "probe.request"); got != want {
		t.Fatalf("ProbeRequest=%q, want %q", got, want)
	}
	if filepath.Dir(paths.ProbeRequest) != paths.StateDir {
		t.Fatalf("probe request is not inside the state dir: %q", paths.ProbeRequest)
	}
}

func TestWriteProbeLeaseProtocol(t *testing.T) {
	setupTestEnv(t)
	until := time.Date(2026, 12, 29, 4, 2, 0, 123456789, time.UTC)
	if err := writeProbeLease(until); err != nil {
		t.Fatalf("writeProbeLease: %v", err)
	}
	raw, err := os.ReadFile(paths.ProbeRequest)
	if err != nil {
		t.Fatalf("read probe request: %v", err)
	}
	want := until.UTC().Truncate(time.Second).Format(time.RFC3339) + "\n"
	if string(raw) != want {
		t.Fatalf("probe request=%q, want %q", raw, want)
	}
	if strings.Count(string(raw), "\n") != 1 || strings.Contains(string(raw), "\r") {
		t.Fatalf("probe request must be a single LF-terminated line: %q", raw)
	}
	if strings.Contains(string(raw), "://") || strings.Contains(string(raw), "server") {
		t.Fatalf("probe request must only contain the deadline: %q", raw)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(paths.ProbeRequest)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("probe request mode=%v, want 0600", info.Mode().Perm())
		}
	}

	// A second request atomically replaces the first deadline.
	until2 := until.Add(probeHold)
	if err := writeProbeLease(until2); err != nil {
		t.Fatal(err)
	}
	raw2, err := os.ReadFile(paths.ProbeRequest)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(raw2), until2.UTC().Truncate(time.Second).Format(time.RFC3339)+"\n"; got != want {
		t.Fatalf("overwritten probe request=%q, want %q", got, want)
	}
}

func TestConsumeProbeRequest(t *testing.T) {
	now := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
	deadline := now.Add(probeHold)

	tests := []struct {
		name     string
		content  string
		missing  bool
		wantOK   bool
		wantTime time.Time
	}{
		{name: "valid", content: deadline.Format(time.RFC3339) + "\n", wantOK: true, wantTime: deadline},
		{name: "whitespace tolerated", content: "  " + deadline.Format(time.RFC3339) + "  \n", wantOK: true, wantTime: deadline},
		{
			name:     "clamped to max lease",
			content:  now.Add(24*time.Hour).Format(time.RFC3339) + "\n",
			wantOK:   true,
			wantTime: now.Add(probeMaxLease),
		},
		{name: "expired", content: now.Add(-time.Second).Format(time.RFC3339) + "\n"},
		{name: "deadline equal to now", content: now.Format(time.RFC3339) + "\n"},
		{name: "malformed", content: "not-a-time\n"},
		{name: "empty", content: "\n"},
		{
			name:    "multiple lines",
			content: deadline.Format(time.RFC3339) + "\n" + deadline.Add(time.Minute).Format(time.RFC3339) + "\n",
		},
		{name: "oversized", content: strings.Repeat("9", probeRequestMaxBytes+10)},
		{name: "missing", missing: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			setupTestEnv(t)
			if !tc.missing {
				if err := os.WriteFile(paths.ProbeRequest, []byte(tc.content), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			got, ok := consumeProbeRequest(now)
			if ok != tc.wantOK {
				t.Fatalf("consumeProbeRequest ok=%v, want %v", ok, tc.wantOK)
			}
			if tc.wantOK && !got.Equal(tc.wantTime) {
				t.Fatalf("consumeProbeRequest until=%v, want %v", got, tc.wantTime)
			}
			// The request is one-shot: any existing file is removed.
			if _, err := os.Stat(paths.ProbeRequest); !os.IsNotExist(err) {
				t.Fatalf("probe request file was not removed: %v", err)
			}
			// A replayed/deleted request must never produce a second lease.
			if again, ok := consumeProbeRequest(now); ok || !again.IsZero() {
				t.Fatalf("consumed request replayed: %v %v", again, ok)
			}
		})
	}
}

func TestLatestProbeUntilKeepsLaterLease(t *testing.T) {
	base := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
	current := base.Add(probeHold)
	tests := []struct {
		name      string
		current   time.Time
		requested time.Time
		want      time.Time
	}{
		{name: "no current lease", requested: current, want: current},
		{name: "shorter request", current: current, requested: base.Add(time.Minute), want: current},
		{name: "longer request", current: current, requested: current.Add(time.Minute), want: current.Add(time.Minute)},
		{name: "equal request", current: current, requested: current, want: current},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := latestProbeUntil(tc.current, tc.requested); !got.Equal(tc.want) {
				t.Fatalf("latestProbeUntil=%v, want %v", got, tc.want)
			}
		})
	}
}

func TestPersistedStateHasNoProbeLease(t *testing.T) {
	raw, err := json.Marshal(PersistedState{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "probe") {
		t.Fatalf("PersistedState must not persist the probe lease: %s", raw)
	}
}

func TestPublishedTrackedPackages(t *testing.T) {
	tests := []struct {
		name        string
		status      string
		missing     bool
		wantTracked []string
		wantOK      bool
	}{
		{
			name:        "tracked apps",
			status:      `{"auto":{"tracked":["com.example.one","com.example.two"]}}`,
			wantTracked: []string{"com.example.one", "com.example.two"},
			wantOK:      true,
		},
		{
			name:        "empty tracked",
			status:      `{"auto":{"tracked":[],"shutdown_pending":true}}`,
			wantTracked: []string{},
			wantOK:      true,
		},
		{name: "missing snapshot", missing: true},
		{name: "malformed snapshot", status: "not json"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			setupTestEnv(t)
			if !tc.missing {
				if err := os.WriteFile(paths.StatusFile, []byte(tc.status), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			tracked, ok := publishedTrackedPackages()
			if ok != tc.wantOK {
				t.Fatalf("publishedTrackedPackages ok=%v, want %v", ok, tc.wantOK)
			}
			if tc.wantOK && strings.Join(tracked, ",") != strings.Join(tc.wantTracked, ",") {
				t.Fatalf("tracked=%v, want %v", tracked, tc.wantTracked)
			}
		})
	}
}

func TestProbeStartPreconditionError(t *testing.T) {
	tests := []struct {
		name            string
		daemonRunning   bool
		configPresent   bool
		selected        []string
		wantCode        string
		wantMessagePart string
	}{
		{
			name:            "daemon down wins",
			daemonRunning:   false,
			configPresent:   false,
			selected:        nil,
			wantCode:        "engine_unavailable",
			wantMessagePart: "后台服务未运行",
		},
		{
			name:            "config missing",
			daemonRunning:   true,
			configPresent:   false,
			selected:        []string{"com.example.one"},
			wantCode:        "not_configured",
			wantMessagePart: "尚未导入",
		},
		{
			name:            "no selected apps",
			daemonRunning:   true,
			configPresent:   true,
			selected:        nil,
			wantCode:        "no_selected_apps",
			wantMessagePart: "至少一个应用",
		},
		{name: "all present", daemonRunning: true, configPresent: true, selected: []string{"com.example.one"}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := probeStartPreconditionError(tc.daemonRunning, tc.configPresent, tc.selected)
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("expected %s error", tc.wantCode)
			}
			if got := errorCode(err); got != tc.wantCode {
				t.Fatalf("error code=%q, want %q", got, tc.wantCode)
			}
			if !strings.Contains(errorMessage(err), tc.wantMessagePart) {
				t.Fatalf("error message=%q, want part %q", errorMessage(err), tc.wantMessagePart)
			}
		})
	}
}

func TestWaitForProbeReadyIsBounded(t *testing.T) {
	base := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)

	t.Run("ready immediately", func(t *testing.T) {
		now := base
		readyCalls := 0
		sleeps := []time.Duration{}
		ok := waitForProbeReady(time.Second, 250*time.Millisecond,
			func() bool { readyCalls++; return true },
			func(d time.Duration) { sleeps = append(sleeps, d); now = now.Add(d) },
			func() time.Time { return now })
		if !ok || readyCalls != 1 || len(sleeps) != 0 {
			t.Fatalf("ok=%v readyCalls=%d sleeps=%v", ok, readyCalls, sleeps)
		}
	})

	t.Run("ready on third attempt", func(t *testing.T) {
		now := base
		readyCalls := 0
		sleeps := []time.Duration{}
		ok := waitForProbeReady(10*time.Second, 250*time.Millisecond,
			func() bool { readyCalls++; return readyCalls >= 3 },
			func(d time.Duration) { sleeps = append(sleeps, d); now = now.Add(d) },
			func() time.Time { return now })
		if !ok || readyCalls != 3 || len(sleeps) != 2 {
			t.Fatalf("ok=%v readyCalls=%d sleeps=%v", ok, readyCalls, sleeps)
		}
		for _, d := range sleeps {
			if d != 250*time.Millisecond {
				t.Fatalf("sleep interval=%s, want 250ms", d)
			}
		}
	})

	t.Run("never ready is bounded", func(t *testing.T) {
		now := base
		readyCalls := 0
		sleeps := []time.Duration{}
		ok := waitForProbeReady(time.Second, 250*time.Millisecond,
			func() bool { readyCalls++; return false },
			func(d time.Duration) { sleeps = append(sleeps, d); now = now.Add(d) },
			func() time.Time { return now })
		if ok {
			t.Fatal("wait should time out")
		}
		if readyCalls != 5 || len(sleeps) != 4 {
			t.Fatalf("readyCalls=%d sleeps=%v, want 5 checks and 4 sleeps", readyCalls, sleeps)
		}
		for _, d := range sleeps {
			if d != 250*time.Millisecond {
				t.Fatalf("sleep interval=%s, want 250ms", d)
			}
		}
	})

	t.Run("zero interval falls back to poll interval", func(t *testing.T) {
		now := base
		sleeps := []time.Duration{}
		ok := waitForProbeReady(500*time.Millisecond, 0,
			func() bool { return false },
			func(d time.Duration) { sleeps = append(sleeps, d); now = now.Add(d) },
			func() time.Time { return now })
		if ok {
			t.Fatal("wait should time out")
		}
		if len(sleeps) != 2 {
			t.Fatalf("sleeps=%v, want 2", sleeps)
		}
		for _, d := range sleeps {
			if d != probePollInterval {
				t.Fatalf("sleep interval=%s, want %s", d, probePollInterval)
			}
		}
	})

	t.Run("zero timeout checks once", func(t *testing.T) {
		now := base
		readyCalls := 0
		sleeps := []time.Duration{}
		ok := waitForProbeReady(0, 250*time.Millisecond,
			func() bool { readyCalls++; return false },
			func(d time.Duration) { sleeps = append(sleeps, d) },
			func() time.Time { return now })
		if ok || readyCalls != 1 || len(sleeps) != 0 {
			t.Fatalf("ok=%v readyCalls=%d sleeps=%v", ok, readyCalls, sleeps)
		}
	})
}

type delayHooks struct {
	engineRunning func() bool
	daemonRunning func() bool
	waitReady     func(time.Duration) bool
	measure       func() (map[string]any, error)
	notify        func()
	now           func() time.Time
}

// installDelayHooks replaces the handleDelay seams for one test and restores
// them afterwards.
func installDelayHooks(t *testing.T, hooks delayHooks) {
	t.Helper()
	old := delayHooks{
		engineRunning: delayEngineRunning,
		daemonRunning: delayDaemonRunning,
		waitReady:     delayWaitReady,
		measure:       delayMeasure,
		notify:        delayNotifyReload,
		now:           delayNow,
	}
	if hooks.engineRunning != nil {
		delayEngineRunning = hooks.engineRunning
	}
	if hooks.daemonRunning != nil {
		delayDaemonRunning = hooks.daemonRunning
	}
	if hooks.waitReady != nil {
		delayWaitReady = hooks.waitReady
	}
	if hooks.measure != nil {
		delayMeasure = hooks.measure
	}
	if hooks.notify != nil {
		delayNotifyReload = hooks.notify
	}
	if hooks.now != nil {
		delayNow = hooks.now
	}
	t.Cleanup(func() {
		delayEngineRunning = old.engineRunning
		delayDaemonRunning = old.daemonRunning
		delayWaitReady = old.waitReady
		delayMeasure = old.measure
		delayNotifyReload = old.notify
		delayNow = old.now
	})
}

// writeDelayPrerequisites stores the base config and settings that a probe
// start requires. selected may be nil to leave the app list empty.
func writeDelayPrerequisites(t *testing.T, selected []string) {
	t.Helper()
	if err := os.WriteFile(paths.BaseFile, readFixture(t, "base.yaml"), 0o600); err != nil {
		t.Fatalf("write base config: %v", err)
	}
	settings := defaultSettings()
	settings.SelectedPackages = selected
	if err := saveSettings(settings); err != nil {
		t.Fatalf("save settings: %v", err)
	}
}

func readProbeLeaseDeadline(t *testing.T) string {
	t.Helper()
	raw, err := os.ReadFile(paths.ProbeRequest)
	if err != nil {
		t.Fatalf("read probe lease: %v", err)
	}
	return strings.TrimSpace(string(raw))
}

func probeLeaseExists() bool {
	_, err := os.Stat(paths.ProbeRequest)
	return err == nil
}

func TestHandleDelayProbeStartsEngineAndExtendsLease(t *testing.T) {
	setupTestEnv(t)
	writeDelayPrerequisites(t, []string{"com.example.one"})
	clock := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
	engineRunning := false
	notifyCalls := 0
	waitCalls := 0
	measureCalls := 0
	installDelayHooks(t, delayHooks{
		engineRunning: func() bool { return engineRunning },
		daemonRunning: func() bool { return true },
		notify:        func() { notifyCalls++ },
		now:           func() time.Time { return clock },
		waitReady: func(timeout time.Duration) bool {
			waitCalls++
			if timeout != probeReadyTimeout {
				t.Errorf("wait timeout=%s, want %s", timeout, probeReadyTimeout)
			}
			// The lease must be on disk before waiting for the engine.
			if got, want := readProbeLeaseDeadline(t), clock.Add(probeHold).Format(time.RFC3339); got != want {
				t.Fatalf("lease before wait=%q, want %q", got, want)
			}
			engineRunning = true
			return true
		},
		measure: func() (map[string]any, error) {
			measureCalls++
			// The measurement still runs under the initial lease; the extension
			// happens after the test finishes.
			if got, want := readProbeLeaseDeadline(t), clock.Add(probeHold).Format(time.RFC3339); got != want {
				t.Fatalf("lease during measure=%q, want %q", got, want)
			}
			clock = clock.Add(30 * time.Second)
			return map[string]any{
				"delays":    map[string]int{"香港 01": 42, "新加坡 01": 0},
				"tested_at": clock.Format(time.RFC3339),
			}, nil
		},
	})

	result, err := handleDelay()
	if err != nil {
		t.Fatalf("handleDelay: %v", err)
	}
	if measureCalls != 1 || waitCalls != 1 {
		t.Fatalf("measureCalls=%d waitCalls=%d, want 1/1", measureCalls, waitCalls)
	}
	// One SIGHUP wakes the daemon for the request and one for the extension.
	if notifyCalls != 2 {
		t.Fatalf("notifyCalls=%d, want 2", notifyCalls)
	}
	if got, want := readProbeLeaseDeadline(t), clock.Add(probeHold).Format(time.RFC3339); got != want {
		t.Fatalf("final lease=%q, want %q (extended from the measurement end)", got, want)
	}
	delays, ok := result["delays"].(map[string]int)
	if !ok || delays["香港 01"] != 42 || delays["新加坡 01"] != 0 {
		t.Fatalf("delays=%v", result["delays"])
	}
	if result["tested_at"] != clock.Format(time.RFC3339) {
		t.Fatalf("tested_at=%v", result["tested_at"])
	}
}

func TestHandleDelayRunningEngineLeaseDecision(t *testing.T) {
	tests := []struct {
		name        string
		status      string
		writeStatus bool
		wantProbe   bool
	}{
		{
			name:        "tracked empty during shutdown grace",
			status:      `{"auto":{"tracked":[],"shutdown_pending":true,"shutdown_at":"2026-12-29T04:00:20Z"}}`,
			writeStatus: true,
			wantProbe:   true,
		},
		{
			name:        "tracked empty with existing probe",
			status:      `{"auto":{"tracked":[],"probe_active":true,"probe_until":"2026-12-29T04:02:00Z"}}`,
			writeStatus: true,
			wantProbe:   true,
		},
		{name: "status snapshot missing", wantProbe: true},
		{name: "status snapshot malformed", status: "not json", writeStatus: true, wantProbe: true},
		{
			name:        "tracked app in normal session",
			status:      `{"auto":{"tracked":["com.example.one"]}}`,
			writeStatus: true,
			wantProbe:   false,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			setupTestEnv(t)
			writeDelayPrerequisites(t, []string{"com.example.one"})
			if tc.writeStatus {
				if err := os.WriteFile(paths.StatusFile, []byte(tc.status), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			clock := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
			notifyCalls := 0
			waitCalls := 0
			measureCalls := 0
			installDelayHooks(t, delayHooks{
				engineRunning: func() bool { return true },
				daemonRunning: func() bool { return true },
				notify:        func() { notifyCalls++ },
				now:           func() time.Time { return clock },
				waitReady: func(time.Duration) bool {
					waitCalls++
					return true
				},
				measure: func() (map[string]any, error) {
					measureCalls++
					if got := probeLeaseExists(); got != tc.wantProbe {
						t.Fatalf("lease before measure exists=%v, want %v", got, tc.wantProbe)
					}
					if tc.wantProbe {
						if got, want := readProbeLeaseDeadline(t), clock.Add(probeHold).Format(time.RFC3339); got != want {
							t.Fatalf("lease before measure=%q, want %q", got, want)
						}
					}
					clock = clock.Add(15 * time.Second)
					return map[string]any{"delays": map[string]int{}, "tested_at": clock.Format(time.RFC3339)}, nil
				},
			})

			if _, err := handleDelay(); err != nil {
				t.Fatalf("handleDelay: %v", err)
			}
			if measureCalls != 1 {
				t.Fatalf("measureCalls=%d, want 1", measureCalls)
			}
			if waitCalls != 0 {
				t.Fatalf("a running engine must not wait for readiness: waitCalls=%d", waitCalls)
			}
			if got := probeLeaseExists(); got != tc.wantProbe {
				t.Fatalf("lease after measure exists=%v, want %v", got, tc.wantProbe)
			}
			if tc.wantProbe {
				if got, want := readProbeLeaseDeadline(t), clock.Add(probeHold).Format(time.RFC3339); got != want {
					t.Fatalf("final lease=%q, want %q", got, want)
				}
				if notifyCalls != 2 {
					t.Fatalf("notifyCalls=%d, want 2", notifyCalls)
				}
			} else if notifyCalls != 0 {
				t.Fatalf("normal session must not signal the daemon: notifyCalls=%d", notifyCalls)
			}
		})
	}
}

func TestHandleDelayProbeFailureStillExtendsLeaseWhileEngineRuns(t *testing.T) {
	setupTestEnv(t)
	writeDelayPrerequisites(t, []string{"com.example.one"})
	clock := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
	engineRunning := false
	notifyCalls := 0
	installDelayHooks(t, delayHooks{
		engineRunning: func() bool { return engineRunning },
		daemonRunning: func() bool { return true },
		notify:        func() { notifyCalls++ },
		now:           func() time.Time { return clock },
		waitReady: func(time.Duration) bool {
			engineRunning = true
			return true
		},
		measure: func() (map[string]any, error) {
			clock = clock.Add(10 * time.Second)
			return nil, cliErr("delay_failed", "测速失败")
		},
	})

	_, err := handleDelay()
	if err == nil {
		t.Fatal("expected measurement error")
	}
	if got := errorCode(err); got != "delay_failed" {
		t.Fatalf("error code=%q, want delay_failed", got)
	}
	if !probeLeaseExists() {
		t.Fatal("a failed measurement must still extend the lease while the engine runs")
	}
	if got, want := readProbeLeaseDeadline(t), clock.Add(probeHold).Format(time.RFC3339); got != want {
		t.Fatalf("final lease=%q, want %q", got, want)
	}
	if notifyCalls != 2 {
		t.Fatalf("notifyCalls=%d, want 2", notifyCalls)
	}
}

func TestHandleDelayDoesNotExtendLeaseWhenEngineStopped(t *testing.T) {
	setupTestEnv(t)
	writeDelayPrerequisites(t, []string{"com.example.one"})
	clock := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
	engineRunning := false
	notifyCalls := 0
	installDelayHooks(t, delayHooks{
		engineRunning: func() bool { return engineRunning },
		daemonRunning: func() bool { return true },
		notify:        func() { notifyCalls++ },
		now:           func() time.Time { return clock },
		waitReady: func(time.Duration) bool {
			// Simulate the daemon consuming the request and starting the engine.
			if err := os.Remove(paths.ProbeRequest); err != nil {
				t.Fatalf("consume probe request: %v", err)
			}
			engineRunning = true
			return true
		},
		measure: func() (map[string]any, error) {
			clock = clock.Add(5 * time.Second)
			engineRunning = false // the engine exited during the test
			return nil, cliErr("delay_failed", "测速失败")
		},
	})

	_, err := handleDelay()
	if err == nil {
		t.Fatal("expected measurement error")
	}
	if probeLeaseExists() {
		t.Fatalf("lease must not be extended after the engine stopped: %q", readProbeLeaseDeadline(t))
	}
	if notifyCalls != 1 {
		t.Fatalf("notifyCalls=%d, want 1 (the initial request only)", notifyCalls)
	}
}

func TestHandleDelayPreconditionsReturnClearErrors(t *testing.T) {
	tests := []struct {
		name            string
		daemonRunning   bool
		configPresent   bool
		selected        []string
		wantCode        string
		wantMessagePart string
	}{
		{
			name:            "daemon unavailable",
			daemonRunning:   false,
			configPresent:   false,
			wantCode:        "engine_unavailable",
			wantMessagePart: "后台服务未运行",
		},
		{
			name:            "not configured",
			daemonRunning:   true,
			configPresent:   false,
			wantCode:        "not_configured",
			wantMessagePart: "尚未导入",
		},
		{
			name:            "no selected apps",
			daemonRunning:   true,
			configPresent:   true,
			wantCode:        "no_selected_apps",
			wantMessagePart: "至少一个应用",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			setupTestEnv(t)
			if tc.configPresent {
				if err := os.WriteFile(paths.BaseFile, readFixture(t, "base.yaml"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			settings := defaultSettings()
			settings.SelectedPackages = tc.selected
			if err := saveSettings(settings); err != nil {
				t.Fatal(err)
			}
			notifyCalls := 0
			installDelayHooks(t, delayHooks{
				engineRunning: func() bool { return false },
				daemonRunning: func() bool { return tc.daemonRunning },
				notify:        func() { notifyCalls++ },
				waitReady: func(time.Duration) bool {
					t.Fatal("wait must not run when a precondition fails")
					return false
				},
				measure: func() (map[string]any, error) {
					t.Fatal("measure must not run when a precondition fails")
					return nil, nil
				},
			})

			_, err := handleDelay()
			if err == nil {
				t.Fatalf("expected %s error", tc.wantCode)
			}
			if got := errorCode(err); got != tc.wantCode {
				t.Fatalf("error code=%q, want %q", got, tc.wantCode)
			}
			if !strings.Contains(errorMessage(err), tc.wantMessagePart) {
				t.Fatalf("error message=%q, want part %q", errorMessage(err), tc.wantMessagePart)
			}
			if probeLeaseExists() {
				t.Fatal("a failed precondition must not write a probe lease")
			}
			if notifyCalls != 0 {
				t.Fatalf("a failed precondition must not signal the daemon: notifyCalls=%d", notifyCalls)
			}
		})
	}
}

func TestHandleDelayProbeReadyTimeoutErrors(t *testing.T) {
	t.Run("engine never starts", func(t *testing.T) {
		setupTestEnv(t)
		writeDelayPrerequisites(t, []string{"com.example.one"})
		clock := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
		notifyCalls := 0
		waitCalls := 0
		measureCalls := 0
		installDelayHooks(t, delayHooks{
			engineRunning: func() bool { return false },
			daemonRunning: func() bool { return true },
			notify:        func() { notifyCalls++ },
			now:           func() time.Time { return clock },
			waitReady: func(timeout time.Duration) bool {
				waitCalls++
				if timeout != probeReadyTimeout {
					t.Errorf("wait timeout=%s, want %s", timeout, probeReadyTimeout)
				}
				return false
			},
			measure: func() (map[string]any, error) {
				measureCalls++
				return nil, nil
			},
		})

		_, err := handleDelay()
		if err == nil {
			t.Fatal("expected readiness error")
		}
		if got := errorCode(err); got != "engine_unavailable" {
			t.Fatalf("error code=%q, want engine_unavailable", got)
		}
		if !strings.Contains(errorMessage(err), "内核未能启动") {
			t.Fatalf("error message=%q", errorMessage(err))
		}
		if waitCalls != 1 || measureCalls != 0 {
			t.Fatalf("waitCalls=%d measureCalls=%d, want 1/0", waitCalls, measureCalls)
		}
		if probeLeaseExists() {
			t.Fatalf("failed probe request should be removed: %q", readProbeLeaseDeadline(t))
		}
		if notifyCalls != 1 {
			t.Fatalf("notifyCalls=%d, want 1", notifyCalls)
		}
	})

	t.Run("engine running but not ready", func(t *testing.T) {
		setupTestEnv(t)
		writeDelayPrerequisites(t, []string{"com.example.one"})
		clock := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)
		engineRunning := false
		notifyCalls := 0
		measureCalls := 0
		installDelayHooks(t, delayHooks{
			engineRunning: func() bool { return engineRunning },
			daemonRunning: func() bool { return true },
			notify:        func() { notifyCalls++ },
			now:           func() time.Time { return clock },
			waitReady: func(time.Duration) bool {
				clock = clock.Add(5 * time.Second)
				engineRunning = true
				return false
			},
			measure: func() (map[string]any, error) {
				measureCalls++
				return nil, nil
			},
		})

		_, err := handleDelay()
		if err == nil {
			t.Fatal("expected readiness error")
		}
		if got := errorCode(err); got != "delay_failed" {
			t.Fatalf("error code=%q, want delay_failed", got)
		}
		if !strings.Contains(errorMessage(err), "尚未就绪") {
			t.Fatalf("error message=%q", errorMessage(err))
		}
		if measureCalls != 0 {
			t.Fatalf("measureCalls=%d, want 0", measureCalls)
		}
		// The engine is running, so the deferred extension still happens.
		if got, want := readProbeLeaseDeadline(t), clock.Add(probeHold).Format(time.RFC3339); got != want {
			t.Fatalf("final lease=%q, want %q", got, want)
		}
		if notifyCalls != 2 {
			t.Fatalf("notifyCalls=%d, want 2", notifyCalls)
		}
	})
}
