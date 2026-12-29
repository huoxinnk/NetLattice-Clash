package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestAutoStatusForReportsShutdownGrace(t *testing.T) {
	sup, _, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()

	// A exits: the grace turns pending with an RFC3339 deadline in the Auto
	// block shared by the daemon snapshot and the CLI live overlay.
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.Tick()
	deadline := clock.Now().Add(engineShutdownGrace)
	if got, want := sup.ShutdownAt, deadline; !got.Equal(want) {
		t.Fatalf("ShutdownAt=%v, want %v", got, want)
	}

	auto := autoStatusFor(sup, 2)
	if !auto.ShutdownPending {
		t.Fatal("shutdown_pending should be true during the grace")
	}
	if auto.ShutdownAt != formatTime(deadline) {
		t.Fatalf("shutdown_at=%q, want %q", auto.ShutdownAt, formatTime(deadline))
	}
	if auto.ForegroundPackage != "com.android.launcher" || auto.SelectedCount != 2 {
		t.Fatalf("auto fields wrong: %+v", auto)
	}
	if auto.Tracked == nil || len(auto.Tracked) != 0 {
		t.Fatalf("tracked=%v, want empty non-nil slice", auto.Tracked)
	}
	if auto.PollIdleMs != int(pollIdle/time.Millisecond) || auto.PollActiveMs != int(pollActive/time.Millisecond) {
		t.Fatalf("poll fields wrong: %+v", auto)
	}

	raw, err := json.Marshal(auto)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"shutdown_pending":true`) ||
		!strings.Contains(string(raw), `"shutdown_at":"`+formatTime(deadline)+`"`) {
		t.Fatalf("JSON contract wrong: %s", raw)
	}

	// Reopening a selected app cancels the grace: both fields must clear.
	clock.Advance(time.Second)
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	auto = autoStatusFor(sup, 2)
	if auto.ShutdownPending || auto.ShutdownAt != "" {
		t.Fatalf("cancelled grace still reported: pending=%v at=%q", auto.ShutdownPending, auto.ShutdownAt)
	}
	if got := strings.Join(auto.Tracked, ","); got != "A" {
		t.Fatalf("tracked=%q, want A", got)
	}
	raw, err = json.Marshal(auto)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"shutdown_pending":false`) ||
		!strings.Contains(string(raw), `"shutdown_at":""`) {
		t.Fatalf("cleared JSON contract wrong: %s", raw)
	}
}

