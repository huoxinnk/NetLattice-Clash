package main

import (
	"errors"
	"strings"
	"testing"
	"time"
)

// startProbeEngine gives the supervisor a probe lease and ticks it so the
// engine starts without any tracked app. It also asserts the basic invariants
// of a probe session before the test proceeds.
func startProbeEngine(t *testing.T, sup *Supervisor, engine *fakeEngine, prober *fakeProber, clock *fakeClock) {
	t.Helper()
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.ProbeUntil = clock.Now().Add(probeHold)
	if !sup.Tick() {
		t.Fatal("a probe lease should report a start change")
	}
	if engine.starts != 1 || !engine.running {
		t.Fatalf("probe should start the engine: starts=%d running=%v", engine.starts, engine.running)
	}
	if len(sup.TrackedPackages()) != 0 {
		t.Fatalf("probe session tracked=%v, want empty", sup.TrackedPackages())
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("probe session must not arm the shutdown grace: %v", sup.ShutdownAt)
	}
}

func TestProbeLeaseStartsEngineWithoutTrackedAppsAndHoldsUntilExpiry(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	startProbeEngine(t, sup, engine, prober, clock)

	if got := strings.Join(engine.specs[0].Packages, ","); got != "A,B" {
		t.Fatalf("include packages=%q, want A,B", got)
	}
	if engine.specs[0].SelectedProxy != "NodeA" {
		t.Fatalf("selection=%q", engine.specs[0].SelectedProxy)
	}
	if sup.AppliedRev != "rev1" || strings.Join(sup.AppliedApps, ",") != "A,B" {
		t.Fatalf("applied state=%q %v", sup.AppliedRev, sup.AppliedApps)
	}
	if sup.LastError != "" {
		t.Fatalf("LastError=%q", sup.LastError)
	}
	if !hasLog(*logs, "engine started for probe lease") {
		t.Fatalf("missing probe start log: %v", *logs)
	}

	// The lease holds the engine for its whole lifetime without arming the
	// normal 20s shutdown grace.
	clock.Advance(probeHold - time.Second)
	if sup.Tick() {
		t.Fatal("holding a probe lease should not report a change")
	}
	if !engine.running || engine.stops != 0 || engine.starts != 1 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("lease should hold the engine: starts=%d stops=%d running=%v deadline=%v",
			engine.starts, engine.stops, engine.running, sup.ShutdownAt)
	}
	if hasLog(*logs, "keeping engine for 20s shutdown grace") {
		t.Fatalf("probe session entered the shutdown grace early: %v", *logs)
	}

	// At expiry the lease is dropped and the ordinary 20s grace begins.
	clock.Advance(time.Second)
	if !sup.Tick() {
		t.Fatal("probe expiry should report a change")
	}
	if !sup.ProbeUntil.IsZero() {
		t.Fatalf("expired lease not cleared: %v", sup.ProbeUntil)
	}
	if !engine.running || engine.stops != 0 {
		t.Fatalf("expiry must not stop immediately: running=%v stops=%d", engine.running, engine.stops)
	}
	if got, want := sup.ShutdownAt, clock.Now().Add(engineShutdownGrace); !got.Equal(want) {
		t.Fatalf("ShutdownAt=%v, want %v", got, want)
	}
	if !hasLog(*logs, "probe lease expired") || !hasLog(*logs, "keeping engine for 20s shutdown grace") {
		t.Fatalf("missing expiry/grace logs: %v", *logs)
	}

	// The grace still lasts exactly 20s and then stops the engine once.
	clock.Advance(engineShutdownGrace - time.Millisecond)
	sup.Tick()
	if !engine.running || engine.stops != 0 {
		t.Fatalf("engine stopped inside the grace: running=%v stops=%d", engine.running, engine.stops)
	}
	clock.Advance(time.Millisecond)
	sup.Tick()
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop after the grace: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() || sup.AppliedRev != "" || len(sup.AppliedApps) != 0 {
		t.Fatalf("stale state after stop: deadline=%v applied=%q %v", sup.ShutdownAt, sup.AppliedRev, sup.AppliedApps)
	}

	// Idle ticks after the stop must not restart the engine.
	clock.Advance(10 * time.Second)
	sup.Tick()
	if engine.attempts != 1 || engine.starts != 1 || engine.stops != 1 {
		t.Fatalf("idle ticks changed the engine: attempts=%d starts=%d stops=%d",
			engine.attempts, engine.starts, engine.stops)
	}
}

