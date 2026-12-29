package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func setupTestEnv(t *testing.T) {
	t.Helper()
	oldPaths := paths
	moduleDir := filepath.Join(t.TempDir(), "module")
	paths = pathsFor(
		t.TempDir(),
		moduleDir,
		filepath.Join(moduleDir, "bin", "mihomo"),
		filepath.Join(moduleDir, "libexec", "network-policy-bridge.jar"),
		DefaultController,
		DefaultTunInterface,
	)
	if err := paths.ensure(); err != nil {
		t.Fatalf("ensure test dirs: %v", err)
	}
	oldValidator := runtimeValidator
	runtimeValidator = func([]byte, string) error { return nil }
	t.Cleanup(func() {
		runtimeValidator = oldValidator
		paths = oldPaths
	})
}

func sampleURLSource() Source {
	return Source{
		Type:      "url",
		URL:       "https://example.com/subscribe?token=super-secret-token",
		UserAgent: "clash.meta",
		UpdatedAt: "2026-12-29T05:00:00Z",
	}
}

func TestInstallBaseSuccessAndSelection(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	settings := defaultSettings()
	settings.SelectedPackages = []string{"com.example.one"}

	result, err := installBase(base, settings, sampleURLSource())
	if err != nil {
		t.Fatalf("installBase: %v", err)
	}
	if !result.Configured || result.Type != "url" || result.Host != "example.com" || result.SelectedProxy != "♻️ 自动选择" {
		t.Fatalf("unexpected result: %+v", result)
	}
	if result.Label != "订阅链接" {
		t.Fatalf("label=%q", result.Label)
	}
	saved, err := os.ReadFile(paths.BaseFile)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(saved, base) {
		t.Fatal("stored base differs from imported bytes")
	}
	persisted, err := loadSettings()
	if err != nil {
		t.Fatal(err)
	}
	if persisted.Source.URL != sampleURLSource().URL || persisted.Source.UserAgent != "clash.meta" {
		t.Fatalf("source not persisted: %+v", persisted.Source)
	}
	if persisted.SelectedProxy != "♻️ 自动选择" {
		t.Fatalf("selected proxy=%q", persisted.SelectedProxy)
	}
	if len(persisted.SelectedPackages) != 1 || persisted.SelectedPackages[0] != "com.example.one" {
		t.Fatalf("selected packages lost: %v", persisted.SelectedPackages)
	}
	if secret, err := os.ReadFile(paths.SecretFile); err != nil || strings.TrimSpace(string(secret)) == "" {
		t.Fatalf("api secret not created: %v", err)
	}
}

func TestInstallBasePreservesValidSelection(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	settings := defaultSettings()
	settings.SelectedProxy = "新加坡 01"
	result, err := installBase(base, settings, sampleURLSource())
	if err != nil {
		t.Fatal(err)
	}
	if result.SelectedProxy != "新加坡 01" {
		t.Fatalf("valid selection not preserved: %q", result.SelectedProxy)
	}

	// A new config that lacks the old node must fall back to a valid default.
	provider := readFixture(t, "provider-only.yaml")
	result, err = installBase(provider, settings, Source{Type: "file", FileName: "provider.yaml", UpdatedAt: "now"})
	if err != nil {
		t.Fatal(err)
	}
	if result.SelectedProxy == "新加坡 01" {
		t.Fatal("removed node selection should have been replaced")
	}
	if result.SelectedProxy != "自动选择" {
		t.Fatalf("fallback selection=%q, want 自动选择", result.SelectedProxy)
	}
}

