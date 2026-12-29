package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	maxSubscriptionBytes = 8 << 20
	maxUploadBytes       = 8 << 20
	maxUploadChunk       = 48 << 10
	uploadTTL            = 10 * time.Minute
)

var defaultSubscriptionUAs = []string{
	"clash.meta",
	"clash-verge/v1.7.7",
	"ClashforWindows/0.20.39",
}

// runtimeValidator is replaceable in tests; production uses the bundled
// Mihomo binary via `mihomo -t`.
var runtimeValidator = validateRuntimeConfig

type successEnvelope struct {
	OK   bool `json:"ok"`
	Data any  `json:"data"`
}

type errorEnvelope struct {
	OK    bool      `json:"ok"`
	Error errorBody `json:"error"`
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeJSONLine(value any) error {
	var buf strings.Builder
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return err
	}
	_, err := io.WriteString(os.Stdout, buf.String())
	return err
}

func writeSuccess(data any) {
	_ = writeJSONLine(successEnvelope{OK: true, Data: data})
}

func writeFailure(err error) {
	message := sanitizeOneLine(redactSensitiveText(errorMessage(err)), 1200)
	if message == "" {
		message = "操作失败"
	}
	_ = writeJSONLine(errorEnvelope{OK: false, Error: errorBody{Code: errorCode(err), Message: message}})
}

func runUI(args []string) (exitCode int) {
	defer func() {
		if recovered := recover(); recovered != nil {
			writeFailure(cliErr("internal_error", "控制器内部错误"))
			exitCode = 1
		}
	}()
	if len(args) == 0 {
		writeFailure(cliErr("unknown_command", "缺少 ui 子命令"))
		return 1
	}
	command := args[0]
	rest := args[1:]
	var data any
	var err error
	switch command {
	case "status":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "status 不接受参数")
			break
		}
		data, err = buildStatusForCLI()
	case "apps":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "apps 不接受参数")
			break
		}
		data, err = handleApps(false)
	case "apps-refresh":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "apps-refresh 不接受参数")
			break
		}
		data, err = handleApps(true)
	case "apps-set":
		if len(rest) > 1 {
			err = cliErr("invalid_argument", "apps-set 最多需要 1 个参数")
			break
		}
		// An empty selection may be represented either by an explicit empty
		// Base64 argument or by omitting it (a trailing separator is stripped
		// by the shell), so accept both.
		encoded := ""
		if len(rest) == 1 {
			encoded = rest[0]
		}
		data, err = handleAppsSet(encoded)
	case "import-url":
		if len(rest) < 1 || len(rest) > 2 {
			err = cliErr("invalid_argument", "import-url 需要 URL，可选 User-Agent")
			break
		}
		rawURL, decodeErr := decodeB64Text(rest[0])
		if decodeErr != nil {
			err = decodeErr
			break
		}
		ua := ""
		if len(rest) == 2 {
			ua, decodeErr = decodeB64Text(rest[1])
			if decodeErr != nil {
				err = decodeErr
				break
			}
		}
		data, err = handleImportURL(rawURL, ua)
	case "subscription-update":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "subscription-update 不接受参数")
			break
		}
		data, err = handleSubscriptionUpdate()
	case "upload-begin":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "upload-begin 不接受参数")
			break
		}
		data, err = handleUploadBegin()
	case "upload-chunk":
		if len(rest) != 2 {
			err = cliErr("invalid_argument", "upload-chunk 需要 uploadId 和分块数据")
			break
		}
		data, err = handleUploadChunk(rest[0], rest[1])
	case "upload-commit":
		if len(rest) != 2 {
			err = cliErr("invalid_argument", "upload-commit 需要 uploadId 和文件名")
			break
		}
		filename, decodeErr := decodeB64Text(rest[1])
		if decodeErr != nil {
			err = decodeErr
			break
		}
		data, err = handleUploadCommit(rest[0], filename)
	case "upload-abort":
		if len(rest) != 1 {
			err = cliErr("invalid_argument", "upload-abort 需要 uploadId")
			break
		}
		data, err = handleUploadAbort(rest[0])
	case "select":
		if len(rest) != 1 {
			err = cliErr("invalid_argument", "select 需要 1 个参数")
			break
		}
		name, decodeErr := decodeB64Text(rest[0])
		if decodeErr != nil {
			err = decodeErr
			break
		}
		data, err = handleSelect(name)
	case "proxies":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "proxies 不接受参数")
			break
		}
		data, err = handleProxies()
	case "delay":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "delay 不接受参数")
			break
		}
		data, err = handleDelay()
	case "logs":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "logs 不接受参数")
			break
		}
		data = handleLogs()
	case "export-logs":
		if len(rest) != 0 {
			err = cliErr("invalid_argument", "export-logs 不接受参数")
			break
		}
		data, err = handleExportLogs()
	case "force-stop":
		if len(rest) != 1 {
			err = cliErr("invalid_argument", "force-stop 需要 1 个应用包名")
			break
		}
		pkg, decodeErr := decodeB64Text(rest[0])
		if decodeErr != nil {
			err = decodeErr
			break
		}
		data, err = handleForceStop(pkg)
	default:
		err = cliErr("unknown_command", "未知的 ui 子命令："+sanitizeOneLine(command, 60))
	}
	if err != nil {
		writeFailure(err)
		return 1
	}
	writeSuccess(data)
	return 0
}