func TestProbeLeaseExtensionKeepsTheSameEngine(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	startProbeEngine(t, sup, engine, prober, clock)

	// The CLI extends an active lease before testing again: the engine must be
	// reused and the new deadline must govern the hold.
	clock.Advance(60 * time.Second)
	sup.ProbeUntil = clock.Now().Add(probeHold)
	if sup.Tick() {
		t.Fatal("extending an active lease should not change engine state")
	}
	if !engine.running || engine.starts != 1 || engine.stops != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("lease extension restarted or stopped the engine: starts=%d stops=%d running=%v deadline=%v",
			engine.starts, engine.stops, engine.running, sup.ShutdownAt)
	}

	clock.Advance(probeHold - time.Second)
	sup.Tick()
	if !engine.running || engine.stops != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("extended lease did not hold: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(time.Second)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("extended lease expiry should enter grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop after the extended lease: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}

func TestProbeLeaseArrivesDuringShutdownGraceCancelsShutdown(t *testing.T) {
	sup, engine, _, clock, logs := enterShutdownGrace(t, []string{"A", "B"})
	if sup.ShutdownAt.IsZero() {
		t.Fatal("setup: shutdown grace not armed")
	}

	// The user clicks "test" 5s into the grace: the lease must cancel the
	// pending stop and keep the already-running engine without a restart.
	clock.Advance(5 * time.Second)
	sup.ProbeUntil = clock.Now().Add(probeHold)
	if !sup.Tick() {
		t.Fatal("cancelling the shutdown grace with a probe lease should report a change")
	}
	if !engine.running || engine.starts != 1 || engine.stops != 0 || engine.attempts != 1 {
		t.Fatalf("probe must reuse the engine: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("shutdown deadline not cancelled: %v", sup.ShutdownAt)
	}
	if len(sup.TrackedPackages()) != 0 {
		t.Fatalf("tracked=%v, want empty", sup.TrackedPackages())
	}
	if !hasLog(*logs, "probe lease arrived during shutdown grace; shutdown cancelled, engine stays running") {
		t.Fatalf("missing probe cancellation log: %v", *logs)
	}

	// The probe lease holds the engine well past the old grace deadline.
	clock.Advance(2 * engineShutdownGrace)
	sup.Tick()
	if !engine.running || engine.stops != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("probe lease did not hold the engine: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}

	// Once the lease expires the normal 20s grace starts, then stops once.
	clock.Advance(probeHold)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("probe expiry should enter grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop after the probe lease and grace: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}

func TestProbeLeaseClearedWhenTrackedAppReturns(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	startProbeEngine(t, sup, engine, prober, clock)

	// Opening a selected app during the probe turns it into a normal app
	// session: the lease is dropped and the running engine is reused.
	clock.Advance(5 * time.Second)
	prober.fg = "A"
	markRunning(prober, "A")
	if !sup.Tick() {
		t.Fatal("tracking an app should clear the probe lease and report a change")
	}
	if !sup.ProbeUntil.IsZero() {
		t.Fatalf("probe lease survived a tracked app: %v", sup.ProbeUntil)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q, want A", got)
	}
	if !engine.running || engine.starts != 1 || engine.stops != 0 {
		t.Fatalf("tracked app must reuse the probe engine: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("tracked app should not arm the shutdown grace: %v", sup.ShutdownAt)
	}
	if !hasLog(*logs, "tracked apps are active; clearing probe lease") {
		t.Fatalf("missing tracked-clears-probe log: %v", *logs)
	}

	// Past the original lease deadline the engine stays because A is tracked.
	clock.Advance(2 * probeHold)
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if !engine.running || engine.stops != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("engine should stay for tracked A: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}

	// A exits: the ordinary 20s grace applies and then stops the engine.
	clock.Advance(time.Second)
	markRunning(prober)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("A exit should enter the 20s grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	if got, want := sup.ShutdownAt, clock.Now().Add(engineShutdownGrace); !got.Equal(want) {
		t.Fatalf("ShutdownAt=%v, want %v", got, want)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop after the normal grace: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}

func TestProbeLeaseRestartsEngineOnConfigOrSelectionChange(t *testing.T) {
	tests := []struct {
		name     string
		mutate   func(sup *Supervisor)
		wantRev  string
		wantApps string
	}{
		{
			name:     "config changed",
			mutate:   func(sup *Supervisor) { sup.ConfigRev = "rev2" },
			wantRev:  "rev2",
			wantApps: "A,B",
		},
		{
			name:     "selected list changed",
			mutate:   func(sup *Supervisor) { sup.Selected = setFromStrings([]string{"A", "C"}) },
			wantRev:  "rev1",
			wantApps: "A,C",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			sup, engine, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
			logs := captureSupervisorLogs(sup)
			startProbeEngine(t, sup, engine, prober, clock)

			// Changing the config or selected list requires a restart because
			// include-package is fixed at TUN creation. The probe session stays
			// active across the restart.
			clock.Advance(time.Second)
			tc.mutate(sup)
			if !sup.Tick() {
				t.Fatal("probe restart should report a change")
			}
			if engine.starts != 2 || engine.stops != 1 || !engine.running {
				t.Fatalf("probe should restart the engine: starts=%d stops=%d running=%v",
					engine.starts, engine.stops, engine.running)
			}
			if engine.specs[1].ConfigRev != tc.wantRev {
				t.Fatalf("restarted rev=%q, want %q", engine.specs[1].ConfigRev, tc.wantRev)
			}
			if got := strings.Join(engine.specs[1].Packages, ","); got != tc.wantApps {
				t.Fatalf("restarted packages=%q, want %q", got, tc.wantApps)
			}
			if sup.ProbeUntil.IsZero() || !sup.ProbeUntil.After(clock.Now()) {
				t.Fatalf("probe lease lost across restart: %v", sup.ProbeUntil)
			}
			if !sup.ShutdownAt.IsZero() {
				t.Fatalf("probe restart must not arm the shutdown grace: %v", sup.ShutdownAt)
			}
			if sup.AppliedRev != tc.wantRev || strings.Join(sup.AppliedApps, ",") != tc.wantApps {
				t.Fatalf("applied state=%q %v", sup.AppliedRev, sup.AppliedApps)
			}
			if !hasLog(*logs, "configuration or selected app list changed; restarting engine") {
				t.Fatalf("missing probe restart log: %v", *logs)
			}

			// The restarted engine is still bound to the original lease.
			clock.Advance(probeHold)
			sup.Tick()
			if !engine.running || engine.stops != 1 || sup.ShutdownAt.IsZero() {
				t.Fatalf("expired probe should enter grace after restart: running=%v stops=%d deadline=%v",
					engine.running, engine.stops, sup.ShutdownAt)
			}
			clock.Advance(engineShutdownGrace)
			sup.Tick()
			if engine.running || engine.stops != 2 || engine.starts != 2 {
				t.Fatalf("engine should stop after the final grace: starts=%d stops=%d running=%v",
					engine.starts, engine.stops, engine.running)
			}
		})
	}
}

func TestProbeLeaseRestartsDeadEngine(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	startProbeEngine(t, sup, engine, prober, clock)

	// The engine crashes while the probe lease is still valid. Unlike an idle
	// session, a valid probe must bring it back.
	clock.Advance(5 * time.Second)
	engine.running = false
	if !sup.Tick() {
		t.Fatal("restarting a dead engine for an active probe should report a change")
	}
	if engine.starts != 2 || engine.attempts != 2 || engine.stops != 0 || !engine.running {
		t.Fatalf("probe should restart the dead engine: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if sup.ProbeUntil.IsZero() {
		t.Fatal("probe lease should survive an engine restart")
	}
	if !sup.ShutdownAt.IsZero() || sup.AppliedRev != "rev1" {
		t.Fatalf("bad state after restart: deadline=%v applied=%q", sup.ShutdownAt, sup.AppliedRev)
	}
	if !hasLog(*logs, "engine started for probe lease") {
		t.Fatalf("missing probe restart log: %v", *logs)
	}
}

func TestProbeLeaseInvalidConfigStopsEngineAndClearsLease(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	startProbeEngine(t, sup, engine, prober, clock)

	clock.Advance(time.Second)
	sup.ConfigRev = ""
	if !sup.Tick() {
		t.Fatal("clearing an unserviceable probe should report a change")
	}
	if !sup.ProbeUntil.IsZero() {
		t.Fatalf("probe lease kept without a config: %v", sup.ProbeUntil)
	}
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop without a config: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
	if !strings.Contains(sup.LastError, "尚未导入") {
		t.Fatalf("LastError=%q, want missing-config error", sup.LastError)
	}
	if !sup.ShutdownAt.IsZero() || sup.AppliedRev != "" || len(sup.AppliedApps) != 0 {
		t.Fatalf("stale state after invalid probe: deadline=%v applied=%q %v",
			sup.ShutdownAt, sup.AppliedRev, sup.AppliedApps)
	}
	if !hasLog(*logs, "probe lease cleared: runtime config unavailable") ||
		!hasLog(*logs, "runtime config unavailable; engine stopped") {
		t.Fatalf("missing invalid-config logs: %v", *logs)
	}

	// The failed probe must not retry starting forever.
	clock.Advance(30 * time.Second)
	sup.Tick()
	if engine.attempts != 1 || engine.starts != 1 || engine.stops != 1 {
		t.Fatalf("invalid probe retried: attempts=%d starts=%d stops=%d",
			engine.attempts, engine.starts, engine.stops)
	}

	// A probe requested without any config and without a running engine must
	// never start one.
	sup2, engine2, prober2, clock2 := testSupervisor([]string{"A"}, "", "NodeA")
	prober2.fg = "com.android.launcher"
	markRunning(prober2)
	sup2.ProbeUntil = clock2.Now().Add(probeHold)
	if !sup2.Tick() {
		t.Fatal("clearing an unserviceable probe without config should report a change")
	}
	if engine2.attempts != 0 || engine2.running || !sup2.ProbeUntil.IsZero() {
		t.Fatalf("probe without config started an engine: attempts=%d running=%v lease=%v",
			engine2.attempts, engine2.running, sup2.ProbeUntil)
	}
	if !strings.Contains(sup2.LastError, "尚未导入") {
		t.Fatalf("LastError=%q, want missing-config error", sup2.LastError)
	}
}

func TestProbeLeaseInvalidSelectionStopsEngineAndClearsLease(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	startProbeEngine(t, sup, engine, prober, clock)

	clock.Advance(time.Second)
	sup.Selected = map[string]bool{}
	if !sup.Tick() {
		t.Fatal("clearing an unserviceable probe should report a change")
	}
	if !sup.ProbeUntil.IsZero() {
		t.Fatalf("probe lease kept without selected apps: %v", sup.ProbeUntil)
	}
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop without selected apps: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
	if !strings.Contains(sup.LastError, "尚未选择任何应用") {
		t.Fatalf("LastError=%q, want no-selected-apps error", sup.LastError)
	}
	if !sup.ShutdownAt.IsZero() || sup.AppliedRev != "" || len(sup.AppliedApps) != 0 {
		t.Fatalf("stale state after invalid probe: deadline=%v applied=%q %v",
			sup.ShutdownAt, sup.AppliedRev, sup.AppliedApps)
	}
	if !hasLog(*logs, "probe lease cleared: no selected apps") ||
		!hasLog(*logs, "configuration or selected app list changed with no tracked apps; engine stopped immediately") {
		t.Fatalf("missing invalid-selection logs: %v", *logs)
	}

	clock.Advance(30 * time.Second)
	sup.Tick()
	if engine.attempts != 1 || engine.starts != 1 || engine.stops != 1 {
		t.Fatalf("invalid probe retried: attempts=%d starts=%d stops=%d",
			engine.attempts, engine.starts, engine.stops)
	}

	// A probe with an empty selection and no running engine must never start.
	sup2, engine2, prober2, clock2 := testSupervisor(nil, "rev1", "NodeA")
	prober2.fg = "com.android.launcher"
	markRunning(prober2)
	sup2.ProbeUntil = clock2.Now().Add(probeHold)
	if !sup2.Tick() {
		t.Fatal("clearing a probe with no selected apps should report a change")
	}
	if engine2.attempts != 0 || engine2.running || !sup2.ProbeUntil.IsZero() {
		t.Fatalf("probe without selected apps started an engine: attempts=%d running=%v lease=%v",
			engine2.attempts, engine2.running, sup2.ProbeUntil)
	}
	if !strings.Contains(sup2.LastError, "尚未选择任何应用") {
		t.Fatalf("LastError=%q, want no-selected-apps error", sup2.LastError)
	}
}

func TestProbeLeaseStartFailureClearsLeaseAndDoesNotRetry(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	engine.failStart = errors.New("boom")
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.ProbeUntil = clock.Now().Add(probeHold)

	if !sup.Tick() {
		t.Fatal("clearing a failed probe lease should report a change")
	}
	if engine.attempts != 1 || engine.running || engine.starts != 0 {
		t.Fatalf("start failure state wrong: attempts=%d starts=%d running=%v",
			engine.attempts, engine.starts, engine.running)
	}
	if !sup.ProbeUntil.IsZero() {
		t.Fatalf("probe lease survived a start failure: %v", sup.ProbeUntil)
	}
	if !strings.Contains(sup.LastError, "启动 Mihomo 失败") || !strings.Contains(sup.LastError, "boom") {
		t.Fatalf("LastError=%q", sup.LastError)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("failed probe must not arm the shutdown grace: %v", sup.ShutdownAt)
	}
	if !hasLog(*logs, "probe lease cleared after engine start failure") {
		t.Fatalf("missing failed-probe log: %v", *logs)
	}

	// Nothing retries the start: no backoff loop and no lease resurrection.
	clock.Advance(30 * time.Second)
	sup.Tick()
	clock.Advance(probeHold)
	sup.Tick()
	if engine.attempts != 1 || engine.starts != 0 || engine.stops != 0 {
		t.Fatalf("failed probe retried: attempts=%d starts=%d stops=%d",
			engine.attempts, engine.starts, engine.stops)
	}

	// A fresh lease can start the engine again and the old error is cleared.
	engine.failStart = nil
	sup.ProbeUntil = clock.Now().Add(probeHold)
	if !sup.Tick() {
		t.Fatal("a fresh probe should start the engine and report a change")
	}
	if engine.attempts != 2 || engine.starts != 1 || !engine.running {
		t.Fatalf("fresh probe did not start: attempts=%d starts=%d running=%v",
			engine.attempts, engine.starts, engine.running)
	}
	if sup.LastError != "" {
		t.Fatalf("LastError=%q, want cleared after a successful probe start", sup.LastError)
	}
}

// probeFailingEngine leaves the engine "running" even though Start reports an
// error, to exercise the defensive stop in the failed-probe path.
type probeFailingEngine struct {
	fakeEngine
	runningOnFail bool
}

func (e *probeFailingEngine) Start(spec EngineSpec) (EngineStartResult, error) {
	e.attempts++
	if e.runningOnFail {
		e.running = true
	}
	return EngineStartResult{}, errors.New("boom")
}

func TestProbeStartFailureStopsEngineLeftRunning(t *testing.T) {
	tests := []struct {
		name      string
		failStop  error
		wantStop  int
		wantError string
	}{
		{name: "stop succeeds", wantStop: 1, wantError: "启动 Mihomo 失败"},
		{name: "stop fails", failStop: errors.New("stop failed"), wantStop: 1, wantError: "停止失败"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			engine := &probeFailingEngine{runningOnFail: true}
			engine.failStop = tc.failStop
			prober := &fakeProber{running: map[string]bool{}}
			clock := &fakeClock{t: time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)}
			sup := newSupervisor(engine, prober)
			sup.Selected = setFromStrings([]string{"A"})
			sup.ConfigRev = "rev1"
			sup.SelectedProxy = "NodeA"
			sup.Now = clock.Now
			prober.fg = "com.android.launcher"
			markRunning(prober)
			sup.ProbeUntil = clock.Now().Add(probeHold)

			sup.Tick()
			if engine.stops != tc.wantStop {
				t.Fatalf("stops=%d, want %d", engine.stops, tc.wantStop)
			}
			if !sup.ProbeUntil.IsZero() {
				t.Fatalf("probe lease survived a failed start: %v", sup.ProbeUntil)
			}
			if !strings.Contains(sup.LastError, tc.wantError) {
				t.Fatalf("LastError=%q, want %q", sup.LastError, tc.wantError)
			}
			if tc.failStop == nil {
				if engine.running {
					t.Fatal("failed probe left the engine running")
				}
				return
			}

			// Stop failed: the engine is still running and the next tick retries
			// the stop through the mismatch path without restarting the probe.
			if !engine.running || sup.AppliedRev != "" {
				t.Fatalf("failed stop state wrong: running=%v applied=%q", engine.running, sup.AppliedRev)
			}
			engine.failStop = nil
			clock.Advance(time.Second)
			sup.Tick()
			if engine.running || engine.stops != 2 {
				t.Fatalf("stop retry failed: running=%v stops=%d", engine.running, engine.stops)
			}
			if engine.attempts != 1 {
				t.Fatalf("failed probe retried Start: attempts=%d", engine.attempts)
			}
		})
	}
}

func TestProbeAfterFailedStopKeepsEngine(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	startProbeEngine(t, sup, engine, prober, clock)

	// Lease expiry enters the grace; the deadline then expires while Stop fails.
	clock.Advance(probeHold)
	sup.Tick()
	if sup.ShutdownAt.IsZero() {
		t.Fatal("probe expiry should arm the shutdown grace")
	}
	engine.failStop = errors.New("stop failed")
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if !engine.running || engine.stops != 1 || sup.ShutdownAt.IsZero() {
		t.Fatalf("failed stop should keep the engine and deadline: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	if !strings.Contains(sup.LastError, "停止 Mihomo 失败") {
		t.Fatalf("LastError=%q", sup.LastError)
	}

	// A new probe during the pending stop retry cancels the stop and reuses the
	// still-running engine.
	engine.failStop = nil
	clock.Advance(time.Second)
	sup.ProbeUntil = clock.Now().Add(probeHold)
	if !sup.Tick() {
		t.Fatal("a probe after a failed stop should report a change")
	}
	if !engine.running || engine.starts != 1 || engine.stops != 1 {
		t.Fatalf("probe should reuse the engine and cancel the stop: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("pending shutdown not cancelled: %v", sup.ShutdownAt)
	}
	if !hasLog(*logs, "probe lease arrived during shutdown grace; shutdown cancelled, engine stays running") {
		t.Fatalf("missing probe cancellation log: %v", *logs)
	}

	// Once the new lease expires the normal grace and stop still work.
	clock.Advance(probeHold)
	sup.Tick()
	if !engine.running || engine.stops != 1 || sup.ShutdownAt.IsZero() {
		t.Fatalf("probe expiry should enter grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 2 || engine.starts != 1 {
		t.Fatalf("engine should stop cleanly after the new probe: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}
