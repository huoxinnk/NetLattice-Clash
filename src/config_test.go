package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func readFixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatalf("read fixture %s: %v", name, err)
	}
	return data
}

func parseMap(t *testing.T, data []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := yaml.Unmarshal(data, &out); err != nil {
		t.Fatalf("parse generated YAML: %v\n%s", err, data)
	}
	return out
}

func asMap(t *testing.T, value any, key string) map[string]any {
	t.Helper()
	got, ok := value.(map[string]any)
	if !ok {
		t.Fatalf("%s is %T, want mapping", key, value)
	}
	return got
}

func asSlice(t *testing.T, value any, key string) []any {
	t.Helper()
	got, ok := value.([]any)
	if !ok {
		t.Fatalf("%s is %T, want list", key, value)
	}
	return got
}

func TestInspectBaseConfig(t *testing.T) {
	base := readFixture(t, "base.yaml")
	cfg, err := inspectBaseConfig(base)
	if err != nil {
		t.Fatalf("inspectBaseConfig: %v", err)
	}
	if cfg.HasProviders {
		t.Fatal("base fixture has no providers")
	}
	if len(cfg.Nodes) != 2 {
		t.Fatalf("nodes=%d, want 2", len(cfg.Nodes))
	}
	if len(cfg.Groups) != 2 {
		t.Fatalf("groups=%d, want 2 (GLOBAL must be filtered): %+v", len(cfg.Groups), cfg.Groups)
	}
	for _, g := range cfg.Groups {
		if g.Name == "GLOBAL" {
			t.Fatal("GLOBAL leaked into offline groups")
		}
	}
	if cfg.Nodes[0].Name != "香港 01" || cfg.Nodes[0].Kind != "node" || cfg.Nodes[0].Type != "Shadowsocks" {
		t.Fatalf("unexpected first node: %+v", cfg.Nodes[0])
	}
	if cfg.Nodes[1].Type != "Vmess" {
		t.Fatalf("unexpected second node type: %+v", cfg.Nodes[1])
	}
	if cfg.Groups[0].Type != "Selector" || cfg.Groups[1].Type != "URLTest" {
		t.Fatalf("unexpected group types: %+v", cfg.Groups)
	}
	if cfg.DefaultProxy != "♻️ 自动选择" {
		t.Fatalf("default=%q, want auto URLTest group", cfg.DefaultProxy)
	}
	if !cfg.Allowed["🚀 节点选择"] || !cfg.Allowed["香港 01"] || cfg.Allowed["GLOBAL"] || cfg.Allowed["DIRECT"] {
		t.Fatalf("unexpected allowed set: %+v", cfg.Allowed)
	}
}

func TestInspectProviderOnlyConfig(t *testing.T) {
	base := readFixture(t, "provider-only.yaml")
	cfg, err := inspectBaseConfig(base)
	if err != nil {
		t.Fatalf("inspectBaseConfig: %v", err)
	}
	if !cfg.HasProviders {
		t.Fatal("expected HasProviders")
	}
	if len(cfg.Nodes) != 0 || len(cfg.Groups) != 2 {
		t.Fatalf("nodes=%d groups=%d", len(cfg.Nodes), len(cfg.Groups))
	}
	if cfg.DefaultProxy != "自动选择" {
		t.Fatalf("default provider config proxy=%q", cfg.DefaultProxy)
	}
}

func TestInspectRejectsNonClashYAML(t *testing.T) {
	cases := []struct {
		name string
		data []byte
	}{
		{"empty", []byte("")},
		{"scalar", []byte("hello")},
		{"share-link", readFixture(t, "share-link.txt")},
		{"no-proxies", []byte("proxies: []\nproxy-groups: []\n")},
		{"empty-proxies", []byte("proxies: []\n")},
		{"only-rules", []byte("rules:\n  - MATCH,DIRECT\n")},
		{"broken", []byte("proxies: [\n")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := inspectBaseConfig(tc.data); err == nil {
				t.Fatal("expected an error")
			} else if errorCode(err) != "not_clash_yaml" {
				t.Fatalf("code=%s, want not_clash_yaml (%v)", errorCode(err), err)
			}
		})
	}
}

func TestInspectHandlesBOMAndCRLF(t *testing.T) {
	base := readFixture(t, "base.yaml")
	withCRLF := []byte(strings.ReplaceAll(string(base), "\n", "\r\n"))
	withBOM := append([]byte{0xEF, 0xBB, 0xBF}, withCRLF...)
	cfg, err := inspectBaseConfig(withBOM)
	if err != nil {
		t.Fatalf("inspect BOM/CRLF: %v", err)
	}
	if len(cfg.Nodes) != 2 || len(cfg.Groups) != 2 {
		t.Fatalf("unexpected counts: %+v", cfg)
	}
}