type appView struct {
	PackageName string `json:"packageName"`
	Label       string `json:"label"`
	IsSystem    *bool  `json:"isSystem"`
	Selected    bool   `json:"selected"`
}

type appsData struct {
	Packages       []appView `json:"packages"`
	Selected       []string  `json:"selected"`
	CatalogSource  string    `json:"catalog_source"`
	CatalogWarning string    `json:"catalog_warning"`
}

func handleApps(force bool) (appsData, error) {
	catalog, err := loadAppCatalog(force)
	if err != nil {
		return appsData{}, err
	}
	settings, err := loadSettings()
	if err != nil {
		return appsData{}, err
	}
	selectedSet := settings.selectedSet()
	out := appsData{
		Packages:       make([]appView, 0, len(catalog.Packages)),
		Selected:       append([]string{}, settings.SelectedPackages...),
		CatalogSource:  catalog.Source,
		CatalogWarning: catalog.Warning,
	}
	if out.Selected == nil {
		out.Selected = []string{}
	}
	for _, pkg := range catalog.Packages {
		out.Packages = append(out.Packages, appView{
			PackageName: pkg.PackageName,
			Label:       pkg.Label,
			IsSystem:    pkg.IsSystem,
			Selected:    selectedSet[pkg.PackageName],
		})
	}
	return out, nil
}

func handleAppsSet(encoded string) (map[string]any, error) {
	text, err := decodeB64Text(encoded)
	if err != nil {
		return nil, err
	}
	raw := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	packages := make([]string, 0, len(raw))
	for _, line := range raw {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if !validPackageName(line) {
			return nil, cliErr("invalid_argument", "应用包名不合法："+sanitizeOneLine(line, 120))
		}
		packages = append(packages, line)
	}
	packages = dedupeSorted(packages)
	if len(packages) > 1024 {
		return nil, cliErr("invalid_argument", "一次最多选择 1024 个应用")
	}
	settings, err := loadSettings()
	if err != nil {
		return nil, err
	}
	settings.SelectedPackages = packages
	if err := saveSettings(settings); err != nil {
		return nil, err
	}
	notifyDaemonReload()
	return map[string]any{"selected": packages, "selected_count": len(packages)}, nil
}

func notifyDaemonReload() {
	if pid := daemonRunningPID(); pid > 0 {
		_ = signalReload(pid)
	}
}

type importResult struct {
	Configured    bool   `json:"configured"`
	Type          string `json:"type"`
	Label         string `json:"label"`
	Host          string `json:"host"`
	FileName      string `json:"file_name"`
	UpdatedAt     string `json:"updated_at"`
	SelectedProxy string `json:"selected_proxy"`
}

