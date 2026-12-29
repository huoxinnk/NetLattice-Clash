package main

import (
	"errors"
	"strings"
	"testing"
	"time"
)

type fakeEngine struct {
	running   bool
	starts    int
	stops     int
	attempts  int
	specs     []EngineSpec
	failStart error
	failStop  error
	fallback  string
}

func (f *fakeEngine) Running() bool { return f.running }

func (f *fakeEngine) Start(spec EngineSpec) (EngineStartResult, error) {
	f.attempts++
	if f.failStart != nil {
		return EngineStartResult{}, f.failStart
	}
	f.running = true
	f.starts++
	f.specs = append(f.specs, spec)
	chosen := spec.SelectedProxy
	usedFallback := false
	if chosen == "" || chosen == "missing" {
		chosen = f.fallback
		if chosen == "" {
			chosen = "NodeA"
		}
		usedFallback = true
	}
	return EngineStartResult{ChosenProxy: chosen, UsedFallback: usedFallback, PID: 100 + f.starts}, nil
}

func (f *fakeEngine) Stop() error {
	f.stops++
	if f.failStop != nil {
		return f.failStop
	}
	f.running = false
	return nil
}

type fakeProber struct {
	fg      string
	fgErr   error
	running map[string]bool
	runErr  error
}

func (p *fakeProber) ForegroundPackage() (string, error) {
	return p.fg, p.fgErr
}

func (p *fakeProber) RunningPackages(pkgs []string) (map[string]bool, error) {
	if p.runErr != nil {
		return nil, p.runErr
	}
	out := map[string]bool{}
	for _, pkg := range pkgs {
		if p.running[pkg] {
			out[pkg] = true
		}
	}
	return out, nil
}

type fakeClock struct {
	t time.Time
}

func (c *fakeClock) Now() time.Time          { return c.t }
func (c *fakeClock) Advance(d time.Duration) { c.t = c.t.Add(d) }

func testSupervisor(selected []string, configRev, proxy string) (*Supervisor, *fakeEngine, *fakeProber, *fakeClock) {
	engine := &fakeEngine{}
	prober := &fakeProber{running: map[string]bool{}}
	clock := &fakeClock{t: time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)}
	sup := newSupervisor(engine, prober)
	sup.Selected = setFromStrings(selected)
	sup.ConfigRev = configRev
	sup.SelectedProxy = proxy
	sup.Now = clock.Now
	return sup, engine, prober, clock
}

func markRunning(p *fakeProber, packages ...string) {
	p.running = map[string]bool{}
	for _, pkg := range packages {
		p.running[pkg] = true
	}
}

func TestAutoSessionKeepsConnectionUntilAllOpenedAppsExit(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")

	// 1. A opens: start once and route both selected apps.
	prober.fg = "A"
	markRunning(prober, "A")
	if !sup.Tick() {
		t.Fatal("first open should report a change")
	}
	if engine.starts != 1 || !engine.running {
		t.Fatalf("starts=%d running=%v, want 1/true", engine.starts, engine.running)
	}
	if got := strings.Join(engine.specs[0].Packages, ","); got != "A,B" {
		t.Fatalf("include packages=%q, want A,B", got)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q, want A", got)
	}
	if engine.specs[0].SelectedProxy != "NodeA" {
		t.Fatalf("selection=%q", engine.specs[0].SelectedProxy)
	}

	// 2. A goes to background: keep connection.
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if engine.starts != 1 || engine.stops != 0 || !engine.running {
		t.Fatalf("background A must keep engine: starts=%d stops=%d running=%v", engine.starts, engine.stops, engine.running)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked after background=%q", got)
	}

	// 3. B opens while A is in the background: no restart, B joins tracked.
	clock.Advance(time.Second)
	prober.fg = "B"
	markRunning(prober, "A", "B")
	sup.Tick()
	if engine.starts != 1 || engine.stops != 0 {
		t.Fatalf("opening B must not restart engine: starts=%d stops=%d", engine.starts, engine.stops)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A,B" {
		t.Fatalf("tracked after B opened=%q", got)
	}

	// 4. B exits (process gone), A is still in background: stay connected.
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if engine.running == false || engine.stops != 0 {
		t.Fatal("engine must stay running while A remains")
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked after B closed=%q, want A", got)
	}

	// 5. A exits: the engine stays up for the 20s shutdown grace instead of
	// stopping immediately.
	clock.Advance(time.Second)
	markRunning(prober)
	sup.Tick()
	if !engine.running || engine.stops != 0 {
		t.Fatalf("engine should keep running during shutdown grace: running=%v stops=%d", engine.running, engine.stops)
	}
	if sup.ShutdownAt.IsZero() {
		t.Fatal("A exit should schedule a shutdown deadline")
	}
	if len(sup.TrackedPackages()) != 0 {
		t.Fatalf("tracked=%v, want empty", sup.TrackedPackages())
	}
	if sup.AppliedRev != "rev1" || strings.Join(sup.AppliedApps, ",") != "A,B" {
		t.Fatalf("applied state must stay during grace: %q %v", sup.AppliedRev, sup.AppliedApps)
	}

	// 6. The grace expires: stop once and clear applied state.
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 {
		t.Fatalf("engine should stop after shutdown grace: running=%v stops=%d", engine.running, engine.stops)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatalf("shutdown deadline not cleared: %v", sup.ShutdownAt)
	}
	if sup.AppliedRev != "" || len(sup.AppliedApps) != 0 {
		t.Fatalf("applied state not cleared: %q %v", sup.AppliedRev, sup.AppliedApps)
	}

	// Further idle ticks must not start/stop again.
	clock.Advance(5 * time.Second)
	sup.Tick()
	if engine.starts != 1 || engine.stops != 1 {
		t.Fatalf("idle ticks changed engine: starts=%d stops=%d", engine.starts, engine.stops)
	}
}

