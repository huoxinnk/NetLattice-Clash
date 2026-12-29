//go:build !windows

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type androidProber struct{}

func (androidProber) ForegroundPackage() (string, error) {
	return foregroundPackage()
}

func (androidProber) RunningPackages(pkgs []string) (map[string]bool, error) {
	return runningPackages(pkgs)
}

type daemonState struct {
	eng      *MihomoEngine
	sup      *Supervisor
	settings Settings
	prober   Prober

	startedAt time.Time
	heartbeat time.Time

	loadErr   string
	configErr string

	baseFP string
	selFP  string

	appliedSelection string
	selectionErr     string
	engineStartedAt  time.Time

	lastStatusJSON []byte
	lastStateJSON  []byte
	lastSelErrLog  string
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func fileFingerprint(path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%d:%d", info.ModTime().UnixNano(), info.Size())
}

func selectedFingerprint(packages []string) string {
	return sha256Hex([]byte(strings.Join(dedupeSorted(packages), "\n")))
}

func (d *daemonState) setConfigErr(message string) {
	if message == d.configErr {
		return
	}
	d.configErr = message
	if message != "" {
		log.Printf("%s", message)
	}
}

func (d *daemonState) setSelectionErr(message string) {
	if message == d.selectionErr {
		return
	}
	d.selectionErr = message
	if message != "" && message != d.lastSelErrLog {
		log.Printf("%s", message)
		d.lastSelErrLog = message
	}
}

func (d *daemonState) rebuildFromDisk(force bool) {
	info, statErr := os.Stat(paths.BaseFile)
	if statErr != nil || !info.Mode().IsRegular() {
		if d.sup.ConfigRev != "" || d.baseFP != "" {
			log.Printf("base config is missing; stopping engine until a config is imported")
		}
		d.baseFP = ""
		d.selFP = selectedFingerprint(d.settings.SelectedPackages)
		d.sup.ConfigRev = ""
		d.sup.Selected = d.settings.selectedSet()
		d.sup.ResetForConfigChange()
		d.setConfigErr("")
		return
	}
	if info.Size() == 0 {
		d.sup.ConfigRev = ""
		d.baseFP = ""
		d.selFP = selectedFingerprint(d.settings.SelectedPackages)
		d.sup.Selected = d.settings.selectedSet()
		d.sup.ResetForConfigChange()
		d.setConfigErr("当前 Clash 配置文件为空")
		return
	}
	baseFP := fileFingerprint(paths.BaseFile)
	selFP := selectedFingerprint(d.settings.SelectedPackages)
	runtimeOK := fileExistsNonEmpty(paths.RuntimeConfig)
	secretOK := fileExistsNonEmpty(paths.SecretFile)
	if !force && baseFP == d.baseFP && selFP == d.selFP && runtimeOK && secretOK {
		return
	}
	base, err := os.ReadFile(paths.BaseFile)
	if err != nil {
		d.setConfigErr("读取 Clash 配置失败：" + errorMessage(err))
		return
	}
	secret, err := loadOrCreateSecret()
	if err != nil {
		d.setConfigErr("准备控制器密钥失败：" + errorMessage(err))
		return
	}
	runtime, err := buildRuntimeConfig(base, d.settings.SelectedPackages, d.settings.SelectedProxy, secret, paths.TunInterface, paths.ControllerAddr)
	if err != nil {
		d.setConfigErr("生成运行时配置失败：" + errorMessage(err))
		return
	}
	if err := atomicWriteFile(paths.RuntimeConfig, runtime, 0o600); err != nil {
		d.setConfigErr("写入运行时配置失败：" + errorMessage(err))
		return
	}
	rev := sha256Hex(runtime)
	d.sup.ConfigRev = rev
	d.sup.Selected = d.settings.selectedSet()
	d.sup.SelectedProxy = d.settings.SelectedProxy
	d.sup.ResetForConfigChange()
	d.baseFP = baseFP
	d.selFP = selFP
	d.setConfigErr("")
	log.Printf("runtime config rebuilt rev=%s selected=%d", rev[:12], len(d.settings.SelectedPackages))
}

func parseStoredTime(value string) time.Time {
	if value == "" {
		return time.Time{}
	}
	t, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return time.Time{}
	}
	return t
}

func (d *daemonState) restorePersisted() {
	if !d.eng.Running() {
		removeFile(paths.EnginePID)
		return
	}
	raw, err := os.ReadFile(paths.StateFile)
	if err != nil {
		log.Printf("engine pid exists but no prior state; tracked apps will not be adopted")
		return
	}
	var st PersistedState
	if err := json.Unmarshal(raw, &st); err != nil {
		log.Printf("ignoring corrupt persisted state: %v", err)
		return
	}
	d.sup.AppliedRev = st.AppliedRev
	d.sup.AppliedApps = append([]string(nil), st.AppliedApps...)
	d.sup.RestartCount = st.RestartCount
	d.sup.LastError = st.EngineLastError
	d.sup.LastChangeAt = parseStoredTime(st.LastChangeAt)
	d.appliedSelection = st.SelectedProxy
	d.engineStartedAt = parseStoredTime(st.EngineStartedAt)
	tracked := map[string]time.Time{}
	for _, pkg := range st.Tracked {
		if validPackageName(pkg) {
			tracked[pkg] = time.Now()
		}
	}
	d.sup.Tracked = tracked
	log.Printf("adopted running engine pid=%d tracked=%d rev=%s", parsePIDFile(paths.EnginePID), len(tracked), d.sup.AppliedRev)
}

