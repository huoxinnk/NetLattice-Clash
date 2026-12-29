package main

import "time"

type DaemonStatus struct {
	Running         bool   `json:"running"`
	PID             int    `json:"pid"`
	StartedAt       string `json:"started_at"`
	HeartbeatAt     string `json:"heartbeat_at"`
	LastError       string `json:"last_error"`
	ForegroundError string `json:"foreground_error"`
}

type EngineStatus struct {
	Running        bool     `json:"running"`
	Ready          bool     `json:"ready"`
	PID            int      `json:"pid"`
	StartedAt      string   `json:"started_at"`
	TunInterface   string   `json:"tun_interface"`
	TunPresent     bool     `json:"tun_present"`
	CoreVersion    string   `json:"core_version"`
	Mode           string   `json:"mode"`
	CurrentProxy   string   `json:"current_proxy"`
	EffectiveProxy string   `json:"effective_proxy"`
	ExitChain      []string `json:"exit_chain"`
	LastError      string   `json:"last_error"`
	RestartCount   int      `json:"restart_count"`
}

type AutoStatus struct {
	ForegroundPackage string   `json:"foreground_package"`
	Tracked           []string `json:"tracked"`
	SelectedCount     int      `json:"selected_count"`
	PollIdleMs        int      `json:"poll_idle_ms"`
	PollActiveMs      int      `json:"poll_active_ms"`
	LastChangeAt      string   `json:"last_change_at"`
	ShutdownPending   bool     `json:"shutdown_pending"`
	ShutdownAt        string   `json:"shutdown_at"`
	ProbeActive       bool     `json:"probe_active"`
	ProbeUntil        string   `json:"probe_until"`
}

type LogsInfo struct {
	Service string `json:"service"`
	Mihomo  string `json:"mihomo"`
}

// autoStatusFor builds the Auto block the daemon publishes from supervisor
// state. Keep it free of daemon-only dependencies so the shutdown grace and
// probe lease fields can be unit tested on every host platform.
func autoStatusFor(sup *Supervisor, selectedCount int) AutoStatus {
	auto := AutoStatus{
		ForegroundPackage: sup.LastForeground,
		Tracked:           sup.TrackedPackages(),
		SelectedCount:     selectedCount,
		PollIdleMs:        int(pollIdle / time.Millisecond),
		PollActiveMs:      int(pollActive / time.Millisecond),
		LastChangeAt:      formatTime(sup.LastChangeAt),
		ShutdownPending:   !sup.ShutdownAt.IsZero(),
		ShutdownAt:        formatTime(sup.ShutdownAt),
		ProbeActive:       sup.probeLeaseActive(sup.now()),
		ProbeUntil:        formatTime(sup.ProbeUntil),
	}
	if auto.Tracked == nil {
		auto.Tracked = []string{}
	}
	return auto
}

// StatusData is the public shape stored in state/status.json and consumed by
// the WebUI via `ui status`.
type StatusData struct {
	Version          string       `json:"version"`
	Module           string       `json:"module"`
	Daemon           DaemonStatus `json:"daemon"`
	Engine           EngineStatus `json:"engine"`
	Auto             AutoStatus   `json:"auto"`
	Source           SourceView   `json:"source"`
	SelectedProxy    string       `json:"selected_proxy"`
	SelectedPackages []string     `json:"selected_packages"`
	LastError        string       `json:"last_error"`
	Logs             LogsInfo     `json:"logs"`
}

// PersistedState is private controller state used only for daemon restart
// recovery. It must never contain subscription URLs or node credentials.
type PersistedState struct {
	ConfigRev       string   `json:"config_rev"`
	AppliedRev      string   `json:"applied_rev"`
	AppliedApps     []string `json:"applied_apps"`
	Tracked         []string `json:"tracked"`
	RestartCount    int      `json:"restart_count"`
	EngineStartedAt string   `json:"engine_started_at"`
	LastChangeAt    string   `json:"last_change_at"`
	LastError       string   `json:"last_error"`
	EngineLastError string   `json:"engine_last_error"`
	SelectedProxy   string   `json:"selected_proxy"`
	HeartbeatAt     string   `json:"heartbeat_at"`
	DaemonStartedAt string   `json:"daemon_started_at"`
}

func emptyStatusData() StatusData {
	return StatusData{
		Version: Version,
		Module:  ModuleID,
		Daemon: DaemonStatus{
			PID: 0,
		},
		Engine: EngineStatus{
			TunInterface: paths.TunInterface,
			CoreVersion:  BundledMihomo,
			Mode:         "global",
			ExitChain:    []string{},
		},
		Auto: AutoStatus{
			Tracked:      []string{},
			PollIdleMs:   int(pollIdle / time.Millisecond),
			PollActiveMs: int(pollActive / time.Millisecond),
		},
		Source:           SourceView{},
		SelectedPackages: []string{},
		Logs: LogsInfo{
			Service: paths.ServiceLog,
			Mihomo:  paths.MihomoLog,
		},
	}
}