func TestNeverOpenedSelectedAppDoesNotKeepSessionAlive(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A", "C"}, "rev1", "NodeA")

	// C is running in the background before A opens; it must not trigger.
	markRunning(prober, "C")
	prober.fg = "com.android.launcher"
	sup.Tick()
	if engine.starts != 0 || engine.running {
		t.Fatal("a background-only selected app must not start the engine")
	}

	// A opens and triggers; C was never in the foreground, so it is not tracked.
	prober.fg = "A"
	markRunning(prober, "A", "C")
	sup.Tick()
	if engine.starts != 1 {
		t.Fatalf("starts=%d", engine.starts)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q, want only A", got)
	}
	// All selected apps are in include-package (A and C).
	if got := strings.Join(engine.specs[0].Packages, ","); got != "A,C" {
		t.Fatalf("include packages=%q", got)
	}

	// A closes while C still runs in the background: C was never opened, so it
	// does not hold the session open; only the 20s shutdown grace remains.
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober, "C")
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("engine should enter shutdown grace: running=%v stops=%d deadline=%v", engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 {
		t.Fatal("C was never opened, so it must not keep the session alive past the grace")
	}
}

func TestConfigChangeRestartsRunningEngine(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	if engine.starts != 1 {
		t.Fatalf("starts=%d", engine.starts)
	}

	clock.Advance(time.Second)
	sup.ConfigRev = "rev2"
	prober.fg = "com.android.launcher"
	sup.Tick()
	if engine.starts != 2 || engine.stops != 1 || !engine.running {
		t.Fatalf("config change should restart: starts=%d stops=%d running=%v", engine.starts, engine.stops, engine.running)
	}
	if engine.specs[1].ConfigRev != "rev2" {
		t.Fatalf("new engine spec rev=%q", engine.specs[1].ConfigRev)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked lost across config restart: %q", got)
	}
	if sup.AppliedRev != "rev2" {
		t.Fatalf("applied rev=%q", sup.AppliedRev)
	}
}

func TestSelectedListChangeRestartsOnlyWhenNeeded(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A", "B"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()

	// Deselecting B while A is open changes include-package: one restart.
	clock.Advance(time.Second)
	sup.Selected = setFromStrings([]string{"A"})
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if engine.starts != 2 || engine.stops != 1 {
		t.Fatalf("deselect should restart once: starts=%d stops=%d", engine.starts, engine.stops)
	}
	if got := strings.Join(engine.specs[1].Packages, ","); got != "A" {
		t.Fatalf("packages after deselect=%q", got)
	}

	// Adding an app to the selection while the engine is running also needs a
	// restart, because include-package is fixed when TUN is created.
	clock.Advance(time.Second)
	sup.Selected = setFromStrings([]string{"A", "C"})
	sup.Tick()
	if engine.starts != 3 || engine.stops != 2 {
		t.Fatalf("adding selected app should restart once: starts=%d stops=%d", engine.starts, engine.stops)
	}
	if got := strings.Join(engine.specs[2].Packages, ","); got != "A,C" {
		t.Fatalf("packages after add=%q", got)
	}
}