func (d *daemonState) snapshot() StatusData {
	data := emptyStatusData()
	daemonErr := redactSensitiveText(firstNonEmpty(d.loadErr, d.configErr))
	data.Daemon = DaemonStatus{
		Running:         true,
		PID:             os.Getpid(),
		StartedAt:       formatTime(d.startedAt),
		HeartbeatAt:     formatTime(d.heartbeat),
		LastError:       daemonErr,
		ForegroundError: d.sup.ForegroundErr,
	}
	data.Auto = autoStatusFor(d.sup, len(d.settings.SelectedPackages))
	data.Source = d.settings.sourceSummary(fileExistsNonEmpty(paths.BaseFile))
	data.SelectedProxy = d.settings.SelectedProxy
	data.SelectedPackages = append([]string(nil), d.settings.SelectedPackages...)
	if data.SelectedPackages == nil {
		data.SelectedPackages = []string{}
	}
	data.Logs = LogsInfo{Service: paths.ServiceLog, Mihomo: paths.MihomoLog}

	fillEngineStatus(&data.Engine)
	data.Engine.RestartCount = d.sup.RestartCount
	if data.Engine.Running {
		data.Engine.StartedAt = formatTime(d.engineStartedAt)
	} else {
		data.Engine.StartedAt = ""
	}
	engineErr := redactSensitiveText(d.sup.LastError)
	if engineErr == "" {
		engineErr = redactSensitiveText(d.selectionErr)
	}
	data.Engine.LastError = engineErr
	data.LastError = firstNonEmpty(daemonErr, engineErr)
	return data
}

func (d *daemonState) persistState() {
	daemonErr := redactSensitiveText(firstNonEmpty(d.loadErr, d.configErr))
	engineErr := redactSensitiveText(d.sup.LastError)
	if engineErr == "" {
		engineErr = redactSensitiveText(d.selectionErr)
	}
	st := PersistedState{
		ConfigRev:       d.sup.ConfigRev,
		AppliedRev:      d.sup.AppliedRev,
		AppliedApps:     append([]string(nil), d.sup.AppliedApps...),
		Tracked:         d.sup.TrackedPackages(),
		RestartCount:    d.sup.RestartCount,
		EngineStartedAt: formatTime(d.engineStartedAt),
		LastChangeAt:    formatTime(d.sup.LastChangeAt),
		LastError:       firstNonEmpty(daemonErr, engineErr),
		EngineLastError: engineErr,
		SelectedProxy:   d.appliedSelection,
		HeartbeatAt:     formatTime(d.heartbeat),
		DaemonStartedAt: formatTime(d.startedAt),
	}
	raw, err := json.Marshal(st)
	if err != nil {
		return
	}
	if string(raw) == string(d.lastStateJSON) && fileExistsNonEmpty(paths.StateFile) {
		return
	}
	if err := atomicWriteFile(paths.StateFile, raw, 0o600); err == nil {
		d.lastStateJSON = raw
	}
}

