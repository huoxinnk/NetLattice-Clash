//go:build !windows

package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestDaemonApplyProbeRequestExtendsLease(t *testing.T) {
	setupTestEnv(t)
	sup := newSupervisor(&fakeEngine{}, &fakeProber{running: map[string]bool{}})
	d := &daemonState{sup: sup}
	now := time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)

	// A valid request sets the lease and is consumed exactly once.
	until := now.Add(probeHold)
	if err := writeProbeLease(until); err != nil {
		t.Fatal(err)
	}
	d.applyProbeRequest(now)
	if !sup.ProbeUntil.Equal(until) {
		t.Fatalf("ProbeUntil=%v, want %v", sup.ProbeUntil, until)
	}
	if _, err := os.Stat(paths.ProbeRequest); !os.IsNotExist(err) {
		t.Fatalf("probe request was not consumed: %v", err)
	}

	// A shorter request must not shorten an existing lease.
	later := until.Add(30 * time.Second)
	sup.ProbeUntil = later
	if err := writeProbeLease(now.Add(30 * time.Second)); err != nil {
		t.Fatal(err)
	}
	d.applyProbeRequest(now)
	if !sup.ProbeUntil.Equal(later) {
		t.Fatalf("shorter request shortened the lease: %v, want %v", sup.ProbeUntil, later)
	}

	// Expired and malformed requests are deleted and ignored.
	for _, content := range []string{
		now.Add(-time.Second).Format(time.RFC3339) + "\n",
		"not-a-time\n",
		"",
	} {
		if err := os.WriteFile(paths.ProbeRequest, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		d.applyProbeRequest(now)
		if !sup.ProbeUntil.Equal(later) {
			t.Fatalf("invalid request %q changed the lease: %v", content, sup.ProbeUntil)
		}
		if _, err := os.Stat(paths.ProbeRequest); !os.IsNotExist(err) {
			t.Fatalf("invalid request %q was not removed: %v", content, err)
		}
	}

	// A far-future request is clamped to now+probeMaxLease.
	sup.ProbeUntil = time.Time{}
	if err := writeProbeLease(now.Add(24 * time.Hour)); err != nil {
		t.Fatal(err)
	}
	d.applyProbeRequest(now)
	if got, want := sup.ProbeUntil, now.Add(probeMaxLease); !got.Equal(want) {
		t.Fatalf("clamped ProbeUntil=%v, want %v", got, want)
	}
}

func TestDaemonTickConsumesProbeRequestBeforeSupervisorTick(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	settings := defaultSettings()
	settings.SelectedPackages = []string{"com.example.one"}
	settings.SelectedProxy = "♻️ 自动选择"
	if err := saveSettings(settings); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths.BaseFile, base, 0o600); err != nil {
		t.Fatal(err)
	}

	engine := &fakeEngine{}
	sup := newSupervisor(engine, &fakeProber{running: map[string]bool{}})
	now := time.Now()
	d := &daemonState{
		eng:       newMihomoEngine(),
		sup:       sup,
		settings:  settings,
		prober:    &fakeProber{running: map[string]bool{}},
		startedAt: now,
		heartbeat: now,
	}
	until := now.Add(probeHold).UTC().Truncate(time.Second)
	if err := writeProbeLease(until); err != nil {
		t.Fatal(err)
	}

	// tick must consume the request before the supervisor runs, so the probe
	// lease is accepted and starts the engine with no tracked apps.
	d.tick()
	if _, err := os.Stat(paths.ProbeRequest); !os.IsNotExist(err) {
		t.Fatalf("tick did not consume the probe request: %v", err)
	}
	if !sup.ProbeUntil.Equal(until) {
		t.Fatalf("tick did not apply the lease: %v, want %v", sup.ProbeUntil, until)
	}
	if engine.starts != 1 || !engine.running || engine.attempts != 1 {
		t.Fatalf("probe tick should start the engine: attempts=%d starts=%d running=%v",
			engine.attempts, engine.starts, engine.running)
	}
	if got := strings.Join(engine.specs[0].Packages, ","); got != "com.example.one" {
		t.Fatalf("probe include packages=%q, want com.example.one", got)
	}
	if len(sup.TrackedPackages()) != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("probe session state wrong: tracked=%v deadline=%v", sup.TrackedPackages(), sup.ShutdownAt)
	}

	// The published snapshot carries the probe fields for the WebUI.
	raw, err := os.ReadFile(paths.StatusFile)
	if err != nil {
		t.Fatalf("read status: %v", err)
	}
	var status StatusData
	if err := json.Unmarshal(raw, &status); err != nil {
		t.Fatalf("parse status: %v", err)
	}
	if !status.Auto.ProbeActive {
		t.Fatalf("status auto.probe_active=false, want true (auto=%+v)", status.Auto)
	}
	if status.Auto.ProbeUntil != formatTime(until) {
		t.Fatalf("status auto.probe_until=%q, want %q", status.Auto.ProbeUntil, formatTime(until))
	}
	if !strings.Contains(string(raw), `"probe_active":true`) ||
		!strings.Contains(string(raw), `"probe_until":"`+formatTime(until)+`"`) {
		t.Fatalf("status JSON missing probe fields: %s", raw)
	}
}

