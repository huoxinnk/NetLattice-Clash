package main

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func captureSupervisorLogs(sup *Supervisor) *[]string {
	logs := &[]string{}
	sup.Logf = func(format string, args ...any) {
		*logs = append(*logs, fmt.Sprintf(format, args...))
	}
	return logs
}

func hasLog(logs []string, part string) bool {
	for _, line := range logs {
		if strings.Contains(line, part) {
			return true
		}
	}
	return false
}

// enterShutdownGrace opens A and then lets its process exit so the supervisor
// is waiting in the 20s engine shutdown grace with a matching running engine.
func enterShutdownGrace(t *testing.T, selected []string) (*Supervisor, *fakeEngine, *fakeProber, *fakeClock, *[]string) {
	t.Helper()
	sup, engine, prober, clock := testSupervisor(selected, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	if engine.starts != 1 || !engine.running {
		t.Fatalf("setup: engine did not start: starts=%d running=%v", engine.starts, engine.running)
	}
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("setup: not in shutdown grace: running=%v stops=%d deadline=%v", engine.running, engine.stops, sup.ShutdownAt)
	}
	return sup, engine, prober, clock, logs
}

func TestShutdownGraceKeepsEngineUntilDeadline(t *testing.T) {
	sup, engine, _, clock, logs := enterShutdownGrace(t, []string{"A", "B"})

	if got, want := sup.ShutdownAt, clock.Now().Add(engineShutdownGrace); !got.Equal(want) {
		t.Fatalf("ShutdownAt=%v, want %v", got, want)
	}
	if len(sup.TrackedPackages()) != 0 {
		t.Fatalf("tracked=%v, want empty", sup.TrackedPackages())
	}
	// The applied state must be retained while the running engine is kept.
	if sup.AppliedRev != "rev1" || strings.Join(sup.AppliedApps, ",") != "A,B" {
		t.Fatalf("applied state must stay during grace: %q %v", sup.AppliedRev, sup.AppliedApps)
	}
	if !hasLog(*logs, "keeping engine for 20s shutdown grace") {
		t.Fatalf("missing grace-entry log: %v", *logs)
	}

	// 19.999s later the deadline has not passed: keep waiting, keep the engine.
	clock.Advance(engineShutdownGrace - time.Millisecond)
	if sup.Tick() {
		t.Fatal("waiting inside the grace should not report a change")
	}
	if !engine.running || engine.stops != 0 || engine.starts != 1 {
		t.Fatalf("engine changed inside grace: starts=%d stops=%d running=%v", engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.Equal(clock.Now().Add(time.Millisecond)) {
		t.Fatalf("deadline moved while waiting: %v", sup.ShutdownAt)
	}

	// Exactly at the deadline: stop once and clear all applied state.
	clock.Advance(time.Millisecond)
	if !sup.Tick() {
		t.Fatal("expiry stop should report a change")
	}
	if engine.running || engine.stops != 1 || engine.starts != 1 || engine.attempts != 1 {
		t.Fatalf("engine should stop at the deadline: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline not cleared: %v", sup.ShutdownAt)
	}
	if sup.AppliedRev != "" || len(sup.AppliedApps) != 0 {
		t.Fatalf("applied state not cleared: %q %v", sup.AppliedRev, sup.AppliedApps)
	}
	if !hasLog(*logs, "engine shutdown grace expired; engine stopped") {
		t.Fatalf("missing expiry log: %v", *logs)
	}

	// Further idle ticks must not start, stop or re-arm the grace.
	clock.Advance(10 * time.Second)
	sup.Tick()
	if engine.attempts != 1 || engine.starts != 1 || engine.stops != 1 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("idle tick changed state: attempts=%d starts=%d stops=%d deadline=%v",
			engine.attempts, engine.starts, engine.stops, sup.ShutdownAt)
	}
}

func TestShutdownGraceCancelledByReturningSelectedApp(t *testing.T) {
	sup, engine, prober, clock, logs := enterShutdownGrace(t, []string{"A", "B"})
	firstDeadline := sup.ShutdownAt

	// Reopen A 5s into the grace: cancel the deadline and keep the engine.
	clock.Advance(5 * time.Second)
	prober.fg = "A"
	markRunning(prober, "A")
	if !sup.Tick() {
		t.Fatal("cancelling the shutdown grace should report a change")
	}
	if !engine.running || engine.starts != 1 || engine.stops != 0 || engine.attempts != 1 {
		t.Fatalf("returning app must keep the running engine without restart: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline not cancelled: %v", sup.ShutdownAt)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q, want A", got)
	}
	if !hasLog(*logs, "shutdown cancelled") {
		t.Fatalf("missing cancellation log: %v", *logs)
	}

	// Stay alive well past the original 20s deadline while A remains tracked.
	clock.Advance(2 * engineShutdownGrace)
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if !engine.running || engine.stops != 0 || engine.starts != 1 {
		t.Fatalf("engine must stay while the reopened app is tracked: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline re-armed while app is tracked: %v", sup.ShutdownAt)
	}

	// Exiting again starts a fresh 20s grace from the new exit, not the old one.
	clock.Advance(time.Second)
	markRunning(prober)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("second exit should enter a fresh grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	if got, want := sup.ShutdownAt, clock.Now().Add(engineShutdownGrace); !got.Equal(want) {
		t.Fatalf("fresh ShutdownAt=%v, want %v (old deadline was %v)", got, want, firstDeadline)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop after the fresh grace: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}

func TestShutdownGraceCancelledByAnotherSelectedApp(t *testing.T) {
	sup, engine, prober, clock, logs := enterShutdownGrace(t, []string{"A", "B"})

	// B was selected and already included in the TUN config but was never
	// tracked. Opening it during the grace cancels the shutdown without a
	// restart because include-package did not change.
	clock.Advance(3 * time.Second)
	prober.fg = "B"
	markRunning(prober, "B")
	if !sup.Tick() {
		t.Fatal("opening B during grace should report a change")
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "B" {
		t.Fatalf("tracked=%q, want B", got)
	}
	if !engine.running || engine.starts != 1 || engine.stops != 0 || engine.attempts != 1 {
		t.Fatalf("opening another selected app must not restart: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline not cancelled: %v", sup.ShutdownAt)
	}
	if !hasLog(*logs, "shutdown cancelled") {
		t.Fatalf("missing cancellation log: %v", *logs)
	}

	clock.Advance(2 * engineShutdownGrace)
	prober.fg = "com.android.launcher"
	markRunning(prober, "B")
	sup.Tick()
	if !engine.running || engine.stops != 0 {
		t.Fatalf("engine must stay while B is tracked: stops=%d running=%v", engine.stops, engine.running)
	}
}

func TestShutdownGraceStopsImmediatelyOnConfigOrSelectionChange(t *testing.T) {
	const changedLog = "configuration or selected app list changed with no tracked apps; engine stopped immediately"
	tests := []struct {
		name    string
		mutate  func(sup *Supervisor)
		logPart string
	}{
		{
			name:    "config changed",
			mutate:  func(sup *Supervisor) { sup.ConfigRev = "rev2" },
			logPart: changedLog,
		},
		{
			name:    "selected list changed",
			mutate:  func(sup *Supervisor) { sup.Selected = setFromStrings([]string{"A", "C"}) },
			logPart: changedLog,
		},
		{
			name:    "selection cleared",
			mutate:  func(sup *Supervisor) { sup.Selected = map[string]bool{} },
			logPart: changedLog,
		},
		{
			name:    "config missing",
			mutate:  func(sup *Supervisor) { sup.ConfigRev = "" },
			logPart: "runtime config unavailable; engine stopped",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			sup, engine, _, clock, logs := enterShutdownGrace(t, []string{"A", "B"})
			tc.mutate(sup)
			if !sup.Tick() {
				t.Fatal("immediate stop should report a change")
			}
			if engine.running || engine.stops != 1 || engine.starts != 1 || engine.attempts != 1 {
				t.Fatalf("engine should stop immediately without restarting: attempts=%d starts=%d stops=%d running=%v",
					engine.attempts, engine.starts, engine.stops, engine.running)
			}
			if len(sup.TrackedPackages()) != 0 {
				t.Fatalf("tracked=%v, want empty", sup.TrackedPackages())
			}
			if !sup.ShutdownAt.IsZero() {
				t.Fatalf("stale shutdown deadline kept: %v", sup.ShutdownAt)
			}
			if sup.AppliedRev != "" || len(sup.AppliedApps) != 0 {
				t.Fatalf("applied state not cleared: %q %v", sup.AppliedRev, sup.AppliedApps)
			}
			if !hasLog(*logs, tc.logPart) {
				t.Fatalf("missing immediate-stop log %q: %v", tc.logPart, *logs)
			}

			// No grace is armed later and the engine is not restarted while no
			// tracked apps exist.
			clock.Advance(engineShutdownGrace)
			sup.Tick()
			if engine.attempts != 1 || engine.starts != 1 || engine.stops != 1 || !sup.ShutdownAt.IsZero() {
				t.Fatalf("state changed after immediate stop: attempts=%d starts=%d stops=%d deadline=%v",
					engine.attempts, engine.starts, engine.stops, sup.ShutdownAt)
			}
		})
	}
}

func TestShutdownGraceClearedWhenEngineDies(t *testing.T) {
	sup, engine, _, clock, logs := enterShutdownGrace(t, []string{"A"})

	// The engine crashes on its own while the grace is pending. Tracked is
	// empty, so the supervisor must clear the deadline and must not restart.
	engine.running = false
	clock.Advance(5 * time.Second)
	if !sup.Tick() {
		t.Fatal("clearing a pending shutdown should report a change")
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline not cleared after engine exit: %v", sup.ShutdownAt)
	}
	if sup.AppliedRev != "" || len(sup.AppliedApps) != 0 {
		t.Fatalf("applied state not cleared after engine exit: %q %v", sup.AppliedRev, sup.AppliedApps)
	}
	if !hasLog(*logs, "engine is no longer running; clearing pending shutdown") {
		t.Fatalf("missing engine-exit log: %v", *logs)
	}
	if engine.running || engine.attempts != 1 || engine.starts != 1 || engine.stops != 0 {
		t.Fatalf("empty tracked must not restart or stop: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}

	// Many idle ticks later: still no start and no pending grace.
	clock.Advance(30 * time.Second)
	sup.Tick()
	if engine.attempts != 1 || engine.starts != 1 || engine.stops != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("idle ticks must not restart an engine without tracked apps: attempts=%d starts=%d stops=%d deadline=%v",
			engine.attempts, engine.starts, engine.stops, sup.ShutdownAt)
	}
}

func TestShutdownGraceNoPendingWithoutTrackedApps(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "com.android.launcher"
	markRunning(prober)

	// No tracked apps and no running engine: no deadline is pending and nothing
	// is started or stopped.
	sup.Tick()
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline set without a running engine: %v", sup.ShutdownAt)
	}
	if engine.attempts != 0 || engine.starts != 0 || engine.stops != 0 || engine.running {
		t.Fatalf("nothing should start without tracked apps: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}

	clock.Advance(2 * engineShutdownGrace)
	sup.Tick()
	if !sup.ShutdownAt.IsZero() || engine.attempts != 0 || engine.starts != 0 || engine.stops != 0 {
		t.Fatalf("idle ticks must stay idle: attempts=%d starts=%d stops=%d deadline=%v",
			engine.attempts, engine.starts, engine.stops, sup.ShutdownAt)
	}
}

func TestShutdownGraceEngineDiesThenSelectedAppReopens(t *testing.T) {
	sup, engine, prober, clock, logs := enterShutdownGrace(t, []string{"A"})

	// The engine dies during the grace and then the user reopens A on the same
	// tick path: the grace is dropped and a fresh engine starts for A.
	engine.running = false
	clock.Advance(2 * time.Second)
	prober.fg = "A"
	markRunning(prober, "A")
	if !sup.Tick() {
		t.Fatal("restarting for the reopened app should report a change")
	}
	if !engine.running || engine.starts != 2 || engine.attempts != 2 || engine.stops != 0 {
		t.Fatalf("reopened app should restart a dead engine: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline survived restart: %v", sup.ShutdownAt)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q, want A", got)
	}
	if sup.AppliedRev != "rev1" || strings.Join(sup.AppliedApps, ",") != "A" {
		t.Fatalf("applied state not restored on restart: %q %v", sup.AppliedRev, sup.AppliedApps)
	}
	if !hasLog(*logs, "shutdown cancelled") {
		t.Fatalf("missing cancellation log: %v", *logs)
	}
}

func TestShutdownGraceStopFailureThenReturningAppKeepsEngine(t *testing.T) {
	sup, engine, prober, clock, _ := enterShutdownGrace(t, []string{"A"})

	// The deadline expires, but Stop fails. The error and deadline are kept so
	// the next Tick would retry.
	engine.failStop = errors.New("stop failed")
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if !engine.running || engine.stops != 1 {
		t.Fatalf("failed stop should keep the engine: running=%v stops=%d", engine.running, engine.stops)
	}
	if sup.ShutdownAt.IsZero() {
		t.Fatal("failed stop must keep the deadline for retry")
	}
	if !strings.Contains(sup.LastError, "停止 Mihomo 失败") || !strings.Contains(sup.LastError, "stop failed") {
		t.Fatalf("stop error lost: %q", sup.LastError)
	}

	// Before the retry, the user reopens A: the pending shutdown is cancelled,
	// the still-running engine is reused, and no stop/start happens.
	engine.failStop = nil
	clock.Advance(time.Second)
	prober.fg = "A"
	markRunning(prober, "A")
	if !sup.Tick() {
		t.Fatal("cancelling the pending retry should report a change")
	}
	if !engine.running || engine.starts != 1 || engine.attempts != 1 || engine.stops != 1 {
		t.Fatalf("returning app must reuse the engine: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline not cancelled after reopen: %v", sup.ShutdownAt)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q, want A", got)
	}

	// A remains tracked past the old deadline: no stop retry may fire.
	clock.Advance(2 * engineShutdownGrace)
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if !engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine changed while A is tracked: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}

func TestShutdownGraceAppliesToForceStopAndProcessKill(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)

	prober.fg = "A"
	markRunning(prober, "A", "B")
	sup.Tick()
	// B joins tracked through the foreground; include-package is unchanged.
	clock.Advance(time.Second)
	prober.fg = "B"
	markRunning(prober, "A", "B")
	sup.Tick()
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A,B" {
		t.Fatalf("tracked=%q, want A,B", got)
	}

	// UI force-stop or a system kill removes every process while the launcher
	// is in the foreground. The supervisor only sees the missing processes.
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.Tick()
	if len(sup.TrackedPackages()) != 0 {
		t.Fatalf("tracked=%v, want empty", sup.TrackedPackages())
	}
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("force-stop/process kill should enter the 20s grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	if !hasLog(*logs, "keeping engine for 20s shutdown grace") {
		t.Fatalf("missing grace-entry log: %v", *logs)
	}
	clock.Advance(engineShutdownGrace - time.Second)
	sup.Tick()
	if !engine.running || engine.stops != 0 {
		t.Fatalf("engine stopped before grace expired: stops=%d running=%v", engine.stops, engine.running)
	}
	clock.Advance(time.Second)
	sup.Tick()
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop when the grace expires: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}

func TestGMSGraceExpiryAfterOtherTrackedAppLeavesStartsShutdownGrace(t *testing.T) {
	sup, engine, prober, clock := testSupervisor(
		[]string{googlePlayServicesPackage, "com.example.other"}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)

	// GMS opens and starts the engine.
	prober.fg = googlePlayServicesPackage
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	if engine.starts != 1 || !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("setup: GMS did not start the session: starts=%d tracked=%v", engine.starts, sup.TrackedPackages())
	}

	// The other selected app opens; GMS moves to the background and its 30s
	// keep-alive grace starts.
	clock.Advance(time.Second) // t=1
	prober.fg = "com.example.other"
	markRunning(prober, googlePlayServicesPackage, "com.example.other")
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) || !trackedHas(sup, "com.example.other") {
		t.Fatalf("tracked after other app opens=%v", sup.TrackedPackages())
	}

	// 20s into GMS background grace the other app exits. GMS still holds the
	// session, so no engine shutdown grace starts yet.
	clock.Advance(20 * time.Second) // t=21
	prober.fg = "com.android.launcher"
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) || trackedHas(sup, "com.example.other") {
		t.Fatalf("tracked after other app exits=%v", sup.TrackedPackages())
	}
	if !engine.running || engine.stops != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("GMS still holds the session: running=%v stops=%d deadline=%v", engine.running, engine.stops, sup.ShutdownAt)
	}

	// At 29s GMS is still inside its background grace.
	clock.Advance(8 * time.Second) // t=29
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) || !sup.ShutdownAt.IsZero() {
		t.Fatalf("GMS dropped early at 29s: tracked=%v deadline=%v", sup.TrackedPackages(), sup.ShutdownAt)
	}

	// At 31s (30s after its background timer started at t=1) GMS is released;
	// it was the last keep-alive app, so the 20s engine shutdown grace begins.
	clock.Advance(2 * time.Second) // t=31
	sup.Tick()
	if trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS still tracked after 30s background grace: %v", sup.TrackedPackages())
	}
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("GMS release should enter engine shutdown grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
	if got, want := sup.ShutdownAt, clock.Now().Add(engineShutdownGrace); !got.Equal(want) {
		t.Fatalf("ShutdownAt=%v, want %v", got, want)
	}
	if !hasLog(*logs, "keeping engine for 20s shutdown grace") {
		t.Fatalf("missing grace-entry log: %v", *logs)
	}

	// GMS remains alive in the background but was already released; the grace
	// expires after 20s and stops the engine exactly once.
	clock.Advance(engineShutdownGrace - time.Second)
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	if !engine.running || engine.stops != 0 {
		t.Fatalf("engine stopped before grace expired: stops=%d running=%v", engine.stops, engine.running)
	}
	clock.Advance(time.Second)
	sup.Tick()
	if engine.running || engine.stops != 1 || engine.starts != 1 {
		t.Fatalf("engine should stop after shutdown grace: starts=%d stops=%d running=%v",
			engine.starts, engine.stops, engine.running)
	}
}