func importResultFrom(settings Settings) importResult {
	return importResult{
		Configured:    true,
		Type:          settings.Source.Type,
		Label:         settings.sourceSummary(true).Label,
		Host:          safeHost(settings.Source.URL),
		FileName:      settings.Source.FileName,
		UpdatedAt:     settings.Source.UpdatedAt,
		SelectedProxy: settings.SelectedProxy,
	}
}

func validateSubscriptionURL(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return cliErr("invalid_url", "请输入订阅链接")
	}
	if len(raw) > 8192 {
		return cliErr("invalid_url", "订阅链接过长")
	}
	if strings.ContainsAny(raw, "\r\n\t\x00") {
		return cliErr("invalid_url", "订阅链接包含非法字符")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return cliErr("invalid_url", "订阅链接必须是 http 或 https 地址")
	}
	return nil
}

func subscriptionHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = http.ProxyFromEnvironment
	transport.DialContext = subscriptionDialContext
	transport.TLSClientConfig = subscriptionTLSConfig()
	transport.TLSHandshakeTimeout = 10 * time.Second
	transport.ResponseHeaderTimeout = 20 * time.Second
	return &http.Client{
		Transport: transport,
		Timeout:   25 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("too many redirects")
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return errors.New("redirect to unsupported scheme")
			}
			return nil
		},
	}
}

func fetchSubscriptionOnce(ctx context.Context, client *http.Client, rawURL, userAgent string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, cliErr("invalid_url", "订阅链接格式不正确")
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "*/*")
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) {
			return nil, cliErr("download_failed", "下载订阅超时，请检查网络后重试")
		}
		// The raw error embeds the full subscription URL. Redact URL-shaped
		// text and credential pairs, then keep the underlying cause (DNS/TLS/
		// connection) so Android users can see what actually failed.
		cause := sanitizeOneLine(redactSensitiveText(err.Error()), 360)
		return nil, cliErr("download_failed", "下载订阅失败："+cause)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, cliErr("download_failed", fmt.Sprintf("订阅服务器返回 HTTP %d", resp.StatusCode))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxSubscriptionBytes+1))
	if err != nil {
		return nil, cliErr("download_failed", "读取订阅内容失败")
	}
	if len(body) > maxSubscriptionBytes {
		return nil, cliErr("download_too_large", "订阅内容超过 8 MiB 上限")
	}
	if len(body) == 0 {
		return nil, cliErr("not_clash_yaml", "订阅内容为空")
	}
	return body, nil
}

// fetchSubscriptionBody tries the configured UA only, or a short list of
// well-known Clash client UAs when the user did not provide one. A body is
// accepted only if it looks like Clash YAML, so an HTML error page with HTTP
// 200 still triggers the next UA.
func fetchSubscriptionBody(rawURL, customUA string) ([]byte, string, error) {
	if err := validateSubscriptionURL(rawURL); err != nil {
		return nil, "", err
	}
	customUA = strings.TrimSpace(customUA)
	userAgents := defaultSubscriptionUAs
	if customUA != "" {
		userAgents = []string{customUA}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 55*time.Second)
	defer cancel()
	client := subscriptionHTTPClient()
	var lastErr error
	for _, ua := range userAgents {
		body, err := fetchSubscriptionOnce(ctx, client, rawURL, ua)
		if err != nil {
			lastErr = err
			var ce *CLIError
			if errors.As(err, &ce) && ce.Code == "download_too_large" {
				return nil, "", err
			}
			if ctx.Err() != nil {
				break
			}
			continue
		}
		if _, err := inspectBaseConfig(body); err != nil {
			lastErr = err
			continue
		}
		return body, ua, nil
	}
	if lastErr == nil {
		lastErr = cliErr("download_failed", "下载订阅失败，请检查网络连接或订阅地址")
	}
	return nil, "", lastErr
}

