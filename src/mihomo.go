package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	delayTestURL     = "https://www.gstatic.com/generate_204"
	delayTestTimeout = 5000
)

type apiVersion struct {
	Version string `json:"version"`
	Meta    bool   `json:"meta"`
}

type apiHistory struct {
	Time  string `json:"time"`
	Delay int    `json:"delay"`
}

type apiProxy struct {
	Name         string       `json:"name"`
	Type         string       `json:"type"`
	Now          string       `json:"now"`
	All          []string     `json:"all"`
	Alive        bool         `json:"alive"`
	History      []apiHistory `json:"history"`
	ProviderName string       `json:"provider-name"`
}

type apiProvider struct {
	Name        string     `json:"name"`
	VehicleType string     `json:"vehicleType"`
	Proxies     []apiProxy `json:"proxies"`
}

type mihomoAPI struct {
	addr   string
	secret string
	client *http.Client
}

func newMihomoAPI() (*mihomoAPI, error) {
	secret, err := os.ReadFile(paths.SecretFile)
	if err != nil {
		return nil, fmt.Errorf("读取控制器密钥失败: %w", err)
	}
	trimmed := strings.TrimSpace(string(secret))
	if trimmed == "" {
		return nil, errors.New("控制器密钥为空")
	}
	dialer := &net.Dialer{Timeout: 1500 * time.Millisecond}
	transport := &http.Transport{
		Proxy:               nil, // always talk to the local controller directly
		DialContext:         dialer.DialContext,
		MaxIdleConns:        4,
		IdleConnTimeout:     20 * time.Second,
		TLSHandshakeTimeout: 2 * time.Second,
	}
	client := &http.Client{Transport: transport, Timeout: 20 * time.Second}
	return &mihomoAPI{addr: paths.ControllerAddr, secret: trimmed, client: client}, nil
}