func TestDeselectAllStopsEngine(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	clock.Advance(time.Second)
	sup.Selected = map[string]bool{}
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if engine.running || engine.stops != 1 {
		t.Fatalf("deselect all should stop: running=%v stops=%d", engine.running, engine.stops)
	}
	if len(sup.TrackedPackages()) != 0 {
		t.Fatalf("tracked=%v", sup.TrackedPackages())
	}
}

func TestMissingConfigStopsEngineAndResumesAfterImport(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()

	clock.Advance(time.Second)
	sup.ConfigRev = ""
	prober.fg = "com.android.launcher"
	sup.Tick()
	if engine.running || engine.stops != 1 {
		t.Fatalf("missing config should stop engine: running=%v stops=%d", engine.running, engine.stops)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked should be retained for a later import: %q", got)
	}
	if !strings.Contains(sup.LastError, "尚未导入") {
		t.Fatalf("LastError=%q", sup.LastError)
	}

	clock.Advance(time.Second)
	sup.ConfigRev = "rev2"
	sup.Tick()
	if engine.starts != 2 || !engine.running {
		t.Fatalf("import should resume engine for still-running tracked app: starts=%d running=%v", engine.starts, engine.running)
	}
	if sup.LastError != "" {
		t.Fatalf("LastError not cleared: %q", sup.LastError)
	}
}

func TestNoOpenedAppStartsWithNoConfig(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "", "NodeA")
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.Tick()
	if engine.attempts != 0 || engine.running {
		t.Fatal("must not start without tracked apps")
	}

	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	if engine.attempts != 0 || engine.running {
		t.Fatal("must not start without a config")
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q, foreground app should be remembered", got)
	}
	if !strings.Contains(sup.LastError, "尚未导入") {
		t.Fatalf("LastError=%q", sup.LastError)
	}

	clock.Advance(time.Second)
	sup.ConfigRev = "rev1"
	sup.Tick()
	if engine.starts != 1 || !engine.running {
		t.Fatalf("engine should start after import: starts=%d running=%v", engine.starts, engine.running)
	}
	if sup.LastError != "" {
		t.Fatalf("LastError=%q", sup.LastError)
	}
}

func TestStartFailureBackoffAndRecovery(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	engine.failStart = errors.New("boom")
	prober.fg = "A"
	markRunning(prober, "A")

	sup.Tick()
	if engine.attempts != 1 || engine.running {
		t.Fatalf("attempts=%d running=%v", engine.attempts, engine.running)
	}
	if !strings.Contains(sup.LastError, "启动 Mihomo 失败") {
		t.Fatalf("LastError=%q", sup.LastError)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked lost on failed start: %q", got)
	}

	// 2 seconds later: still inside the 3s backoff.
	clock.Advance(2 * time.Second)
	prober.fg = "com.android.launcher"
	sup.Tick()
	if engine.attempts != 1 {
		t.Fatalf("retried too early: attempts=%d", engine.attempts)
	}

	// 3 seconds: second attempt fails and sets a 6s delay.
	clock.Advance(time.Second)
	sup.Tick()
	if engine.attempts != 2 {
		t.Fatalf("attempts=%d, want 2", engine.attempts)
	}

	clock.Advance(5 * time.Second)
	prober.fg = "com.android.launcher"
	sup.Tick()
	if engine.attempts != 2 {
		t.Fatalf("second backoff not respected: attempts=%d", engine.attempts)
	}

	clock.Advance(time.Second)
	engine.failStart = nil
	sup.Tick()
	if engine.attempts != 3 || !engine.running {
		t.Fatalf("expected successful third attempt: attempts=%d running=%v", engine.attempts, engine.running)
	}
	if sup.LastError != "" {
		t.Fatalf("LastError=%q", sup.LastError)
	}
	if engine.starts != 1 {
		t.Fatalf("starts=%d", engine.starts)
	}
}

func TestConfigChangeResetsBackoff(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	engine.failStart = errors.New("boom")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	clock.Advance(time.Second)
	sup.ConfigRev = "rev2"
	sup.ResetForConfigChange()
	engine.failStart = nil
	sup.Tick()
	if engine.starts != 1 || !engine.running {
		t.Fatalf("config change should clear backoff immediately: starts=%d running=%v", engine.starts, engine.running)
	}
}