func TestStatusClearsStaleShutdownGraceWhenInactive(t *testing.T) {
	setupTestEnv(t)
	stale := `{"daemon":{"running":true,"pid":4242},"engine":{"running":true},"auto":{"tracked":["com.example.one"],"shutdown_pending":true,"shutdown_at":"2026-12-29T04:00:21Z"}}`
	if err := os.WriteFile(paths.StatusFile, []byte(stale), 0o600); err != nil {
		t.Fatal(err)
	}

	status, err := buildStatusForCLI()
	if err != nil {
		t.Fatal(err)
	}
	if status.Daemon.Running {
		t.Fatal("test platform has no daemon; daemon.running should be false")
	}
	if status.Engine.Running {
		t.Fatal("test platform has no engine; engine.running should be false")
	}
	if status.Auto.ShutdownPending || status.Auto.ShutdownAt != "" {
		t.Fatalf("stale shutdown grace leaked into live status: pending=%v at=%q",
			status.Auto.ShutdownPending, status.Auto.ShutdownAt)
	}
	raw, err := json.Marshal(status)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"shutdown_pending":true`) || strings.Contains(string(raw), "2026-12-29T04:00:21Z") {
		t.Fatalf("stale shutdown grace leaked into JSON: %s", raw)
	}
	// The contract fields are always present, even when no shutdown is pending.
	if !strings.Contains(string(raw), `"shutdown_pending":false`) || !strings.Contains(string(raw), `"shutdown_at":""`) {
		t.Fatalf("shutdown fields missing from status JSON: %s", raw)
	}
}

func TestAutoStatusForReportsProbeLease(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.ProbeUntil = clock.Now().Add(probeHold)
	sup.Tick()
	if !engine.running {
		t.Fatal("probe lease should have started the engine")
	}
	deadline := sup.ProbeUntil

	auto := autoStatusFor(sup, 2)
	if !auto.ProbeActive {
		t.Fatal("probe_active should be true while the lease is valid")
	}
	if auto.ProbeUntil != formatTime(deadline) {
		t.Fatalf("probe_until=%q, want %q", auto.ProbeUntil, formatTime(deadline))
	}
	if auto.ShutdownPending || auto.ShutdownAt != "" {
		t.Fatalf("probe session must not report shutdown grace: pending=%v at=%q",
			auto.ShutdownPending, auto.ShutdownAt)
	}
	if auto.Tracked == nil || len(auto.Tracked) != 0 {
		t.Fatalf("tracked=%v, want empty non-nil slice", auto.Tracked)
	}
	raw, err := json.Marshal(auto)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"probe_active":true`) ||
		!strings.Contains(string(raw), `"probe_until":"`+formatTime(deadline)+`"`) {
		t.Fatalf("probe JSON contract wrong: %s", raw)
	}

	// When the lease expires the probe fields clear and the normal grace starts.
	clock.Advance(probeHold)
	sup.Tick()
	auto = autoStatusFor(sup, 2)
	if auto.ProbeActive || auto.ProbeUntil != "" {
		t.Fatalf("expired probe still reported: active=%v until=%q", auto.ProbeActive, auto.ProbeUntil)
	}
	if !auto.ShutdownPending || auto.ShutdownAt == "" {
		t.Fatalf("expired probe should enter shutdown grace: pending=%v at=%q",
			auto.ShutdownPending, auto.ShutdownAt)
	}
	raw, err = json.Marshal(auto)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"probe_active":false`) ||
		!strings.Contains(string(raw), `"probe_until":""`) {
		t.Fatalf("cleared probe JSON contract wrong: %s", raw)
	}
}

func TestAutoStatusProbeInactiveWhileAppTracked(t *testing.T) {
	sup, _, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	// A lease written while an app session is active must not turn it into a
	// probe session; the next Tick clears it as tracked apps take precedence.
	sup.ProbeUntil = clock.Now().Add(probeHold)
	auto := autoStatusFor(sup, 2)
	if auto.ProbeActive {
		t.Fatalf("probe_active should be false while an app is tracked: %+v", auto)
	}
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	sup.Tick()
	if !sup.ProbeUntil.IsZero() {
		t.Fatalf("tracked app did not clear the probe lease: %v", sup.ProbeUntil)
	}
	auto = autoStatusFor(sup, 2)
	if auto.ProbeActive || auto.ProbeUntil != "" {
		t.Fatalf("cleared probe still reported: active=%v until=%q", auto.ProbeActive, auto.ProbeUntil)
	}
}

func TestStatusClearsStaleProbeLeaseWhenInactive(t *testing.T) {
	setupTestEnv(t)
	stale := `{"daemon":{"running":true,"pid":4242},"engine":{"running":true},"auto":{"tracked":[],"probe_active":true,"probe_until":"2026-12-29T04:02:00Z"}}`
	if err := os.WriteFile(paths.StatusFile, []byte(stale), 0o600); err != nil {
		t.Fatal(err)
	}

	status, err := buildStatusForCLI()
	if err != nil {
		t.Fatal(err)
	}
	if status.Daemon.Running {
		t.Fatal("test platform has no daemon; daemon.running should be false")
	}
	if status.Engine.Running {
		t.Fatal("test platform has no engine; engine.running should be false")
	}
	if status.Auto.ProbeActive || status.Auto.ProbeUntil != "" {
		t.Fatalf("stale probe lease leaked into live status: active=%v until=%q",
			status.Auto.ProbeActive, status.Auto.ProbeUntil)
	}
	raw, err := json.Marshal(status)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"probe_active":true`) || strings.Contains(string(raw), "2026-12-29T04:02:00Z") {
		t.Fatalf("stale probe lease leaked into JSON: %s", raw)
	}
	// The contract fields are always present, even when no probe is active.
	if !strings.Contains(string(raw), `"probe_active":false`) || !strings.Contains(string(raw), `"probe_until":""`) {
		t.Fatalf("probe fields missing from status JSON: %s", raw)
	}
}