func (a *mihomoAPI) do(ctx context.Context, method, path string, body any) (int, []byte, error) {
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = strings.NewReader(string(encoded))
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://"+a.addr+path, reader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+a.secret)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

func apiStatusError(status int, body []byte) error {
	detail := strings.TrimSpace(strings.ToValidUTF8(string(body), "�"))
	if len(detail) > 240 {
		detail = detail[:240]
	}
	if detail == "" {
		return fmt.Errorf("controller returned HTTP %d", status)
	}
	return fmt.Errorf("controller returned HTTP %d: %s", status, detail)
}

func (a *mihomoAPI) Version(ctx context.Context) (apiVersion, error) {
	var out apiVersion
	status, body, err := a.do(ctx, http.MethodGet, "/version", nil)
	if err != nil {
		return out, err
	}
	if status != http.StatusOK {
		return out, apiStatusError(status, body)
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, err
	}
	return out, nil
}

func (a *mihomoAPI) Global(ctx context.Context) (apiProxy, error) {
	var out apiProxy
	status, body, err := a.do(ctx, http.MethodGet, "/proxies/GLOBAL", nil)
	if err != nil {
		return out, err
	}
	if status != http.StatusOK {
		return out, apiStatusError(status, body)
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, err
	}
	return out, nil
}

// ProxyProviders fetches provider-owned nodes. Mihomo v1.19.36 does not expose
// provider nodes in /proxies (GET /proxies/<provider-node> returns 404); they
// only appear inside /providers/proxies and in GLOBAL.all. Provider nodes are
// still valid GLOBAL selections, so the controller merges both sources.
func (a *mihomoAPI) ProxyProviders(ctx context.Context) (map[string]apiProxy, error) {
	out := map[string]apiProxy{}
	status, body, err := a.do(ctx, http.MethodGet, "/providers/proxies", nil)
	if err != nil {
		return out, err
	}
	if status != http.StatusOK {
		return out, apiStatusError(status, body)
	}
	var wrapped struct {
		Providers map[string]apiProvider `json:"providers"`
	}
	if err := json.Unmarshal(body, &wrapped); err != nil {
		return out, err
	}
	for providerName, provider := range wrapped.Providers {
		for _, proxy := range provider.Proxies {
			name := proxy.Name
			if name == "" {
				continue
			}
			if _, exists := out[name]; exists {
				continue
			}
			if proxy.ProviderName == "" {
				proxy.ProviderName = provider.Name
			}
			if proxy.ProviderName == "" {
				proxy.ProviderName = providerName
			}
			out[name] = proxy
		}
	}
	return out, nil
}

// AllProxies merges /proxies with provider-owned nodes from /providers/proxies.
// Inline nodes, strategy groups, and built-ins keep their /proxies entries.
func (a *mihomoAPI) AllProxies(ctx context.Context) (map[string]apiProxy, error) {
	out, err := a.Proxies(ctx)
	if err != nil {
		return nil, err
	}
	provided, err := a.ProxyProviders(ctx)
	if err != nil {
		// Some older/custom builds may not expose provider routes. Inline
		// configs should still work; provider nodes will simply be unavailable.
		return out, nil
	}
	for name, proxy := range provided {
		if _, exists := out[name]; !exists {
			out[name] = proxy
		}
	}
	return out, nil
}

func (a *mihomoAPI) Proxies(ctx context.Context) (map[string]apiProxy, error) {
	out := map[string]apiProxy{}
	status, body, err := a.do(ctx, http.MethodGet, "/proxies", nil)
	if err != nil {
		return out, err
	}
	if status != http.StatusOK {
		return out, apiStatusError(status, body)
	}
	// Mihomo v1.19.36 wraps the map: {"proxies": {"DIRECT": {...}, ...}}.
	// Older releases returned the map directly. Support both shapes because
	// the bundled version may be upgraded independently of this controller.
	var wrapped struct {
		Proxies map[string]apiProxy `json:"proxies"`
	}
	if err := json.Unmarshal(body, &wrapped); err == nil && wrapped.Proxies != nil {
		return wrapped.Proxies, nil
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, err
	}
	return out, nil
}

func (a *mihomoAPI) SetGlobal(ctx context.Context, name string) error {
	status, body, err := a.do(ctx, http.MethodPut, "/proxies/GLOBAL", map[string]string{"name": name})
	if err != nil {
		return err
	}
	if status != http.StatusNoContent && status != http.StatusOK {
		return apiStatusError(status, body)
	}
	return nil
}

func (a *mihomoAPI) GroupDelay(ctx context.Context, group string) (map[string]int, error) {
	values := url.Values{}
	values.Set("url", delayTestURL)
	values.Set("timeout", strconv.Itoa(delayTestTimeout))
	path := "/group/" + url.PathEscape(group) + "/delay?" + values.Encode()
	status, body, err := a.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, apiStatusError(status, body)
	}
	out := map[string]int{}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ProxyDelay measures a single node or strategy group through the controller.
// GLOBAL's /group/GLOBAL/delay endpoint in v1.19.36 can return only DIRECT
// because it times out proxy groups, so the WebUI tests individual nodes via
// this endpoint instead.
func (a *mihomoAPI) ProxyDelay(ctx context.Context, name, providerName string) (int, error) {
	values := url.Values{}
	values.Set("url", delayTestURL)
	values.Set("timeout", strconv.Itoa(delayTestTimeout))
	path := "/proxies/" + url.PathEscape(name) + "/delay?" + values.Encode()
	if providerName != "" {
		// Provider nodes are only addressable through the provider healthcheck
		// route; /proxies/<name>/delay returns 404 for them.
		path = "/providers/proxies/" + url.PathEscape(providerName) + "/" + url.PathEscape(name) + "/healthcheck?" + values.Encode()
	}
	status, body, err := a.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return 0, err
	}
	if status != http.StatusOK {
		return 0, apiStatusError(status, body)
	}
	var out struct {
		Delay int `json:"delay"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return 0, err
	}
	return out.Delay, nil
}

// liveOptions filters built-in pseudo proxies out of GLOBAL.all, classifies
// strategy groups and nodes, and orders groups before nodes.
func liveOptions(proxies map[string]apiProxy, global apiProxy) []ProxyOption {
	groups := make([]ProxyOption, 0, 8)
	nodes := make([]ProxyOption, 0, 16)
	seen := map[string]bool{}
	for _, name := range global.All {
		if name == "" || seen[name] || builtinProxyNames[name] {
			continue
		}
		proxy, ok := proxies[name]
		if !ok {
			continue
		}
		typ := proxy.Type
		if typ == "" {
			typ = "Proxy"
		}
		if isBuiltinOption(name, typ) {
			continue
		}
		seen[name] = true
		opt := ProxyOption{Name: name, Type: typ, Selected: name == global.Now}
		opt.ProviderName = proxy.ProviderName
		if isGroupType(typ) {
			opt.Kind = "group"
			groups = append(groups, opt)
			continue
		}
		opt.Kind = "node"
		alive := proxy.Alive
		opt.Alive = &alive
		if len(proxy.History) > 0 {
			delay := proxy.History[len(proxy.History)-1].Delay
			opt.Delay = &delay
		}
		nodes = append(nodes, opt)
	}
	out := make([]ProxyOption, 0, len(groups)+len(nodes))
	out = append(out, groups...)
	out = append(out, nodes...)
	return out
}

// effectiveChain follows a GLOBAL selection through strategy groups.
func effectiveChain(proxies map[string]apiProxy, global apiProxy) (current, effective string, chain []string) {
	current = global.Now
	if current == "" {
		return "", "", nil
	}
	chain = []string{"GLOBAL"}
	visited := map[string]bool{"GLOBAL": true, "": true}
	name := current
	for {
		if visited[name] {
			break
		}
		visited[name] = true
		chain = append(chain, name)
		effective = name
		proxy, ok := proxies[name]
		if !ok {
			break
		}
		if !(isGroupType(proxy.Type) || proxy.Type == "Compatible") {
			break
		}
		next := proxy.Now
		if next == "" || visited[next] {
			break
		}
		name = next
	}
	return current, effective, chain
}

func liveProxyData(ctx context.Context) (current, effective string, chain []string, options []ProxyOption, err error) {
	api, err := newMihomoAPI()
	if err != nil {
		return "", "", nil, nil, err
	}
	proxies, err := api.AllProxies(ctx)
	if err != nil {
		return "", "", nil, nil, err
	}
	global, err := api.Global(ctx)
	if err != nil {
		return "", "", nil, nil, err
	}
	current, effective, chain = effectiveChain(proxies, global)
	options = liveOptions(proxies, global)
	return current, effective, chain, options, nil
}

type ProxyOption struct {
	Name         string `json:"name"`
	Kind         string `json:"kind"`
	Type         string `json:"type"`
	Selected     bool   `json:"selected"`
	Alive        *bool  `json:"alive,omitempty"`
	Delay        *int   `json:"delay,omitempty"`
	ProviderName string `json:"-"`
}

type MihomoEngine struct {
	mu           sync.Mutex
	cmd          *exec.Cmd
	done         chan struct{}
	pid          int
	startedAt    time.Time
	selected     string
	usedFallback bool
}

func newMihomoEngine() *MihomoEngine {
	return &MihomoEngine{}
}

func (e *MihomoEngine) Running() bool {
	if e.pid > 0 {
		return ownedMihomoPID(e.pid)
	}
	return engineRunningPID() > 0
}

func rotateLog(path string, maxBytes int64) {
	info, err := os.Stat(path)
	if err != nil || info.Size() <= maxBytes {
		return
	}
	old := path + ".1"
	_ = os.Remove(old)
	_ = os.Rename(path, old)
}

func tailFileText(path string, max int) string {
	text, _, _ := tailTextFile(path, 8192, 0)
	text = strings.TrimSpace(text)
	if len(text) > max {
		text = text[len(text)-max:]
	}
	return text
}

func (e *MihomoEngine) Start(spec EngineSpec) (EngineStartResult, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	result := EngineStartResult{}
	if len(spec.Packages) == 0 {
		// Fail closed: never create a TUN without an explicit app allowlist.
		return result, errors.New("没有可捕获的选中应用，拒绝启动 TUN")
	}
	if installed, checkErr := installedPackagesSet(); checkErr != nil {
		return result, fmt.Errorf("无法校验已安装应用，拒绝启动 TUN: %w", checkErr)
	} else {
		resolvable := 0
		for _, pkg := range spec.Packages {
			if installed[pkg] {
				resolvable++
			}
		}
		if resolvable == 0 {
			// If every include-package entry is unresolvable, Mihomo/sing-tun
			// would install no UID exclusions and capture every local app.
			return result, errors.New("选中应用均未安装或无法解析，拒绝启动 TUN")
		}
	}

	if existing := engineRunningPID(); existing > 0 {
		// The supervisor avoids this path, but if a stale/racing caller reaches
		// it, never run two TUNs at once.
		return result, fmt.Errorf("Mihomo 已在运行 (pid %d)", existing)
	}
	removeFile(paths.EnginePID)
	if _, err := os.Stat(paths.RuntimeConfig); err != nil {
		return result, cliErr("not_configured", "尚未生成运行时配置")
	}
	info, err := os.Stat(paths.MihomoPath)
	if err != nil || info.IsDir() {
		return result, cliErr("core_unavailable", "Mihomo 内核文件不存在")
	}
	log.Printf("engine starting: selected_packages=%d tun_stack=%s table=%d rule=%d",
		len(spec.Packages), runtimeTunStack, runtimeIPRoute2TableIndex, runtimeIPRoute2RuleIndex)

	if err := paths.ensure(); err != nil {
		return result, err
	}
	rotateLog(paths.MihomoLog, 2<<20)
	logFile, err := os.OpenFile(paths.MihomoLog, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return result, fmt.Errorf("打开 Mihomo 日志失败: %w", err)
	}
	cmd := exec.Command(paths.MihomoPath, "-d", paths.RuntimeDir, "-f", paths.RuntimeConfig)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.Stdin = nil
	if err := cmd.Start(); err != nil {
		_ = logFile.Close()
		return result, fmt.Errorf("启动 Mihomo 失败: %w", err)
	}
	_ = logFile.Close()
	pid := cmd.Process.Pid
	e.cmd = cmd
	e.done = make(chan struct{})
	e.pid = pid
	e.startedAt = time.Now()
	done := e.done
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	if err := writePIDFile(paths.EnginePID, pid); err != nil {
		e.stopLocked()
		return result, fmt.Errorf("写入引擎 PID 失败: %w", err)
	}

	deadline := time.Now().Add(12 * time.Second)
	var ready bool
	for time.Now().Before(deadline) {
		if !e.commandAlive() {
			break
		}
		api, apiErr := newMihomoAPI()
		if apiErr == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
			_, versionErr := api.Version(ctx)
			cancel()
			if versionErr == nil && tunPresent() {
				ready = true
				break
			}
		}
		time.Sleep(180 * time.Millisecond)
	}
	if !ready {
		detail := redactSensitiveText(tailFileText(paths.MihomoLog, 1000))
		_ = e.stopLocked()
		if detail != "" {
			return result, fmt.Errorf("Mihomo 启动超时或 TUN 未就绪: %s", detail)
		}
		return result, errors.New("Mihomo 启动超时或 TUN 未就绪")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	api, err := newMihomoAPI()
	if err != nil {
		_ = e.stopLocked()
		return result, err
	}
	proxies, err := api.AllProxies(ctx)
	if err != nil {
		_ = e.stopLocked()
		return result, fmt.Errorf("读取代理列表失败: %w", err)
	}
	global, err := api.Global(ctx)
	if err != nil {
		_ = e.stopLocked()
		return result, fmt.Errorf("读取 GLOBAL 组失败: %w", err)
	}
	options := liveOptions(proxies, global)
	if len(options) == 0 {
		_ = e.stopLocked()
		return result, errors.New("配置中没有可用代理或策略组（已过滤 DIRECT/REJECT 等内置项）")
	}
	allowed := make(map[string]bool, len(options))
	for _, option := range options {
		allowed[option.Name] = true
	}
	chosen := spec.SelectedProxy
	fallback := false
	if chosen == "" || !allowed[chosen] {
		chosen = ""
		// Prefer a concrete node for predictable exit behaviour; a strategy
		// group is still a valid fallback when only providers are configured.
		for _, option := range options {
			if option.Kind == "node" {
				chosen = option.Name
				break
			}
		}
		if chosen == "" {
			chosen = options[0].Name
		}
		fallback = true
	}
	if err := api.SetGlobal(ctx, chosen); err != nil {
		_ = e.stopLocked()
		return result, fmt.Errorf("设置 GLOBAL 出口失败: %w", err)
	}
	_, effective, chain := effectiveChain(proxies, apiProxy{Now: chosen})
	if effective == "" {
		effective = chosen
	}
	log.Printf("engine GLOBAL exit applied: now=%s effective=%s chain=%s fallback=%v",
		chosen, effective, strings.Join(chain, " > "), fallback)
	if effective == "DIRECT" || effective == "REJECT" || effective == "REJECT-DROP" {
		log.Printf("engine warning: GLOBAL effective exit is %s (not a proxy)", effective)
	}
	e.selected = chosen
	e.usedFallback = fallback
	return EngineStartResult{
		ChosenProxy:  chosen,
		UsedFallback: fallback,
		PID:          pid,
	}, nil
}

func (e *MihomoEngine) commandAlive() bool {
	if e.cmd == nil || e.done == nil {
		return e.pid > 0 && ownedMihomoPID(e.pid)
	}
	select {
	case <-e.done:
		return false
	default:
		return true
	}
}

func waitForPIDGone(pid int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if !processAlive(pid) {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func (e *MihomoEngine) Stop() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.stopLocked()
}

func (e *MihomoEngine) stopLocked() error {
	pid := parsePIDFile(paths.EnginePID)
	if pid <= 0 {
		pid = e.pid
	}
	if pid <= 0 {
		e.clearProcessLocked()
		return nil
	}
	if !ownedMihomoPID(pid) {
		removeFile(paths.EnginePID)
		e.clearProcessLocked()
		return nil
	}
	if err := signalTerminate(pid); err != nil {
		// SIGTERM may have raced with a natural exit; confirm liveness.
		if !processAlive(pid) {
			removeFile(paths.EnginePID)
			e.clearProcessLocked()
			return nil
		}
		return fmt.Errorf("发送 SIGTERM 失败: %w", err)
	}
	if !waitForPIDGone(pid, 8*time.Second) {
		_ = signalKill(pid)
		if !waitForPIDGone(pid, 2*time.Second) {
			return fmt.Errorf("Mihomo 进程未能退出 (pid %d)", pid)
		}
	}
	removeFile(paths.EnginePID)
	// Reap our direct child if we started it.
	if e.done != nil {
		select {
		case <-e.done:
		case <-time.After(1500 * time.Millisecond):
		}
	}
	e.clearProcessLocked()
	// The interface normally disappears as soon as the last TUN fd closes.
	deadline := time.Now().Add(2 * time.Second)
	for tunPresent() && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if tunPresent() {
		return errors.New("Mihomo 已退出，但 TUN 接口仍然存在；建议重启设备")
	}
	return nil
}

func (e *MihomoEngine) clearProcessLocked() {
	e.cmd = nil
	e.done = nil
	e.pid = 0
	e.startedAt = time.Time{}
}

func (e *MihomoEngine) ApplySelection(name string) error {
	if strings.TrimSpace(name) == "" {
		return errUnknownProxy
	}
	api, err := newMihomoAPI()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if err := api.SetGlobal(ctx, name); err != nil {
		return err
	}
	e.mu.Lock()
	e.selected = name
	e.mu.Unlock()
	return nil
}

func (e *MihomoEngine) StartedAt() time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.startedAt
}

func (e *MihomoEngine) ChosenProxy() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.selected
}

func sortOptionsForTest(options []ProxyOption) {
	sort.SliceStable(options, func(i, j int) bool { return options[i].Name < options[j].Name })
}