func installBase(base []byte, settings Settings, source Source) (importResult, error) {
	offline, err := inspectBaseConfig(base)
	if err != nil {
		return importResult{}, err
	}
	selection := defaultSelection(offline, settings.SelectedProxy)
	secret, err := loadOrCreateSecret()
	if err != nil {
		return importResult{}, cliWrap("save_failed", "无法准备控制器密钥", err)
	}
	runtime, err := buildRuntimeConfig(base, settings.SelectedPackages, selection, secret, paths.TunInterface, paths.ControllerAddr)
	if err != nil {
		return importResult{}, err
	}
	if err := runtimeValidator(runtime, secret); err != nil {
		return importResult{}, err
	}

	oldBase, oldBaseErr := os.ReadFile(paths.BaseFile)
	settings.SelectedProxy = selection
	settings.Source = source
	if err := atomicWriteFile(paths.BaseFile, base, 0o600); err != nil {
		return importResult{}, cliWrap("save_failed", "保存 Clash 配置失败", err)
	}
	if err := saveSettings(settings); err != nil {
		// Best-effort rollback so a failed metadata write cannot leave a new
		// base paired with the old source/selection.
		if oldBaseErr == nil {
			_ = atomicWriteFile(paths.BaseFile, oldBase, 0o600)
		} else {
			_ = os.Remove(paths.BaseFile)
		}
		return importResult{}, err
	}
	notifyDaemonReload()
	return importResultFrom(settings), nil
}

func handleImportURL(rawURL, userAgent string) (importResult, error) {
	if err := validateSubscriptionURL(rawURL); err != nil {
		return importResult{}, err
	}
	settings, err := loadSettings()
	if err != nil {
		return importResult{}, err
	}
	body, usedUA, err := fetchSubscriptionBody(rawURL, userAgent)
	if err != nil {
		return importResult{}, err
	}
	source := Source{
		Type:      "url",
		URL:       strings.TrimSpace(rawURL),
		UserAgent: usedUA,
		UpdatedAt: nowRFC3339(),
	}
	return installBase(body, settings, source)
}

func handleSubscriptionUpdate() (importResult, error) {
	settings, err := loadSettings()
	if err != nil {
		return importResult{}, err
	}
	if settings.Source.Type != "url" || strings.TrimSpace(settings.Source.URL) == "" {
		if settings.Source.Type == "file" {
			return importResult{}, cliErr("not_subscription", "当前是本地 YAML，不能在线更新；请重新导入文件")
		}
		return importResult{}, cliErr("not_configured", "尚未配置订阅")
	}
	return handleImportURL(settings.Source.URL, settings.Source.UserAgent)
}

func uploadPath(uploadID string) (string, error) {
	if !uploadIDRE.MatchString(uploadID) {
		return "", cliErr("invalid_upload", "上传会话无效")
	}
	return filepath.Join(paths.UploadDir, uploadID+".part"), nil
}

func cleanupUploads() {
	entries, err := os.ReadDir(paths.UploadDir)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-uploadTTL)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".part") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(paths.UploadDir, entry.Name()))
		}
	}
}

func handleUploadBegin() (map[string]any, error) {
	if err := paths.ensure(); err != nil {
		return nil, cliWrap("upload_failed", "无法准备上传目录", err)
	}
	cleanupUploads()
	id, err := randomHex(16)
	if err != nil {
		return nil, cliWrap("upload_failed", "无法创建上传会话", err)
	}
	path, _ := uploadPath(id)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, cliWrap("upload_failed", "无法创建上传文件", err)
	}
	_ = f.Close()
	return map[string]any{"upload_id": id}, nil
}