func TestDaemonTickProbeDuringGraceCancelsShutdownBeforeSupervisorTick(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	settings := defaultSettings()
	settings.SelectedPackages = []string{"com.example.one"}
	settings.SelectedProxy = "NodeA"
	if err := saveSettings(settings); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths.BaseFile, base, 0o600); err != nil {
		t.Fatal(err)
	}
	// Current runtime/secret files make rebuildFromDisk(false) return early so
	// the prepared supervisor state is not rebuilt for this test.
	if err := os.WriteFile(paths.RuntimeConfig, []byte("runtime: test\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths.SecretFile, []byte("test-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	engine := &fakeEngine{running: true}
	sup := newSupervisor(engine, &fakeProber{running: map[string]bool{}})
	logs := captureSupervisorLogs(sup)
	now := time.Now()
	sup.ConfigRev = "rev1"
	sup.AppliedRev = "rev1"
	sup.AppliedApps = []string{"com.example.one"}
	sup.Selected = setFromStrings([]string{"com.example.one"})
	sup.SelectedProxy = settings.SelectedProxy
	sup.ShutdownAt = now.Add(engineShutdownGrace)

	d := &daemonState{
		eng:       newMihomoEngine(),
		sup:       sup,
		settings:  settings,
		prober:    &fakeProber{running: map[string]bool{}},
		startedAt: now,
		heartbeat: now,
		baseFP:    fileFingerprint(paths.BaseFile),
		selFP:     selectedFingerprint(settings.SelectedPackages),
	}
	until := now.Add(probeHold).UTC().Truncate(time.Second)
	if err := writeProbeLease(until); err != nil {
		t.Fatal(err)
	}

	// tick must apply the request before the supervisor runs, so the 20s grace
	// is cancelled in the same tick and the running engine is not stopped.
	d.tick()
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("probe request during grace did not cancel shutdown: %v", sup.ShutdownAt)
	}
	if !sup.ProbeUntil.Equal(until) {
		t.Fatalf("ProbeUntil=%v, want %v", sup.ProbeUntil, until)
	}
	if !engine.running || engine.starts != 0 || engine.stops != 0 || engine.attempts != 0 {
		t.Fatalf("grace probe must keep the running engine: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !hasLog(*logs, "probe lease arrived during shutdown grace; shutdown cancelled, engine stays running") {
		t.Fatalf("missing probe cancellation log: %v", *logs)
	}

	raw, err := os.ReadFile(paths.StatusFile)
	if err != nil {
		t.Fatalf("read status: %v", err)
	}
	var status StatusData
	if err := json.Unmarshal(raw, &status); err != nil {
		t.Fatalf("parse status: %v", err)
	}
	if !status.Auto.ProbeActive || status.Auto.ShutdownPending {
		t.Fatalf("status auto wrong: %+v", status.Auto)
	}
	if status.Auto.ProbeUntil != formatTime(until) {
		t.Fatalf("status probe_until=%q, want %q", status.Auto.ProbeUntil, formatTime(until))
	}
}

func TestDaemonPersistedStateDoesNotIncludeProbeLease(t *testing.T) {
	setupTestEnv(t)
	sup := newSupervisor(newMihomoEngine(), &fakeProber{running: map[string]bool{}})
	sup.ConfigRev = "rev1"
	sup.AppliedRev = "rev1"
	sup.Selected = setFromStrings([]string{"com.example.one"})
	sup.AppliedApps = []string{"com.example.one"}
	sup.ProbeUntil = time.Now().Add(probeHold)
	now := time.Now()
	d := &daemonState{
		eng:       newMihomoEngine(),
		sup:       sup,
		settings:  defaultSettings(),
		startedAt: now,
		heartbeat: now,
	}
	d.persistState()

	raw, err := os.ReadFile(paths.StateFile)
	if err != nil {
		t.Fatalf("read persisted state: %v", err)
	}
	if strings.Contains(string(raw), "probe") {
		t.Fatalf("persisted state leaked the probe lease: %s", raw)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatalf("parse persisted state: %v", err)
	}
	for _, key := range []string{"probe_until", "probe_active"} {
		if _, ok := fields[key]; ok {
			t.Fatalf("persisted state has unexpected probe field %q: %s", key, raw)
		}
	}

	// A restarted daemon builds a fresh supervisor and must not adopt the old
	// lease; a new speed test is required to hold the engine again.
	restarted := newSupervisor(newMihomoEngine(), &fakeProber{running: map[string]bool{}})
	if !restarted.ProbeUntil.IsZero() {
		t.Fatalf("restarted supervisor adopted a probe lease: %v", restarted.ProbeUntil)
	}
	restarted.Selected = setFromStrings([]string{"com.example.one"})
	restarted.ConfigRev = "rev1"
	if restarted.probeLeaseActive(now) {
		t.Fatal("restarted supervisor reported an active probe lease")
	}
}
