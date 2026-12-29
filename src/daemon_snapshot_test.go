//go:build !windows

package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// TestDaemonSnapshotPublishesShutdownGrace exercises the Android/Linux daemon
// status writer directly. daemonState only exists in the daemon build; the
// platform-independent Auto block builder is covered by status_test.go.
func TestDaemonSnapshotPublishesShutdownGrace(t *testing.T) {
	setupTestEnv(t)
	engine := newMihomoEngine()
	prober := &fakeProber{running: map[string]bool{}}
	clock := &fakeClock{t: time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)}
	sup := newSupervisor(engine, prober)
	sup.Now = clock.Now
	sup.Selected = setFromStrings([]string{"A", "B"})
	sup.ConfigRev = "rev1"
	sup.SelectedProxy = "NodeA"
	settings := defaultSettings()
	settings.SelectedPackages = []string{"A", "B"}

	// Put the supervisor in the state a Tick reaches right after the last
	// tracked app exits: empty tracked, applied state kept, 20s deadline armed.
	sup.LastForeground = "com.android.launcher"
	sup.AppliedRev = "rev1"
	sup.AppliedApps = []string{"A", "B"}
	sup.LastChangeAt = clock.Now()
	sup.ShutdownAt = clock.Now().Add(engineShutdownGrace)

	d := &daemonState{
		eng:       engine,
		sup:       sup,
		settings:  settings,
		prober:    prober,
		startedAt: clock.Now(),
		heartbeat: clock.Now(),
	}
	got := d.snapshot()
	if !got.Auto.ShutdownPending {
		t.Fatal("snapshot should report shutdown_pending")
	}
	if got.Auto.ShutdownAt != formatTime(sup.ShutdownAt) {
		t.Fatalf("snapshot shutdown_at=%q, want %q", got.Auto.ShutdownAt, formatTime(sup.ShutdownAt))
	}
	if got.Auto.SelectedCount != 2 || got.Auto.ForegroundPackage != "com.android.launcher" {
		t.Fatalf("snapshot auto fields wrong: %+v", got.Auto)
	}
	if got.Auto.Tracked == nil || len(got.Auto.Tracked) != 0 {
		t.Fatalf("snapshot tracked=%v, want empty", got.Auto.Tracked)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"shutdown_pending":true`) ||
		!strings.Contains(string(raw), `"shutdown_at":"`+formatTime(sup.ShutdownAt)+`"`) {
		t.Fatalf("snapshot JSON missing shutdown grace: %s", raw)
	}

	// After the grace is cancelled or the engine stops, both fields clear.
	sup.ShutdownAt = time.Time{}
	got = d.snapshot()
	if got.Auto.ShutdownPending || got.Auto.ShutdownAt != "" {
		t.Fatalf("snapshot kept stale grace: pending=%v at=%q", got.Auto.ShutdownPending, got.Auto.ShutdownAt)
	}
	raw, err = json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"shutdown_pending":false`) ||
		!strings.Contains(string(raw), `"shutdown_at":""`) {
		t.Fatalf("snapshot JSON kept stale grace: %s", raw)
	}
}