func handleUploadChunk(uploadID, encoded string) (map[string]any, error) {
	path, err := uploadPath(uploadID)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return nil, cliErr("invalid_upload", "上传会话不存在或已过期")
	}
	chunk, err := decodeB64(encoded)
	if err != nil {
		return nil, err
	}
	if len(chunk) > maxUploadChunk {
		return nil, cliErr("invalid_argument", "单个上传分块不能超过 48 KiB")
	}
	if info.Size()+int64(len(chunk)) > maxUploadBytes {
		return nil, cliErr("upload_failed", "本地 YAML 超过 8 MiB 上限")
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, cliWrap("upload_failed", "写入上传内容失败", err)
	}
	if _, err := f.Write(chunk); err != nil {
		_ = f.Close()
		return nil, cliWrap("upload_failed", "写入上传内容失败", err)
	}
	if err := f.Close(); err != nil {
		return nil, cliWrap("upload_failed", "写入上传内容失败", err)
	}
	return map[string]any{"received_bytes": info.Size() + int64(len(chunk))}, nil
}

func sanitizeRemoteFileName(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = strings.TrimSpace(filepath.Base(name))
	if name == "." || name == ".." || name == "/" || name == "" {
		name = "config.yaml"
	}
	// Remove control characters; keep a readable single-line name.
	name = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, name)
	if name == "" {
		name = "config.yaml"
	}
	if utf8.RuneCountInString(name) > 128 {
		runes := []rune(name)
		name = string(runes[:128])
	}
	return name
}

func handleUploadCommit(uploadID, fileName string) (importResult, error) {
	path, err := uploadPath(uploadID)
	if err != nil {
		return importResult{}, err
	}
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return importResult{}, cliErr("invalid_upload", "上传会话不存在或已过期")
	}
	defer os.Remove(path)
	data, err := readLimited(path, maxUploadBytes)
	if err != nil {
		if strings.Contains(err.Error(), "exceeds") {
			return importResult{}, cliErr("upload_failed", "本地 YAML 超过 8 MiB 上限")
		}
		return importResult{}, cliWrap("upload_failed", "读取上传内容失败", err)
	}
	if len(data) == 0 {
		return importResult{}, cliErr("invalid_upload", "上传内容为空")
	}
	settings, err := loadSettings()
	if err != nil {
		return importResult{}, err
	}
	cleanName := sanitizeRemoteFileName(fileName)
	source := Source{
		Type:      "file",
		FileName:  cleanName,
		UpdatedAt: nowRFC3339(),
	}
	return installBase(data, settings, source)
}

func handleUploadAbort(uploadID string) (map[string]any, error) {
	path, err := uploadPath(uploadID)
	if err != nil {
		return nil, err
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return nil, cliWrap("upload_failed", "清理上传失败", err)
	}
	return map[string]any{}, nil
}

type proxiesData struct {
	Running   bool          `json:"running"`
	Current   string        `json:"current"`
	Effective string        `json:"effective"`
	ExitChain []string      `json:"exit_chain"`
	Source    string        `json:"source"`
	Options   []ProxyOption `json:"options"`
}

func offlineProxies(running bool, settings Settings) (proxiesData, error) {
	data := proxiesData{
		Running:   running,
		Current:   settings.SelectedProxy,
		Effective: settings.SelectedProxy,
		ExitChain: []string{},
		Source:    "config",
		Options:   []ProxyOption{},
	}
	if !fileExistsNonEmpty(paths.BaseFile) {
		return data, nil
	}
	base, err := os.ReadFile(paths.BaseFile)
	if err != nil {
		return proxiesData{}, cliWrap("config_read_failed", "读取当前 Clash 配置失败", err)
	}
	offline, err := inspectBaseConfig(base)
	if err != nil {
		return proxiesData{}, err
	}
	for _, opt := range offline.Options() {
		data.Options = append(data.Options, ProxyOption{
			Name:     opt.Name,
			Kind:     opt.Kind,
			Type:     opt.Type,
			Selected: opt.Name == settings.SelectedProxy,
		})
	}
	return data, nil
}

