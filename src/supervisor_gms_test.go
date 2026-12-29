package main

import (
	"errors"
	"testing"
	"time"
)

func trackedHas(sup *Supervisor, pkg string) bool {
	_, ok := sup.Tracked[pkg]
	return ok
}

func TestGooglePlayServicesBackgroundGraceReleasesKeepAlive(t *testing.T) {
	sup, engine, prober, clock := testSupervisor(
		[]string{googlePlayServicesPackage, "com.example.other"}, "rev1", "NodeA")

	// GMS comes to the foreground (e.g. a sign-in UI), then returns to background
	// while the other selected app stays open.
	prober.fg = googlePlayServicesPackage
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	clock.Advance(10 * time.Second)
	prober.fg = "com.example.other"
	markRunning(prober, googlePlayServicesPackage, "com.example.other")
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) || !trackedHas(sup, "com.example.other") {
		t.Fatalf("tracked after background start: %v", sup.TrackedPackages())
	}

	// Still inside the ~30s grace period: GMS keeps its hold.
	clock.Advance(29 * time.Second)
	markRunning(prober, googlePlayServicesPackage, "com.example.other")
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS dropped before grace: %v", sup.TrackedPackages())
	}
	if engine.starts != 1 || engine.stops != 0 || !engine.running {
		t.Fatalf("engine changed during grace: starts=%d stops=%d running=%v", engine.starts, engine.stops, engine.running)
	}

	// Grace expires: only GMS loses keep-alive; the other app keeps the engine
	// and the static include-package list (A-style behavior).
	clock.Advance(2 * time.Second)
	markRunning(prober, googlePlayServicesPackage, "com.example.other")
	sup.Tick()
	if trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS still tracked after grace: %v", sup.TrackedPackages())
	}
	if !trackedHas(sup, "com.example.other") {
		t.Fatalf("other app lost track: %v", sup.TrackedPackages())
	}
	if engine.starts != 1 || engine.stops != 0 || !engine.running {
		t.Fatalf("GMS grace must not restart/stop engine while another app holds: starts=%d stops=%d running=%v", engine.starts, engine.stops, engine.running)
	}
	if got := engine.specs[0].Packages; len(got) != 2 {
		t.Fatalf("include-package changed unexpectedly: %v", got)
	}

	// Returning to foreground re-adds GMS to tracked; the already-running engine
	// does not need a restart because the selected/capture set is unchanged.
	clock.Advance(time.Second)
	prober.fg = googlePlayServicesPackage
	markRunning(prober, googlePlayServicesPackage, "com.example.other")
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS not re-tracked on foreground: %v", sup.TrackedPackages())
	}
	if engine.starts != 1 {
		t.Fatalf("GMS foreground should not restart a running engine: starts=%d", engine.starts)
	}
}

func TestGooglePlayServicesGraceExpiryCanStopLastSession(t *testing.T) {
	sup, engine, prober, clock := testSupervisor([]string{googlePlayServicesPackage}, "rev1", "NodeA")
	prober.fg = googlePlayServicesPackage
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	if !engine.running || !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatal("GMS foreground should start engine")
	}

	clock.Advance(time.Second)
	prober.fg = "com.android.launcher"
	markRunning(prober, googlePlayServicesPackage)
	sup.Tick()
	clock.Advance(30 * time.Second)
	sup.Tick()
	if trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS should be untracked after grace: %v", sup.TrackedPackages())
	}
	// GMS was the last keep-alive app: releasing it enters the 20s engine
	// shutdown grace instead of stopping the engine immediately.
	if !engine.running || engine.stops != 0 || sup.ShutdownAt.IsZero() {
		t.Fatalf("last GMS grace expiry should enter engine shutdown grace: running=%v stops=%d deadline=%v", engine.running, engine.stops, sup.ShutdownAt)
	}
	clock.Advance(engineShutdownGrace)
	sup.Tick()
	if engine.running || engine.stops != 1 {
		t.Fatalf("engine should stop after the 20s shutdown grace: running=%v stops=%d", engine.running, engine.stops)
	}
}

func TestGooglePlayServicesGraceTimerResetsAndPauses(t *testing.T) {
	sup, engine, prober, clock := testSupervisor(
		[]string{googlePlayServicesPackage, "com.example.other"}, "rev1", "NodeA")
	prober.fg = googlePlayServicesPackage
	markRunning(prober, googlePlayServicesPackage, "com.example.other")
	sup.Tick()

	// Background for 20s, then foreground again resets the timer.
	clock.Advance(time.Second)
	prober.fg = "com.example.other"
	markRunning(prober, googlePlayServicesPackage, "com.example.other")
	sup.Tick()
	clock.Advance(20 * time.Second)
	sup.Tick()
	prober.fg = googlePlayServicesPackage
	sup.Tick()
	prober.fg = "com.example.other"
	clock.Advance(20 * time.Second)
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("foreground reset failed; GMS dropped at 20s: %v", sup.TrackedPackages())
	}

	// A foreground probe error must not be treated as "GMS is in background".
	prober.fgErr = errors.New("dumpsys failed")
	clock.Advance(40 * time.Second)
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("probe failure dropped GMS: %v", sup.TrackedPackages())
	}
	prober.fgErr = nil
	prober.fg = "com.example.other"
	clock.Advance(time.Second)
	sup.Tick()
	if !trackedHas(sup, googlePlayServicesPackage) {
		t.Fatal("GMS should still be tracked while fresh grace starts")
	}
	clock.Advance(30 * time.Second)
	sup.Tick()
	if trackedHas(sup, googlePlayServicesPackage) {
		t.Fatalf("GMS survived fresh grace: %v", sup.TrackedPackages())
	}
	if !engine.running {
		t.Fatal("other tracked app should keep engine running")
	}
}
