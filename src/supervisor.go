package main

import (
	"sort"
	"strings"
	"time"
)

const (
	pollIdle   = 1500 * time.Millisecond
	pollActive = 1000 * time.Millisecond

	// Google Play services is often started by another app for sign-in and then
	// stays resident in the background. It should not keep the proxy session
	// alive forever; after a continuous background period we release its
	// keep-alive hold (without killing GMS or changing the static TUN list).
	googlePlayServicesPackage         = "com.google.android.gms"
	googlePlayServicesBackgroundGrace = 30 * time.Second

	// After every keep-alive tracked app is gone, the engine (and with it the
	// TUN interface) is kept alive briefly. Reopening any selected app inside
	// this window reuses the running session; if the window expires the engine
	// is stopped. A config or selection change still stops the old TUN at once.
	engineShutdownGrace = 20 * time.Second
)

type EngineSpec struct {
	ConfigRev     string
	Packages      []string
	SelectedProxy string
}

type EngineStartResult struct {
	ChosenProxy  string
	UsedFallback bool
	PID          int
}

type Engine interface {
	Running() bool
	Start(spec EngineSpec) (EngineStartResult, error)
	Stop() error
}

type Prober interface {
	ForegroundPackage() (string, error)
	RunningPackages(pkgs []string) (map[string]bool, error)
}

// Supervisor is the pure, testable state machine for the automatic proxy
// session. It owns:
//   - Tracked: selected packages that have been in the foreground and whose
//     process is still alive.
//   - Engine lifecycle: start when Tracked becomes non-empty, keep the engine
//     running for engineShutdownGrace after Tracked becomes empty, stop when
//     that grace expires, restart only when config or selected list changes.
type Supervisor struct {
	Selected      map[string]bool
	ConfigRev     string
	SelectedProxy string
	Tracked       map[string]time.Time
	Engine        Engine
	Prober        Prober
	Now           func() time.Time
	OnFallback    func(chosen string)
	Logf          func(format string, args ...any)

	AppliedRev     string
	AppliedApps    []string
	ShutdownAt     time.Time
	ProbeUntil     time.Time
	LastError      string
	LastForeground string
	ForegroundErr  string
	RunningErr     string
	LastChangeAt   time.Time
	RestartCount   int

	retryDelay time.Duration
	RetryAt    time.Time

	gmsBackgroundSince time.Time
}

func newSupervisor(engine Engine, prober Prober) *Supervisor {
	return &Supervisor{
		Selected: map[string]bool{},
		Tracked:  map[string]time.Time{},
		Engine:   engine,
		Prober:   prober,
		Now:      time.Now,
	}
}

func (s *Supervisor) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Supervisor) logf(format string, args ...any) {
	if s.Logf != nil {
		s.Logf(format, args...)
	}
}

// probeLeaseActive reports whether a probe lease is still valid and is
// currently the only reason to keep the engine alive. Tracked apps take
// precedence: once any app is tracked the session is a normal app session and
// the next Tick clears the lease.
func (s *Supervisor) probeLeaseActive(now time.Time) bool {
	if s.ProbeUntil.IsZero() || !now.Before(s.ProbeUntil) {
		return false
	}
	if len(s.Tracked) > 0 {
		return false
	}
	return s.ConfigRev != "" && len(sortedSet(s.Selected)) > 0
}

func (s *Supervisor) ResetForConfigChange() {
	s.retryDelay = 0
	s.RetryAt = time.Time{}
	s.LastError = ""
}

func (s *Supervisor) TrackedPackages() []string {
	out := make([]string, 0, len(s.Tracked))
	for pkg := range s.Tracked {
		out = append(out, pkg)
	}
	sort.Strings(out)
	return out
}

func nextRetryDelay(previous time.Duration) time.Duration {
	if previous <= 0 {
		return 3 * time.Second
	}
	next := previous * 2
	if next > 30*time.Second {
		next = 30 * time.Second
	}
	return next
}