// proxyCatalog tries the live controller while Mihomo is running, otherwise
// parses the stored base YAML. running is true whenever the engine process is
// alive, even if the caller ends up using the offline options.
func proxyCatalog(settings Settings) (running bool, live bool, data proxiesData, err error) {
	running = engineRunningPID() > 0
	if running {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		current, effective, chain, options, apiErr := liveProxyData(ctx)
		cancel()
		if apiErr == nil {
			if chain == nil {
				chain = []string{}
			}
			if options == nil {
				options = []ProxyOption{}
			}
			return true, true, proxiesData{
				Running:   true,
				Current:   current,
				Effective: effective,
				ExitChain: chain,
				Source:    "live",
				Options:   options,
			}, nil
		}
	}
	offline, err := offlineProxies(running, settings)
	if err != nil {
		return running, false, proxiesData{}, err
	}
	return running, false, offline, nil
}

func handleProxies() (proxiesData, error) {
	settings, err := loadSettings()
	if err != nil {
		return proxiesData{}, err
	}
	_, _, data, err := proxyCatalog(settings)
	return data, err
}

func handleSelect(name string) (map[string]any, error) {
	if strings.TrimSpace(name) == "" || builtinProxyNames[name] {
		return nil, cliErr("unknown_proxy", "不能选择该代理")
	}
	settings, err := loadSettings()
	if err != nil {
		return nil, err
	}
	running, live, catalog, err := proxyCatalog(settings)
	if err != nil {
		return nil, err
	}
	found := false
	for _, opt := range catalog.Options {
		if opt.Name == name {
			found = true
			break
		}
	}
	if !found {
		return nil, cliErr("unknown_proxy", "当前配置中不存在该代理或策略组")
	}
	oldSettings := settings
	settings.SelectedProxy = name
	if err := saveSettings(settings); err != nil {
		return nil, err
	}
	applied := false
	if running && live {
		engine := newMihomoEngine()
		if err := engine.ApplySelection(name); err != nil {
			_ = saveSettings(oldSettings)
			return nil, cliWrap("engine_unavailable", "切换出口失败，请稍后重试", err)
		}
		applied = true
	}
	notifyDaemonReload()
	return map[string]any{"selected_proxy": name, "applied": applied, "running": running}, nil
}

// Hooks replaced by tests so the delay orchestration can be exercised without
// a real daemon, engine, or Mihomo controller.
var (
	delayEngineRunning = func() bool { return engineRunningPID() > 0 }
	delayDaemonRunning = func() bool { return daemonRunningPID() > 0 }
	delayWaitReady     = waitForProbeEngine
	delayMeasure       = measureNodeDelays
	delayNotifyReload  = notifyDaemonReload
	delayNow           = time.Now
)

// handleDelay tests every node in GLOBAL. When the engine is not running it
// first requests a short-lived probe lease so the daemon starts a temporary
// engine even though no tracked app is open. When the engine is running
// without tracked apps (shutdown grace or an existing probe), the lease is
// extended so the test does not race the shutdown timer; a normal app session
// is left untouched.
func handleDelay() (map[string]any, error) {
	usingProbe := false
	// Extend the lease once the measurement ends (success or failure) while the
	// engine is still alive, so the user can review results and pick a node.
	defer func() {
		if !usingProbe || !delayEngineRunning() {
			return
		}
		if err := writeProbeLease(delayNow().Add(probeHold)); err == nil {
			delayNotifyReload()
		}
	}()

	if !delayEngineRunning() {
		daemonRunning := delayDaemonRunning()
		configPresent := fileExistsNonEmpty(paths.BaseFile)
		var selected []string
		if daemonRunning && configPresent {
			settings, err := loadSettings()
			if err != nil {
				return nil, err
			}
			selected = settings.SelectedPackages
		}
		if err := probeStartPreconditionError(daemonRunning, configPresent, selected); err != nil {
			return nil, err
		}
		if err := writeProbeLease(delayNow().Add(probeHold)); err != nil {
			return nil, cliWrap("engine_unavailable", "无法申请临时测速会话", err)
		}
		usingProbe = true
		delayNotifyReload()
		if !delayWaitReady(probeReadyTimeout) {
			if !delayEngineRunning() {
				// The probe never produced a running engine. Drop the request so
				// a late daemon tick cannot start a temporary session the user
				// already saw fail; the daemon deletes it when it consumes it.
				_ = os.Remove(paths.ProbeRequest)
				return nil, cliErr("engine_unavailable", "内核未能启动，无法测速，请稍后重试")
			}
			return nil, cliErr("delay_failed", "内核尚未就绪，无法测速，请稍后重试")
		}
	} else {
		// The daemon publishes the tracked set on every tick. While the engine
		// runs with no tracked app (shutdown grace or an earlier probe), hold a
		// lease before measuring. A normal app session is left untouched.
		tracked, known := publishedTrackedPackages()
		if !known || len(tracked) == 0 {
			if err := writeProbeLease(delayNow().Add(probeHold)); err != nil {
				return nil, cliWrap("engine_unavailable", "无法申请临时测速会话", err)
			}
			usingProbe = true
			delayNotifyReload()
		}
	}
	return delayMeasure()
}