func TestInstallBaseFailureKeepsPreviousConfig(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	settings := defaultSettings()
	if _, err := installBase(base, settings, sampleURLSource()); err != nil {
		t.Fatal(err)
	}
	oldBase, _ := os.ReadFile(paths.BaseFile)
	oldSettings, _ := os.ReadFile(paths.SettingsFile)

	// Provider-only is a valid Clash YAML, but the validator failure must win.
	runtimeValidator = func([]byte, string) error {
		return cliErr("validation_failed", "simulated validation failure")
	}
	if _, err := installBase(readFixture(t, "provider-only.yaml"), settings, Source{
		Type: "url", URL: "https://other.invalid/x", UpdatedAt: "later",
	}); err == nil {
		t.Fatal("expected validation failure")
	}
	newBase, _ := os.ReadFile(paths.BaseFile)
	newSettings, _ := os.ReadFile(paths.SettingsFile)
	if !bytes.Equal(oldBase, newBase) {
		t.Fatal("base changed despite failed validation")
	}
	if !bytes.Equal(oldSettings, newSettings) {
		t.Fatal("settings changed despite failed validation")
	}

	// A malformed YAML is rejected before the validator runs.
	runtimeValidator = func([]byte, string) error { t.Fatal("validator called for invalid input"); return nil }
	if _, err := installBase([]byte("not: [valid"), settings, Source{}); err == nil {
		t.Fatal("expected invalid YAML error")
	}
}

func TestUploadChunkedUTF8AndCommit(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	if !bytes.Contains(base, []byte("香港")) {
		t.Fatal("fixture lost its UTF-8 content")
	}
	begin, err := handleUploadBegin()
	if err != nil {
		t.Fatal(err)
	}
	uploadID := begin["upload_id"].(string)
	// Deliberately split at a byte boundary that lands inside multi-byte UTF-8.
	const chunkSize = 101
	for offset := 0; offset < len(base); offset += chunkSize {
		end := offset + chunkSize
		if end > len(base) {
			end = len(base)
		}
		encoded := base64.StdEncoding.EncodeToString(base[offset:end])
		if _, err := handleUploadChunk(uploadID, encoded); err != nil {
			t.Fatalf("chunk at %d: %v", offset, err)
		}
	}
	result, err := handleUploadCommit(uploadID, "C:\\Users\\demo\\下载\\我的 配置.yaml")
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if result.Type != "file" || result.FileName != "我的 配置.yaml" {
		t.Fatalf("file result: %+v", result)
	}
	if result.Host != "" || result.Label != "本地 YAML" {
		t.Fatalf("file metadata: %+v", result)
	}
	saved, _ := os.ReadFile(paths.BaseFile)
	if !bytes.Equal(saved, base) {
		t.Fatal("uploaded bytes were corrupted (likely split inside UTF-8)")
	}
	settings, _ := loadSettings()
	if settings.Source.Type != "file" || settings.Source.FileName != "我的 配置.yaml" {
		t.Fatalf("source not saved: %+v", settings.Source)
	}
	uploadPath, _ := uploadPath(uploadID)
	if _, err := os.Stat(uploadPath); !os.IsNotExist(err) {
		t.Fatal("upload temp file should be removed after commit")
	}
}

func TestUploadAbortAndInvalidSession(t *testing.T) {
	setupTestEnv(t)
	begin, err := handleUploadBegin()
	if err != nil {
		t.Fatal(err)
	}
	id := begin["upload_id"].(string)
	if _, err := handleUploadAbort(id); err != nil {
		t.Fatalf("abort: %v", err)
	}
	if _, err := handleUploadChunk(id, "YQ=="); err == nil || errorCode(err) != "invalid_upload" {
		t.Fatalf("chunk after abort err=%v code=%s", err, errorCode(err))
	}
	if _, err := handleUploadBegin(); err != nil {
		t.Fatal(err)
	}
	if _, err := handleUploadChunk("../../etc/passwd", "YQ=="); err == nil || errorCode(err) != "invalid_upload" {
		t.Fatalf("path traversal id err=%v code=%s", err, errorCode(err))
	}
	if _, err := handleUploadCommit(id, "x.yaml"); err == nil || errorCode(err) != "invalid_upload" {
		t.Fatalf("commit after abort err=%v code=%s", err, errorCode(err))
	}
}

