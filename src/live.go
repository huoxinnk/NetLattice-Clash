package main

import (
	"context"
	"encoding/json"
	"os"
	"time"
)

func fileExistsNonEmpty(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

// fillEngineStatus overlays live process/API observations onto es. It does not
// touch StartedAt, RestartCount or LastError, which are owned by the supervisor
// and persisted state.
func fillEngineStatus(es *EngineStatus) {
	pid := engineRunningPID()
	es.Running = pid > 0
	es.PID = pid
	es.TunInterface = paths.TunInterface
	es.TunPresent = tunPresent()
	es.Mode = "global"
	if es.CoreVersion == "" {
		es.CoreVersion = BundledMihomo
	}
	if es.ExitChain == nil {
		es.ExitChain = []string{}
	}
	if !es.Running {
		es.Ready = false
		es.CurrentProxy = ""
		es.EffectiveProxy = ""
		es.ExitChain = []string{}
		return
	}
	api, err := newMihomoAPI()
	if err != nil {
		es.Ready = false
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
	defer cancel()
	versionOK := false
	if version, err := api.Version(ctx); err == nil {
		versionOK = true
		if version.Version != "" {
			es.CoreVersion = version.Version
		}
	} else if es.CoreVersion == "" {
		es.CoreVersion = BundledMihomo
	}
	current, effective, chain, _, proxyErr := liveProxyData(ctx)
	if proxyErr == nil {
		es.CurrentProxy = current
		es.EffectiveProxy = effective
		es.ExitChain = chain
		if es.ExitChain == nil {
			es.ExitChain = []string{}
		}
	}
	es.Ready = es.Running && es.TunPresent && versionOK && proxyErr == nil
}

// buildStatusForCLI reads the daemon-published snapshot, overlays live process
// observations and current settings, and applies the documented error
// precedence. It is the implementation of `ui status`.
func buildStatusForCLI() (StatusData, error) {
	data := emptyStatusData()
	if raw, err := os.ReadFile(paths.StatusFile); err == nil {
		_ = json.Unmarshal(raw, &data)
	} else if !os.IsNotExist(err) {
		// A corrupt/locked status file should not break the main overview.
		data = emptyStatusData()
	}
	settings, err := loadSettings()
	if err != nil {
		return data, err
	}
	baseConfigured := fileExistsNonEmpty(paths.BaseFile)
	data.Version = Version
	data.Module = ModuleID
	data.Source = settings.sourceSummary(baseConfigured)
	data.SelectedProxy = settings.SelectedProxy
	data.SelectedPackages = append([]string{}, settings.SelectedPackages...)
	if data.SelectedPackages == nil {
		data.SelectedPackages = []string{}
	}
	data.Auto.SelectedCount = len(settings.SelectedPackages)
	data.Auto.PollIdleMs = int(pollIdle / time.Millisecond)
	data.Auto.PollActiveMs = int(pollActive / time.Millisecond)
	if data.Auto.Tracked == nil {
		data.Auto.Tracked = []string{}
	}
	data.Logs = LogsInfo{Service: paths.ServiceLog, Mihomo: paths.MihomoLog}
	if data.Engine.ExitChain == nil {
		data.Engine.ExitChain = []string{}
	}
	fileLastError := data.LastError

	if pid := daemonRunningPID(); pid > 0 {
		data.Daemon.Running = true
		data.Daemon.PID = pid
	} else {
		data.Daemon.Running = false
		data.Daemon.PID = 0
		data.Daemon.LastError = "后台服务未运行，请重启设备或重新安装模块"
		data.Auto.ForegroundPackage = ""
		data.Auto.Tracked = []string{}
	}

	// fillEngineStatus resets current/ready fields. Keep persisted fields.
	fillEngineStatus(&data.Engine)
	if !data.Engine.Running {
		data.Engine.StartedAt = ""
	}
	// A shutdown deadline or probe lease is only meaningful while both the
	// daemon that owns the timer and the engine it will stop are alive. Drop
	// any stale state from the published snapshot instead of leaking it to the
	// UI.
	if !data.Daemon.Running || !data.Engine.Running {
		data.Auto.ShutdownPending = false
		data.Auto.ShutdownAt = ""
		data.Auto.ProbeActive = false
		data.Auto.ProbeUntil = ""
	}

	if !data.Daemon.Running {
		data.LastError = data.Daemon.LastError
	} else if data.Daemon.LastError != "" {
		data.LastError = data.Daemon.LastError
	} else if data.Engine.LastError != "" {
		data.LastError = data.Engine.LastError
	} else if fileLastError != "" {
		data.LastError = fileLastError
	} else {
		data.LastError = ""
	}
	return data, nil
}
