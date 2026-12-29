package main

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"time"
)

const (
	// probeHold is how long a speed-test click keeps the engine alive after the
	// measurement. The user gets this window to inspect results and pick a node
	// before the normal 20s shutdown grace takes over.
	probeHold = 120 * time.Second

	// probeMaxLease bounds how far a lease request may push the engine lifetime.
	// A malformed or far-future request file must never keep the engine alive
	// indefinitely.
	probeMaxLease = 10 * time.Minute

	// probeReadyTimeout bounds how long `ui delay` waits for a probe-triggered
	// engine to become ready before giving up.
	probeReadyTimeout = 20 * time.Second

	probePollInterval = 250 * time.Millisecond

	// probeRequestMaxBytes covers one RFC3339 line with generous slack.
	probeRequestMaxBytes = 128
)

// Probe lease protocol (CLI -> daemon):
//
// paths.ProbeRequest contains exactly one line: the lease deadline as UTC
// RFC3339. The file never contains subscription URLs or node names. The CLI
// writes it atomically with mode 0600 and signals the daemon; the daemon
// consumes and deletes it before its next supervisor Tick, clamps the deadline
// to now+probeMaxLease, and keeps Supervisor.ProbeUntil = max(current, until).
// Supervisor.ProbeUntil is deliberately not persisted across daemon restarts.

// writeProbeLease requests an engine hold until the given deadline. Atomic
// replacement prevents the daemon from reading a partial timestamp.
func writeProbeLease(until time.Time) error {
	deadline := until.UTC().Truncate(time.Second)
	return atomicWriteFile(paths.ProbeRequest, []byte(deadline.Format(time.RFC3339)+"\n"), 0o600)
}

// consumeProbeRequest reads and removes a CLI-written lease request. It returns
// the accepted deadline, clamped to now+probeMaxLease, and whether a usable
// request was present. Missing, expired, oversized or malformed requests are
// ignored; any request file that exists is deleted so it cannot be replayed.
func consumeProbeRequest(now time.Time) (time.Time, bool) {
	raw, err := readLimited(paths.ProbeRequest, probeRequestMaxBytes)
	if err != nil {
		if !os.IsNotExist(err) {
			_ = os.Remove(paths.ProbeRequest)
		}
		return time.Time{}, false
	}
	// A lease request is one-shot: remove it before validating so an invalid
	// or expired request can never be consumed by a later tick.
	_ = os.Remove(paths.ProbeRequest)
	value := strings.TrimSpace(string(raw))
	if value == "" || strings.ContainsAny(value, "\r\n") {
		return time.Time{}, false
	}
	until, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return time.Time{}, false
	}
	until = until.UTC()
	if !until.After(now) {
		return time.Time{}, false
	}
	if limit := now.Add(probeMaxLease); until.After(limit) {
		until = limit
	}
	return until, true
}

// latestProbeUntil keeps the later of the current lease and a newly accepted
// request, so a shorter request can never shorten an active hold.
func latestProbeUntil(current, requested time.Time) time.Time {
	if requested.After(current) {
		return requested
	}
	return current
}

// probeStartPreconditionError validates the prerequisites for starting the
// engine only for a delay test. It returns nil when a probe lease may be
// requested. The checks are ordered so the most actionable error wins: daemon
// availability, then config, then the selected app list.
func probeStartPreconditionError(daemonRunning, configPresent bool, selected []string) error {
	switch {
	case !daemonRunning:
		return cliErr("engine_unavailable", "后台服务未运行，无法启动测速内核")
	case !configPresent:
		return cliErr("not_configured", "尚未导入 Clash 配置，无法测速")
	case len(selected) == 0:
		return cliErr("no_selected_apps", "请先选择至少一个应用，再使用测速")
	}
	return nil
}

// publishedTrackedPackages reads the tracked set from the daemon-published
// status snapshot without touching the Mihomo controller. ok is false when no
// usable snapshot exists; callers treat that as "not known to be tracked" and
// hold a probe lease rather than risk racing the shutdown timer.
func publishedTrackedPackages() ([]string, bool) {
	raw, err := os.ReadFile(paths.StatusFile)
	if err != nil {
		return nil, false
	}
	var data struct {
		Auto AutoStatus `json:"auto"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, false
	}
	return data.Auto.Tracked, true
}

// probeEngineReady is the lightweight readiness test used while waiting for a
// probe-triggered start: the own Mihomo process must be alive, its controller
// must answer Version, and the TUN interface must exist (the documented ready
// definition used by fillEngineStatus).
func probeEngineReady() bool {
	if engineRunningPID() == 0 {
		return false
	}
	api, err := newMihomoAPI()
	if err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	if _, err := api.Version(ctx); err != nil {
		return false
	}
	return tunPresent()
}

// waitForProbeReady polls ready until it reports true or timeout elapses. It is
// injectable so the bounded wait can be unit tested without a running engine.
func waitForProbeReady(timeout, interval time.Duration, ready func() bool, sleep func(time.Duration), now func() time.Time) bool {
	if interval <= 0 {
		interval = probePollInterval
	}
	deadline := now().Add(timeout)
	for {
		if ready() {
			return true
		}
		if !now().Before(deadline) {
			return false
		}
		sleep(interval)
	}
}

// waitForProbeEngine waits for a probe-triggered engine start to finish.
func waitForProbeEngine(timeout time.Duration) bool {
	return waitForProbeReady(timeout, probePollInterval, probeEngineReady, time.Sleep, time.Now)
}