func TestUnexpectedEngineDeathRestarts(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	if !engine.running {
		t.Fatal("engine should be running")
	}
	// Simulate a crash: process gone while the app is still alive/background.
	engine.running = false
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober, "A")
	sup.Tick()
	if engine.starts != 2 || !engine.running {
		t.Fatalf("engine should restart after unexpected death: starts=%d running=%v", engine.starts, engine.running)
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q", got)
	}
}

func TestStopFailureRetries(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("A exit should enter grace without stopping: running=%v stops=%d deadline=%v", engine.running, engine.stops, sup.ShutdownAt)
	}

	// The deadline expires while Stop fails: the failure is surfaced and the
	// pending deadline is kept so the next Tick retries the stop.
	engine.failStop = errors.New("stop failed")
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running == false || engine.stops != 1 {
		t.Fatalf("fake should have failed stop: running=%v stops=%d", engine.running, engine.stops)
	}
	if !strings.Contains(sup.LastError, "停止 Mihomo 失败") {
		t.Fatalf("LastError=%q", sup.LastError)
	}
	if sup.ShutdownAt.IsZero() {
		t.Fatal("failed stop must keep the shutdown deadline for retry")
	}
	if !strings.Contains(sup.LastError, "stop failed") {
		t.Fatalf("stop error detail lost: %q", sup.LastError)
	}

	engine.failStop = nil
	clock.Advance(time.Second)
	sup.Tick()
	if engine.running || engine.stops != 2 {
		t.Fatalf("stop retry failed: running=%v stops=%d", engine.running, engine.stops)
	}
	if !sup.ShutdownAt.IsZero() {
		t.Fatal("shutdown deadline not cleared after successful stop")
	}
}

func TestForegroundProbeErrorKeepsSession(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	clock.Advance(time.Second)
	prober.fgErr = errors.New("dumpsys failed")
	markRunning(prober, "A")
	sup.Tick()
	if engine.running == false || engine.stops != 0 {
		t.Fatal("foreground probe failure must not stop a live session")
	}
	if prober.fgErr != nil && sup.ForegroundErr == "" {
		t.Fatal("expected ForegroundErr to be surfaced")
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q", got)
	}
	// Clear error and confirm normal shutdown resumes: A exits, the engine
	// stays up for the grace period, then stops when it expires.
	prober.fgErr = nil
	prober.fg = "com.android.launcher"
	markRunning(prober)
	clock.Advance(time.Second)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("engine should stay running during shutdown grace: running=%v stops=%d deadline=%v", engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 {
		t.Fatalf("engine should stop after probe recovers and grace expires: running=%v stops=%d", engine.running, engine.stops)
	}
}

func TestProcessProbeErrorDoesNotPruneTracked(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{"A"}, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	prober.runErr = errors.New("/proc unavailable")
	prober.running = map[string]bool{}
	sup.Tick()
	if engine.running == false || engine.stops != 0 {
		t.Fatal("process probe failure must not stop a live session")
	}
	if got := strings.Join(sup.TrackedPackages(), ","); got != "A" {
		t.Fatalf("tracked=%q; must not prune on probe error", got)
	}
	if sup.RunningErr == "" {
		t.Fatal("expected RunningErr")
	}
	prober.runErr = nil
	clock.Advance(time.Second)
	sup.Tick()
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("engine should stay running during shutdown grace: running=%v stops=%d deadline=%v", engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 {
		t.Fatalf("normal shutdown should resume after grace: running=%v stops=%d", engine.running, engine.stops)
	}
}

func TestFallbackSelectionUpdatesProxyAndCallback(t *testing.T) {
	sup, engine, prober, _ := testSupervisor([]string{"A"}, "rev1", "missing")
	engine.fallback = "NodeB"
	var fallback string
	sup.OnFallback = func(chosen string) { fallback = chosen }
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	if engine.starts != 1 || !engine.running {
		t.Fatalf("starts=%d running=%v", engine.starts, engine.running)
	}
	if sup.SelectedProxy != "NodeB" || fallback != "NodeB" {
		t.Fatalf("SelectedProxy=%q fallback=%q", sup.SelectedProxy, fallback)
	}
}

func TestTickWithEmptySelectedDoesNothing(t *testing.T) {
	sup, engine, prober, clock := testSupervisor(nil, "rev1", "NodeA")
	prober.fg = "A"
	markRunning(prober, "A")
	sup.Tick()
	if engine.attempts != 0 || engine.running {
		t.Fatal("empty selection must never start the engine")
	}
	clock.Advance(time.Second)
	sup.Tick()
	if len(sup.TrackedPackages()) != 0 {
		t.Fatalf("tracked=%v", sup.TrackedPackages())
	}
}