func (d *daemonState) publishStatus(force bool) {
	now := time.Now()
	heartbeatChanged := false
	if d.heartbeat.IsZero() || force || now.Sub(d.heartbeat) >= 5*time.Second {
		d.heartbeat = now
		heartbeatChanged = true
	}
	data := d.snapshot()
	raw, err := json.Marshal(data)
	if err != nil {
		return
	}
	changed := !bytesEqual(raw, d.lastStatusJSON)
	if changed || heartbeatChanged || !fileExistsNonEmpty(paths.StatusFile) {
		if err := atomicWriteFile(paths.StatusFile, raw, 0o600); err == nil {
			d.lastStatusJSON = raw
		}
	}
	d.persistState()
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func appendUnique(items []string, item string) []string {
	for _, existing := range items {
		if existing == item {
			return items
		}
	}
	return append(items, item)
}

// applyProbeRequest consumes a CLI-written probe lease request before the
// supervisor tick. Running it first lets a request that arrives during the
// shutdown grace cancel the pending stop in this same tick.
func (d *daemonState) applyProbeRequest(now time.Time) {
	until, ok := consumeProbeRequest(now)
	if !ok {
		return
	}
	d.sup.ProbeUntil = latestProbeUntil(d.sup.ProbeUntil, until)
	log.Printf("probe lease accepted until %s", formatTime(d.sup.ProbeUntil))
}

func (d *daemonState) tick() {
	d.applyProbeRequest(time.Now())
	if s, err := loadSettings(); err != nil {
		d.loadErr = "读取设置失败：" + errorMessage(err)
	} else {
		d.loadErr = ""
		d.settings = s
		d.sup.SelectedProxy = s.SelectedProxy
	}
	// If there is no usable runtime config, keep the selected list in sync so
	// that importing a config later starts with the current choice.
	if d.sup.ConfigRev == "" {
		d.sup.Selected = d.settings.selectedSet()
	}
	d.rebuildFromDisk(false)
	if d.sup.ConfigRev == "" {
		d.sup.Selected = d.settings.selectedSet()
	}

	prevStarted := d.eng.StartedAt()
	d.sup.Tick()
	afterRunning := d.eng.Running()
	startedNow := d.eng.StartedAt()
	if afterRunning {
		if !startedNow.IsZero() {
			if !startedNow.Equal(prevStarted) {
				// A fresh Start already applied the saved selection (or its
				// fallback), so do not immediately issue a redundant PUT.
				d.appliedSelection = d.sup.SelectedProxy
				d.setSelectionErr("")
			}
			d.engineStartedAt = startedNow
		}
	} else {
		d.engineStartedAt = time.Time{}
		d.appliedSelection = ""
		d.setSelectionErr("")
	}

	// If the supervisor fell back to another exit, persist it if no newer
	// WebUI write raced us. Otherwise adopt the newer file selection.
	if d.sup.SelectedProxy != d.settings.SelectedProxy {
		oldSelection := d.settings.SelectedProxy
		if latest, err := loadSettings(); err == nil {
			if latest.SelectedProxy == oldSelection {
				latest.SelectedProxy = d.sup.SelectedProxy
				if err := saveSettings(latest); err == nil {
					d.settings = latest
					d.appliedSelection = d.sup.SelectedProxy
					d.setSelectionErr("")
				} else {
					d.setSelectionErr("保存默认出口失败：" + errorMessage(err))
				}
			} else {
				d.settings = latest
				d.sup.SelectedProxy = latest.SelectedProxy
			}
		}
	}

	if afterRunning {
		want := d.settings.SelectedProxy
		if want != "" && want != d.appliedSelection {
			if err := d.eng.ApplySelection(want); err != nil {
				d.setSelectionErr("切换出口失败：" + sanitizeOneLine(err.Error(), 200))
			} else {
				d.appliedSelection = want
				d.setSelectionErr("")
			}
		} else if want == d.appliedSelection {
			d.setSelectionErr("")
		}
	}

	d.publishStatus(false)
}

func runDaemon() error {
	if err := paths.ensure(); err != nil {
		return err
	}
	lock, err := acquireDaemonLock()
	if err != nil {
		if errors.Is(err, errDaemonAlreadyRunning) {
			log.Printf("daemon already running; exiting this instance")
			return nil
		}
		return err
	}
	defer releaseDaemonLock(lock)
	if err := writePIDFile(paths.DaemonPID, os.Getpid()); err != nil {
		return err
	}
	now := time.Now()
	d := &daemonState{
		eng:       newMihomoEngine(),
		prober:    androidProber{},
		startedAt: now,
		heartbeat: now,
		settings:  defaultSettings(),
	}
	d.sup = newSupervisor(d.eng, d.prober)
	d.sup.Logf = log.Printf
	defer removeFile(paths.DaemonPID)
	log.Printf("NetLattice Clash daemon starting pid=%d version=%s mihomo=%s timezone=%s (UTC%s)",
		os.Getpid(), Version, BundledMihomo, time.Local.String(), time.Now().Format("-07:00"))

	if s, err := loadSettings(); err != nil {
		d.loadErr = "读取设置失败：" + errorMessage(err)
		log.Printf("%s", d.loadErr)
	} else {
		d.settings = s
	}
	d.sup.SelectedProxy = d.settings.SelectedProxy
	d.rebuildFromDisk(true)
	d.restorePersisted()

	sigCh := make(chan os.Signal, 4)
	signal.Notify(sigCh, syscall.SIGHUP, syscall.SIGTERM, syscall.SIGINT)
	defer signal.Stop(sigCh)

	d.publishStatus(true)
	webUIStop := make(chan struct{})
	defer close(webUIStop)
	go watchWebUIRequests(webUIStop)
	for {
		d.tick()
		wait := pollIdle
		if d.eng.Running() || len(d.sup.Tracked) > 0 {
			wait = pollActive
		}
		timer := time.NewTimer(wait)
		select {
		case sig := <-sigCh:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			if sig == syscall.SIGHUP {
				continue
			}
			log.Printf("daemon stopping on signal %v", sig)
			if d.eng.Running() {
				if err := d.eng.Stop(); err != nil {
					log.Printf("stop engine during shutdown: %v", err)
				}
			}
			removeFile(paths.DaemonPID)
			return nil
		case <-timer.C:
		}
	}
}