func TestUploadRejectsOversizedChunk(t *testing.T) {
	setupTestEnv(t)
	begin, err := handleUploadBegin()
	if err != nil {
		t.Fatal(err)
	}
	id := begin["upload_id"].(string)
	encoded := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte("a"), maxUploadChunk+1))
	if _, err := handleUploadChunk(id, encoded); err == nil || errorCode(err) != "invalid_argument" {
		t.Fatalf("err=%v code=%s", err, errorCode(err))
	}
}

func TestOfflineProxiesAndSelect(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	settings := defaultSettings()
	settings.SelectedPackages = []string{"com.example.one"}
	if _, err := installBase(base, settings, sampleURLSource()); err != nil {
		t.Fatal(err)
	}
	data, err := handleProxies()
	if err != nil {
		t.Fatal(err)
	}
	if data.Running || data.Source != "config" {
		t.Fatalf("expected offline config source: %+v", data)
	}
	if data.Current != "♻️ 自动选择" || data.Effective != "♻️ 自动选择" {
		t.Fatalf("current/effective=%q/%q", data.Current, data.Effective)
	}
	if len(data.Options) != 4 {
		t.Fatalf("options=%d, want 2 groups + 2 nodes", len(data.Options))
	}
	if data.Options[0].Kind != "group" || data.Options[2].Kind != "node" {
		t.Fatalf("options not grouped first: %+v", data.Options)
	}
	for _, opt := range data.Options {
		if opt.Name == "GLOBAL" || opt.Name == "DIRECT" {
			t.Fatalf("builtin leaked: %+v", opt)
		}
		if opt.Selected != (opt.Name == "♻️ 自动选择") {
			t.Fatalf("selected flag wrong: %+v", opt)
		}
	}

	res, err := handleSelect("新加坡 01")
	if err != nil {
		t.Fatalf("select: %v", err)
	}
	if res["selected_proxy"] != "新加坡 01" || res["applied"] != false || res["running"] != false {
		t.Fatalf("select result: %+v", res)
	}
	persisted, _ := loadSettings()
	if persisted.SelectedProxy != "新加坡 01" {
		t.Fatalf("selected not saved: %q", persisted.SelectedProxy)
	}
	if _, err := handleSelect("DIRECT"); err == nil || errorCode(err) != "unknown_proxy" {
		t.Fatalf("DIRECT should be rejected: %v", err)
	}
	if _, err := handleSelect("不存在"); err == nil || errorCode(err) != "unknown_proxy" {
		t.Fatalf("unknown proxy should be rejected: %v", err)
	}
	persisted, _ = loadSettings()
	if persisted.SelectedProxy != "新加坡 01" {
		t.Fatal("failed select changed saved proxy")
	}
}

func TestStatusMasksSubscriptionURL(t *testing.T) {
	setupTestEnv(t)
	base := readFixture(t, "base.yaml")
	settings := defaultSettings()
	settings.SelectedPackages = []string{"com.example.one", "com.example.two"}
	if _, err := installBase(base, settings, sampleURLSource()); err != nil {
		t.Fatal(err)
	}
	status, err := buildStatusForCLI()
	if err != nil {
		t.Fatal(err)
	}
	if status.Daemon.Running {
		t.Fatal("test platform has no daemon; daemon.running should be false")
	}
	if !status.Source.Configured || status.Source.Host != "example.com" || status.Source.Type != "url" {
		t.Fatalf("source: %+v", status.Source)
	}
	if status.Engine.Running || status.Engine.Ready {
		t.Fatalf("engine should not be running: %+v", status.Engine)
	}
	if status.LastError == "" {
		t.Fatal("expected daemon-not-running error")
	}
	if len(status.SelectedPackages) != 2 || status.SelectedProxy != "♻️ 自动选择" {
		t.Fatalf("selection: %+v %q", status.SelectedPackages, status.SelectedProxy)
	}
	if status.Logs.Service != paths.ServiceLog || status.Logs.Mihomo != paths.MihomoLog {
		t.Fatalf("log paths: %+v", status.Logs)
	}
	raw, _ := json.Marshal(status)
	if strings.Contains(string(raw), "super-secret-token") {
		t.Fatal("status leaked the subscription URL")
	}
}