func TestGMSReturnsDuringShutdownGraceCancelsIt(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{googlePlayServicesPackage}, "rev1", "NodeA")
	logs := captureSupervisorLogs(sup)

	prober.fg = googlePlayServicesPackage
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()

	// GMS moves to the background and its 30s grace starts.
	clock.Advance(time.Second) // t=1
	prober.fg = "com.android.launcher"
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()

	// GMS is released after 30s; the 20s engine shutdown grace starts.
	clock.Advance(googlePlayServicesBackgroundGrace) // t=31
	sup.Tick()
	if trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS should be untracked after background grace: %v", sup.TrackedPackages())
	}
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("GMS release should enter engine shutdown grace: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}

	// GMS comes back to the foreground inside the 20s shutdown grace: the
	// deadline is cancelled and the running engine is reused without a restart.
	clock.Advance(5 * time.Second) // t=36
	prober.fg = googlePlayServicesPackage
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS not tracked again: %v", sup.TrackedPackages())
	}
	if !engine.running || engine.starts != 1 || engine.attempts != 1 || engine.stops != 0 {
		t.Fatalf("GMS return must reuse the engine: attempts=%d starts=%d stops=%d running=%v",
			engine.attempts, engine.starts, engine.stops, engine.running)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("deadline not cancelled by GMS return: %v", sup.ShutdownAt)
	}
	if !hasLog(*logs, "shutdown cancelled") {
		t.Fatalf("missing cancellation log: %v", *logs)
	}

	// Even with the launcher in front, GMS is tracked again and stays inside a
	// fresh background grace, so no shutdown fires after the old deadline.
	clock.Advance(2 * engineShutdownGrace)
	prober.fg = "com.android.launcher"
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	if !engine.running || engine.stops != 0 || !sup.ShutdownAt.IsZero() {
		t.Fatalf("engine should stay for tracked GMS: running=%v stops=%d deadline=%v",
			engine.running, engine.stops, sup.ShutdownAt)
	}
}