func TestBuildRuntimeConfig(t *testing.T) {
	base := readFixture(t, "base.yaml")
	original := append([]byte(nil), base...)
	selected := []string{"com.example.two", "com.example.one", "com.example.one", " "}
	out, err := buildRuntimeConfig(base, selected, "新加坡 01", "test-secret", "mnclash0", "127.0.0.1:19090")
	if err != nil {
		t.Fatalf("buildRuntimeConfig: %v", err)
	}
	if !bytes.Equal(base, original) {
		t.Fatal("base was mutated")
	}
	m := parseMap(t, out)

	if m["mode"] != "global" || m["log-level"] != "info" {
		t.Fatalf("mode/log-level: %v %v", m["mode"], m["log-level"])
	}
	if m["ipv6"] != true {
		t.Fatalf("top-level ipv6=%v, want true for TUN v6 capture", m["ipv6"])
	}
	if m["allow-lan"] != false || m["bind-address"] != "127.0.0.1" {
		t.Fatalf("lan/bind: %v %v", m["allow-lan"], m["bind-address"])
	}
	if m["external-controller"] != "127.0.0.1:19090" || m["secret"] != "test-secret" {
		t.Fatalf("controller/secret not controlled: %v %v", m["external-controller"], m["secret"])
	}
	if m["unified-delay"] != true || m["tcp-concurrent"] != true || m["find-process-mode"] != "off" {
		t.Fatalf("performance flags: %v %v %v", m["unified-delay"], m["tcp-concurrent"], m["find-process-mode"])
	}
	for _, key := range []string{
		"port", "socks-port", "mixed-port", "redir-port", "tproxy-port",
		"rules", "rule-providers", "sub-rules", "listeners", "ntp",
		"external-ui", "external-ui-url", "interface-name", "routing-mark",
		"geodata-mode", "geo-auto-update", "profile", "dns", "tun",
	} {
		if key == "profile" || key == "dns" || key == "tun" {
			continue
		}
		if _, exists := m[key]; exists {
			t.Fatalf("subscription-controlled key %q survived", key)
		}
	}

	profile := asMap(t, m["profile"], "profile")
	if profile["store-selected"] != true || profile["store-fake-ip"] != true {
		t.Fatalf("profile not controlled: %+v", profile)
	}
	dns := asMap(t, m["dns"], "dns")
	if dns["enable"] != true || dns["ipv6"] != false || dns["enhanced-mode"] != "fake-ip" {
		t.Fatalf("dns not controlled: %+v", dns)
	}
	if dns["fake-ip-range"] != "198.18.0.1/16" {
		t.Fatalf("fake-ip-range=%v", dns["fake-ip-range"])
	}

	tun := asMap(t, m["tun"], "tun")
	wantTun := map[string]any{
		"enable": true, "device": "mnclash0", "stack": "gvisor", "mtu": 9000,
		"auto-route": true, "auto-detect-interface": true, "strict-route": true,
		"auto-redirect": false, "iproute2-table-index": 2022, "iproute2-rule-index": 9000,
	}
	for key, want := range wantTun {
		if tun[key] != want {
			t.Fatalf("tun.%s=%v, want %v", key, tun[key], want)
		}
	}
	includePackages := asSlice(t, tun["include-package"], "tun.include-package")
	gotPackages := make([]string, 0, len(includePackages))
	for _, p := range includePackages {
		gotPackages = append(gotPackages, p.(string))
	}
	if strings.Join(gotPackages, ",") != "com.example.one,com.example.two" {
		t.Fatalf("include-package=%v", gotPackages)
	}
	if len(asSlice(t, tun["include-interface"], "tun.include-interface")) != 1 || tun["include-interface"].([]any)[0] != "lo" {
		t.Fatalf("include-interface=%v", tun["include-interface"])
	}
	hijack := asSlice(t, tun["dns-hijack"], "tun.dns-hijack")
	if len(hijack) != 2 || hijack[0] != "any:53" || hijack[1] != "tcp://any:53" {
		t.Fatalf("dns-hijack=%v", hijack)
	}

	proxies := asSlice(t, m["proxies"], "proxies")
	if len(proxies) != 2 {
		t.Fatalf("proxies len=%d", len(proxies))
	}
	groups := asSlice(t, m["proxy-groups"], "proxy-groups")
	if len(groups) != 3 {
		t.Fatalf("proxy-groups len=%d (2 subscription groups + our GLOBAL): %v", len(groups), groups)
	}
	var globalGroup map[string]any
	nonGlobal := 0
	for _, g := range groups {
		group := g.(map[string]any)
		if group["name"] == "GLOBAL" {
			if globalGroup != nil {
				t.Fatal("duplicate GLOBAL group")
			}
			globalGroup = group
		} else {
			nonGlobal++
		}
	}
	if nonGlobal != 2 || globalGroup == nil {
		t.Fatalf("unexpected groups: nonGlobal=%d global=%v", nonGlobal, globalGroup)
	}
	if globalGroup["type"] != "select" {
		t.Fatalf("GLOBAL type=%v", globalGroup["type"])
	}
	globalProxies := asSlice(t, globalGroup["proxies"], "GLOBAL.proxies")
	if len(globalProxies) != 4 {
		t.Fatalf("GLOBAL.proxies=%v, want 2 groups + 2 nodes", globalProxies)
	}
	if globalProxies[0] != "新加坡 01" {
		t.Fatalf("GLOBAL first member=%v, want saved exit 新加坡 01", globalProxies[0])
	}
	seen := map[string]bool{}
	for _, p := range globalProxies {
		name := p.(string)
		if name == "DIRECT" || name == "REJECT" || name == "COMPATIBLE" || name == "GLOBAL" {
			t.Fatalf("builtin leaked into GLOBAL.proxies: %v", name)
		}
		if seen[name] {
			t.Fatalf("duplicate GLOBAL member: %s", name)
		}
		seen[name] = true
	}
	if !seen["🚀 节点选择"] || !seen["香港 01"] || !seen["新加坡 01"] {
		t.Fatalf("GLOBAL.proxies is missing selectable entries: %v", globalProxies)
	}
}