func TestLogsTailNewestFirst(t *testing.T) {
	setupTestEnv(t)
	if err := os.WriteFile(paths.ServiceLog, []byte("line1\nline2\nline3\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths.MihomoLog, []byte("mihomo-a\nmihomo-b\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	got := handleLogs()
	if got["service"] != "line3\nline2\nline1" {
		t.Fatalf("service=%q", got["service"])
	}
	if got["mihomo"] != "mihomo-b\nmihomo-a" {
		t.Fatalf("mihomo=%q", got["mihomo"])
	}
	if got["truncated"] != false {
		t.Fatalf("truncated=%v", got["truncated"])
	}
}

func TestValidateSubscriptionURL(t *testing.T) {
	valid := []string{
		"https://example.com/subscribe?token=abc",
		"http://example.com/sub",
	}
	for _, u := range valid {
		if err := validateSubscriptionURL(u); err != nil {
			t.Errorf("valid URL rejected: %s: %v", u, err)
		}
	}
	invalid := []string{
		"", "ftp://example.com/x", "file:///etc/passwd", "example.com/sub",
		"https://example.com/sub\nX-Injected: 1", "https://" + strings.Repeat("a", 8200),
	}
	for _, u := range invalid {
		if err := validateSubscriptionURL(u); err == nil {
			t.Errorf("invalid URL accepted: %q", u)
		}
	}
}

func TestAppsSetEmptyAndDedupe(t *testing.T) {
	setupTestEnv(t)
	settings := defaultSettings()
	if err := saveSettings(settings); err != nil {
		t.Fatal(err)
	}
	res, err := handleAppsSet(encodeB64Text("com.example.one\ncom.example.one\ncom.example.two\n"))
	if err != nil {
		t.Fatal(err)
	}
	if res["selected_count"] != 2 {
		t.Fatalf("dedupe failed: %+v", res)
	}
	persisted, _ := loadSettings()
	if got := strings.Join(persisted.SelectedPackages, ","); got != "com.example.one,com.example.two" {
		t.Fatalf("saved selection=%q", got)
	}
	// An empty Base64 string is how the WebUI clears the list. The CLI also
	// treats an omitted argument the same way (dispatch test lives in runUI).
	res, err = handleAppsSet("")
	if err != nil {
		t.Fatal(err)
	}
	if res["selected_count"] != 0 {
		t.Fatalf("empty clear did not clear: %+v", res)
	}
	persisted, _ = loadSettings()
	if len(persisted.SelectedPackages) != 0 {
		t.Fatalf("cleared selection was saved as %v", persisted.SelectedPackages)
	}
	if _, err := handleAppsSet(encodeB64Text("bad package")); err == nil || errorCode(err) != "invalid_argument" {
		t.Fatalf("invalid package err=%v code=%s", err, errorCode(err))
	}
}

func TestSanitizeRemoteFileName(t *testing.T) {
	cases := map[string]string{
		"config.yaml":                "config.yaml",
		"../config.yaml":             "config.yaml",
		"C:\\Users\\demo\\配置.yaml":   "配置.yaml",
		"a/b/c.yml":                  "c.yml",
		"":                           "config.yaml",
		"..":                         "config.yaml",
		"name\x00with\ncontrol.yaml": "namewithcontrol.yaml",
	}
	for in, want := range cases {
		if got := sanitizeRemoteFileName(in); got != want {
			t.Errorf("sanitizeRemoteFileName(%q)=%q, want %q", in, got, want)
		}
	}
}

func TestParseBridgeCatalog(t *testing.T) {
	cases := []struct {
		name    string
		data    string
		want    int
		wantErr bool
	}{
		{
			name: "valid",
			data: `{"schema":1,"scope":"owner_user","packages":[
				{"packageName":"com.example.one","appLabel":"示例一","isSystem":false},
				{"packageName":"com.android.settings","appLabel":"设置","isSystem":true},
				{"packageName":"com.example.one","appLabel":"duplicate","isSystem":false},
				{"packageName":"bad name","appLabel":"bad","isSystem":false}
			]}`,
			want: 2,
		},
		{
			name:    "wrong-schema",
			data:    `{"schema":2,"scope":"owner_user","packages":[]}`,
			wantErr: true,
		},
		{
			name:    "empty",
			data:    `{"schema":1,"scope":"owner_user","packages":[]}`,
			wantErr: true,
		},
		{
			name:    "invalid-json",
			data:    `not json`,
			wantErr: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseBridgeCatalog([]byte(tc.data))
			if tc.wantErr {
				if err == nil {
					t.Fatal("expected error")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if len(got) != tc.want {
				t.Fatalf("len=%d, want %d", len(got), tc.want)
			}
			if got[0].Label != "示例一" || got[0].IsSystem == nil || *got[0].IsSystem {
				t.Fatalf("first package: %+v", got[0])
			}
			if got[1].Label != "设置" || got[1].IsSystem == nil || !*got[1].IsSystem {
				t.Fatalf("second package: %+v", got[1])
			}
		})
	}
}

func TestParseBridgeCatalogAllowsMissingSystemFlag(t *testing.T) {
	got, err := parseBridgeCatalog([]byte(`{"schema":1,"scope":"owner_user","packages":[
		{"packageName":"com.example.old","appLabel":""}
	]}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Label != "com.example.old" || got[0].IsSystem != nil {
		t.Fatalf("got %+v", got)
	}
}

func TestEncodeDecodeBase64Text(t *testing.T) {
	for _, value := range []string{"", "中文 节点 🚀", "https://example.com/a?x=1&y=2"} {
		encoded := encodeB64Text(value)
		got, err := decodeB64Text(encoded)
		if err != nil || got != value {
			t.Fatalf("roundtrip %q -> %q (%v)", value, got, err)
		}
	}
	if _, err := decodeB64Text("!!!not-base64!!!"); err == nil {
		t.Fatal("expected invalid base64 error")
	}
}

func TestRedactSensitiveText(t *testing.T) {
	input := "fetch https://example.com/sub?token=abc123 failed; password=hunter2; " +
		"uuid=11111111-1111-4111-8111-111111111111; Authorization: Bearer abc.def.ghi"
	got := redactSensitiveText(input)
	for _, secret := range []string{"example.com/sub", "abc123", "hunter2", "11111111-1111", "abc.def.ghi"} {
		if strings.Contains(got, secret) {
			t.Fatalf("secret %q survived redaction: %s", secret, got)
		}
	}
	for _, marker := range []string{"<url>", "password=<redacted>", "Bearer <redacted>"} {
		if !strings.Contains(got, marker) {
			t.Fatalf("redaction marker %q missing: %s", marker, got)
		}
	}
}

func TestLogsRedactURLs(t *testing.T) {
	setupTestEnv(t)
	if err := os.WriteFile(paths.ServiceLog, []byte("provider fetch failed: https://example.com/provider.yaml?token=abc123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths.MihomoLog, []byte("password=hunter2\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	got := handleLogs()
	for _, secret := range []string{"example.com/provider", "abc123", "hunter2"} {
		for _, field := range []string{"service", "mihomo"} {
			if strings.Contains(got[field].(string), secret) {
				t.Fatalf("logs view leaked %q in %s", secret, field)
			}
		}
	}
	if !strings.Contains(got["service"].(string), "<url>") || !strings.Contains(got["mihomo"].(string), "<redacted>") {
		t.Fatalf("redaction marker missing: %+v", got)
	}
}