// Tick advances the state machine once. It returns true when user-visible
// auto state changed (foreground, tracked set, shutdown grace, or engine
// start/stop).
func (s *Supervisor) Tick() bool {
	now := s.now()
	changed := false

	// 1. Observe the foreground app. A failed probe is not treated as "no app".
	fg, fgErr := s.Prober.ForegroundPackage()
	if fgErr != nil {
		if s.ForegroundErr != fgErr.Error() {
			s.ForegroundErr = fgErr.Error()
			changed = true
		}
		fg = ""
	} else {
		if s.ForegroundErr != "" {
			s.ForegroundErr = ""
			changed = true
		}
		if fg != s.LastForeground {
			s.LastForeground = fg
			changed = true
		}
	}

	// 2. Build the set to inspect for process liveness.
	checkSet := map[string]bool{}
	for pkg := range s.Selected {
		checkSet[pkg] = true
	}
	for pkg := range s.Tracked {
		checkSet[pkg] = true
	}
	if fg != "" {
		checkSet[fg] = true
	}
	check := sortedSet(checkSet)
	running, runErr := s.Prober.RunningPackages(check)
	if runErr != nil {
		s.RunningErr = runErr.Error()
		running = nil
	} else if s.RunningErr != "" {
		s.RunningErr = ""
		changed = true
	}

	// 3. If a selected app is in the foreground, it starts/joins this session.
	// The foreground package is always considered alive for this tick.
	if fgErr == nil && fg != "" && s.Selected[fg] {
		if _, ok := s.Tracked[fg]; !ok {
			s.Tracked[fg] = now
			changed = true
			s.logf("tracking selected app from foreground: %s", fg)
		}
	}

	// 3b. Release Google Play services' keep-alive hold after it has been in
	// the background for the grace period. Only track the timer while the
	// foreground probe is healthy; an unknown foreground pauses/resets it.
	// The engine's include-package list is unchanged, so other tracked apps
	// continue uninterrupted.
	if _, gmsTracked := s.Tracked[googlePlayServicesPackage]; gmsTracked && fgErr == nil && fg != googlePlayServicesPackage {
		if s.gmsBackgroundSince.IsZero() {
			s.gmsBackgroundSince = now
			s.logf("google play services moved to background; keep-alive grace %s", googlePlayServicesBackgroundGrace)
		}
		if now.Sub(s.gmsBackgroundSince) >= googlePlayServicesBackgroundGrace {
			delete(s.Tracked, googlePlayServicesPackage)
			s.gmsBackgroundSince = time.Time{}
			changed = true
			s.logf("google play services background grace expired; untracking %s without force-stop", googlePlayServicesPackage)
		}
	} else {
		s.gmsBackgroundSince = time.Time{}
	}

	// 4. Drop deselected packages. If process data is available, also drop
	// packages with no remaining process (fully closed).
	for pkg := range s.Tracked {
		if !s.Selected[pkg] {
			delete(s.Tracked, pkg)
			if pkg == googlePlayServicesPackage {
				s.gmsBackgroundSince = time.Time{}
			}
			changed = true
			s.logf("untracking deselected app: %s", pkg)
			continue
		}
		if running != nil && pkg != fg && !running[pkg] {
			delete(s.Tracked, pkg)
			if pkg == googlePlayServicesPackage {
				s.gmsBackgroundSince = time.Time{}
			}
			changed = true
			s.logf("tracking ended, app process fully gone: %s", pkg)
		}
	}

	// 5. A returning keep-alive app cancels a pending shutdown. The engine is
	// already running with the matching config and selected list, so it keeps
	// running without a restart.
	if len(s.Tracked) > 0 && !s.ShutdownAt.IsZero() {
		s.ShutdownAt = time.Time{}
		changed = true
		s.logf("keep-alive app returned during shutdown grace; shutdown cancelled, engine stays running")
	}

	want := sortedSet(s.Selected)

	// 5b. A probe lease lets the nodes page test delays without opening an app.
	// Reconcile it with the app session before the shutdown/start decisions so
	// the 20s grace only runs for an expired or absent probe. Tracked apps take
	// precedence: once any app is tracked the session is a normal app session.
	probeActive := false
	if !s.ProbeUntil.IsZero() {
		switch {
		case len(s.Tracked) > 0:
			s.ProbeUntil = time.Time{}
			changed = true
			s.logf("tracked apps are active; clearing probe lease")
		case !now.Before(s.ProbeUntil):
			s.ProbeUntil = time.Time{}
			changed = true
			s.logf("probe lease expired; resuming normal engine lifecycle")
		case s.ConfigRev == "":
			s.ProbeUntil = time.Time{}
			s.LastError = "尚未导入 Clash 配置"
			changed = true
			s.logf("probe lease cleared: runtime config unavailable")
		case len(want) == 0:
			s.ProbeUntil = time.Time{}
			s.LastError = "尚未选择任何应用，无法启动测速"
			changed = true
			s.logf("probe lease cleared: no selected apps")
		default:
			probeActive = true
			if !s.ShutdownAt.IsZero() {
				s.ShutdownAt = time.Time{}
				changed = true
				s.logf("probe lease arrived during shutdown grace; shutdown cancelled, engine stays running")
			}
		}
	}

	engineAlive := s.Engine.Running()
	if !engineAlive {
		if s.AppliedRev != "" || len(s.AppliedApps) > 0 {
			s.AppliedRev = ""
			s.AppliedApps = nil
		}
		if !s.ShutdownAt.IsZero() {
			s.ShutdownAt = time.Time{}
			changed = true
			s.logf("engine is no longer running; clearing pending shutdown")
		}
	}
	// A missing/invalid runtime config must never leave an old TUN active.
	// Tracked apps are retained so importing a valid config can resume them.
	// A pending shutdown grace is dropped: the engine must stop now, not later.
	if s.ConfigRev == "" && engineAlive {
		if !s.ShutdownAt.IsZero() {
			s.ShutdownAt = time.Time{}
			changed = true
		}
		if err := s.Engine.Stop(); err != nil {
			s.LastError = "停止 Mihomo 失败：" + err.Error()
			s.logf("%s", s.LastError)
			return changed
		}
		engineAlive = false
		s.AppliedRev = ""
		s.AppliedApps = nil
		s.LastChangeAt = now
		changed = true
		s.logf("runtime config unavailable; engine stopped")
	}

	// 6. No tracked apps: keep the engine and TUN alive for a short grace
	// period, then stop. The grace is only valid while the running engine
	// still matches the current config and selected list; if either changed,
	// or the config is gone, stop at once instead of serving an old TUN.
	if len(s.Tracked) == 0 && !probeActive {
		s.retryDelay = 0
		s.RetryAt = time.Time{}
		if !engineAlive {
			return changed
		}
		if s.AppliedRev != s.ConfigRev || !sameStringSet(s.AppliedApps, want) {
			if !s.ShutdownAt.IsZero() {
				s.ShutdownAt = time.Time{}
				changed = true
			}
			if err := s.Engine.Stop(); err != nil {
				s.LastError = "停止 Mihomo 失败：" + err.Error()
				s.logf("%s", s.LastError)
				return changed
			}
			s.AppliedRev = ""
			s.AppliedApps = nil
			s.LastChangeAt = now
			changed = true
			s.logf("configuration or selected app list changed with no tracked apps; engine stopped immediately")
			return changed
		}
		if s.ShutdownAt.IsZero() {
			s.ShutdownAt = now.Add(engineShutdownGrace)
			changed = true
			s.logf("all keep-alive tracked apps are gone; keeping engine for %s shutdown grace (deadline %s)",
				engineShutdownGrace, s.ShutdownAt.UTC().Format(time.RFC3339))
			return changed
		}
		if now.Before(s.ShutdownAt) {
			return changed
		}
		// The deadline is kept when Stop fails so the next Tick retries the
		// stop instead of losing the pending shutdown or its error.
		if err := s.Engine.Stop(); err != nil {
			s.LastError = "停止 Mihomo 失败：" + err.Error()
			s.logf("%s", s.LastError)
			return changed
		}
		s.ShutdownAt = time.Time{}
		s.AppliedRev = ""
		s.AppliedApps = nil
		s.LastChangeAt = now
		changed = true
		s.logf("engine shutdown grace expired; engine stopped")
		return changed
	}

	// 7. A config is required before starting. Tracked apps stay tracked while
	// the user imports/configures; the next Tick starts the engine.
	if s.ConfigRev == "" {
		if s.LastError != "尚未导入 Clash 配置" {
			s.LastError = "尚未导入 Clash 配置"
			changed = true
		}
		return changed
	}

	// 8. A running engine must match the current config and selected list.
	// Changing either requires a restart because include-package is fixed at
	// TUN creation time. Adding a selected app to the foreground does not
	// change this list, so opening another selected app does not restart.
	needRestart := engineAlive && (s.AppliedRev != s.ConfigRev || !sameStringSet(s.AppliedApps, want))
	if needRestart {
		if err := s.Engine.Stop(); err != nil {
			s.LastError = "重启前停止 Mihomo 失败：" + err.Error()
			s.logf("%s", s.LastError)
			return changed
		}
		engineAlive = false
		s.AppliedRev = ""
		s.AppliedApps = nil
		s.LastChangeAt = now
		changed = true
		s.retryDelay = 0
		s.RetryAt = time.Time{}
		s.logf("configuration or selected app list changed; restarting engine")
	}

	if engineAlive {
		return changed
	}

	// 9. Start, with bounded retry backoff.
	if !s.RetryAt.IsZero() && now.Before(s.RetryAt) {
		return changed
	}
	res, err := s.Engine.Start(EngineSpec{
		ConfigRev:     s.ConfigRev,
		Packages:      want,
		SelectedProxy: s.SelectedProxy,
	})
	if err != nil {
		s.LastError = "启动 Mihomo 失败：" + err.Error()
		s.retryDelay = nextRetryDelay(s.retryDelay)
		s.RetryAt = now.Add(s.retryDelay)
		s.AppliedRev = ""
		s.AppliedApps = nil
		if probeActive {
			// A failed probe start must not leave a lease that retries forever:
			// drop the lease, make sure the failed engine is gone, and surface
			// the start error. A later click requests a fresh lease.
			s.ProbeUntil = time.Time{}
			probeActive = false
			changed = true
			s.logf("probe lease cleared after engine start failure")
			if s.Engine.Running() {
				if stopErr := s.Engine.Stop(); stopErr != nil {
					s.LastError = "启动 Mihomo 失败：" + err.Error() + "；停止失败：" + stopErr.Error()
				}
			}
		}
		s.logf("%s (retry in %s)", s.LastError, s.retryDelay)
		return changed
	}
	s.AppliedRev = s.ConfigRev
	s.AppliedApps = append([]string(nil), want...)
	s.LastError = ""
	s.retryDelay = 0
	s.RetryAt = time.Time{}
	s.RestartCount++
	s.LastChangeAt = now
	changed = true
	if probeActive {
		s.logf("engine started for probe lease (no tracked apps, lease until %s)", formatTime(s.ProbeUntil))
	} else {
		s.logf("engine started for tracked apps: %s", strings.Join(s.TrackedPackages(), ","))
	}
	if res.ChosenProxy != "" && res.ChosenProxy != s.SelectedProxy {
		s.SelectedProxy = res.ChosenProxy
		if s.OnFallback != nil {
			s.OnFallback(res.ChosenProxy)
		}
	}
	return changed
}