// measureNodeDelays measures every node in GLOBAL through the Mihomo
// controller. Failed or timed-out nodes are reported as 0.
func measureNodeDelays() (map[string]any, error) {
	api, err := newMihomoAPI()
	if err != nil {
		return nil, cliWrap("engine_unavailable", "无法连接 Mihomo 控制器", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	_, _, _, options, err := liveProxyData(ctx)
	if err != nil {
		return nil, cliWrap("engine_unavailable", "无法读取当前节点列表", err)
	}
	names := make([]string, 0, len(options))
	for _, option := range options {
		if option.Kind == "node" {
			names = append(names, option.Name)
		}
	}
	if len(names) == 0 {
		return nil, cliErr("delay_failed", "当前没有可测速的节点")
	}
	delays := make(map[string]int, len(names))
	sem := make(chan struct{}, 16)
	var wg sync.WaitGroup
	var delayMu sync.Mutex
	providerByName := make(map[string]string, len(options))
	for _, option := range options {
		providerByName[option.Name] = option.ProviderName
	}
	for _, name := range names {
		wg.Add(1)
		go func(nodeName string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			delay, err := api.ProxyDelay(ctx, nodeName, providerByName[nodeName])
			if err != nil || delay <= 0 {
				delayMu.Lock()
				delays[nodeName] = 0
				delayMu.Unlock()
				return
			}
			delayMu.Lock()
			delays[nodeName] = delay
			delayMu.Unlock()
		}(name)
	}
	wg.Wait()
	return map[string]any{"delays": delays, "tested_at": nowRFC3339()}, nil
}

func handleLogs() map[string]any {
	service, sTrunc, _ := tailTextFile(paths.ServiceLog, 64<<10, 200)
	mihomo, mTrunc, _ := tailTextFile(paths.MihomoLog, 64<<10, 200)
	return map[string]any{
		"service":   reverseLogLines(redactSensitiveText(service)),
		"mihomo":    reverseLogLines(redactSensitiveText(mihomo)),
		"truncated": sTrunc || mTrunc,
	}
}

func runShutdown() int {
	daemonPID := daemonRunningPID()
	if daemonPID > 0 {
		_ = signalTerminate(daemonPID)
		deadline := time.Now().Add(15 * time.Second)
		for daemonRunningPID() > 0 && time.Now().Before(deadline) {
			time.Sleep(100 * time.Millisecond)
		}
		if daemonRunningPID() > 0 {
			_ = signalKill(daemonPID)
			time.Sleep(500 * time.Millisecond)
		}
	}
	removeFile(paths.DaemonPID)
	engine := newMihomoEngine()
	if engine.Running() {
		if err := engine.Stop(); err != nil {
			fmt.Fprintln(os.Stderr, "NetLattice Clash: stop failed:", err)
			return 1
		}
	}
	removeFile(paths.EnginePID)
	return 0
}