func TestBuildRuntimeConfigEmptySelectionDisablesTUN(t *testing.T) {
	out, err := buildRuntimeConfig(readFixture(t, "base.yaml"), nil, "", "secret", "", "")
	if err != nil {
		t.Fatalf("buildRuntimeConfig: %v", err)
	}
	m := parseMap(t, out)
	tun := asMap(t, m["tun"], "tun")
	if tun["enable"] != false {
		t.Fatalf("tun.enable=%v; an empty selection must never enable a capture-all TUN", tun["enable"])
	}
	if raw, exists := tun["include-package"]; exists {
		if pkgs := asSlice(t, raw, "include-package"); len(pkgs) != 0 {
			t.Fatalf("include-package=%v, want empty when no apps are selected", pkgs)
		}
	}
	if tun["device"] != DefaultTunInterface || m["external-controller"] != DefaultController {
		t.Fatalf("defaults not applied: device=%v controller=%v", tun["device"], m["external-controller"])
	}
}

func TestBuildRuntimeConfigRejectsBadPackage(t *testing.T) {
	_, err := buildRuntimeConfig(readFixture(t, "base.yaml"), []string{"not a package"}, "", "secret", "", "")
	if err == nil || errorCode(err) != "invalid_argument" {
		t.Fatalf("err=%v code=%s", err, errorCode(err))
	}
}

func TestBuildRuntimeConfigProviderOnly(t *testing.T) {
	out, err := buildRuntimeConfig(readFixture(t, "provider-only.yaml"), []string{"com.example.one"}, "", "secret", "", "")
	if err != nil {
		t.Fatalf("buildRuntimeConfig: %v", err)
	}
	m := parseMap(t, out)
	groups := asSlice(t, m["proxy-groups"], "proxy-groups")
	if len(groups) != 3 {
		t.Fatalf("provider groups changed: %v", m["proxy-groups"])
	}
	var global map[string]any
	for _, g := range groups {
		group := g.(map[string]any)
		if group["name"] == "GLOBAL" {
			global = group
		}
	}
	if global == nil {
		t.Fatal("provider-only config lacks explicit GLOBAL group")
	}
	use := asSlice(t, global["use"], "GLOBAL.use")
	if len(use) != 1 || use[0] != "airport" {
		t.Fatalf("GLOBAL.use=%v, want provider airport", use)
	}
	proxiesList := asSlice(t, global["proxies"], "GLOBAL.proxies")
	if len(proxiesList) != 2 || proxiesList[0] != "自动选择" || proxiesList[1] != "节点选择" {
		t.Fatalf("GLOBAL.proxies=%v, want provider groups", proxiesList)
	}
	if _, ok := m["proxy-providers"]; !ok {
		t.Fatal("proxy-providers was dropped")
	}
	if _, ok := m["proxies"]; ok {
		t.Fatal("unexpected proxies key for provider-only base")
	}
}

func TestDefaultSelection(t *testing.T) {
	cfg, err := inspectBaseConfig(readFixture(t, "base.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if got := defaultSelection(cfg, "新加坡 01"); got != "新加坡 01" {
		t.Fatalf("existing selection not preserved: %q", got)
	}
	if got := defaultSelection(cfg, "removed node"); got != "♻️ 自动选择" {
		t.Fatalf("missing selection should fall back to default: %q", got)
	}
	if got := defaultSelection(cfg, ""); got != "♻️ 自动选择" {
		t.Fatalf("empty selection should use default: %q", got)
	}
}

func TestBuildRuntimeConfigDeterministic(t *testing.T) {
	a, err := buildRuntimeConfig(readFixture(t, "base.yaml"), []string{"com.example.one"}, "", "same", "mnclash0", "127.0.0.1:19090")
	if err != nil {
		t.Fatal(err)
	}
	b, err := buildRuntimeConfig(readFixture(t, "base.yaml"), []string{"com.example.one"}, "", "same", "mnclash0", "127.0.0.1:19090")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(a, b) {
		t.Fatal("runtime output should be deterministic for the same inputs")
	}
}
