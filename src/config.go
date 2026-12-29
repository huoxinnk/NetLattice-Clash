package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const (
	// gVisor handles TCP and UDP in userspace. The system/mixed stacks use a
	// kernel TCP listener on the TUN address; with include-package's UID
	// allowlist root (UID 0) is excluded, so listener replies bypass the TUN
	// and TCP never completes on Android root TUN.
	runtimeTunStack           = "gvisor"
	runtimeIPRoute2TableIndex = 2022
	runtimeIPRoute2RuleIndex  = 9000
)

var builtinProxyNames = map[string]bool{
	"DIRECT": true, "REJECT": true, "REJECT-DROP": true, "PASS": true,
	"PASS-RULE": true, "COMPATIBLE": true, "GLOBAL": true,
}

var builtinProxyTypes = map[string]bool{
	"Direct": true, "Reject": true, "RejectDrop": true, "Pass": true,
	"PassRule": true, "Compatible": true, "Dns": true,
}

var groupTypes = map[string]bool{
	"Selector": true, "URLTest": true, "Fallback": true, "LoadBalance": true,
	"Relay": true, "Smart": true,
}

// Keys that a subscription must not be able to impose on the runtime config.
var strippedTopLevel = map[string]bool{
	"mode": true, "log-level": true, "ipv6": true, "allow-lan": true,
	"bind-address": true, "external-controller": true,
	"external-controller-tls": true, "external-controller-unix": true,
	"external-controller-pipe": true, "external-controller-routing-mark": true,
	"external-controller-cors": true, "external-doh-server": true,
	"external-ui": true, "external-ui-url": true, "external-ui-name": true,
	"secret": true, "unified-delay": true, "tcp-concurrent": true,
	"find-process-mode": true, "profile": true, "dns": true, "tun": true,
	"port": true, "socks-port": true, "mixed-port": true, "redir-port": true,
	"tproxy-port": true, "listeners": true, "rules": true,
	"rule-providers": true, "sub-rules": true, "rule-anchor": true,
	"geodata-mode": true, "geo-auto-update": true, "geo-update-interval": true,
	"geox-url": true, "geodata-loader": true, "authentication": true,
	"interface-name": true, "routing-mark": true, "auto-detect-interface": true,
	"ntp": true, "tunnels": true, "lan-allowed-ips": true,
}

type OfflineOption struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	Type string `json:"type"`
}

type OfflineConfig struct {
	Groups       []OfflineOption
	Nodes        []OfflineOption
	Allowed      map[string]bool
	DefaultProxy string
	HasProviders bool
}

func (c *OfflineConfig) Options() []OfflineOption {
	out := make([]OfflineOption, 0, len(c.Groups)+len(c.Nodes))
	out = append(out, c.Groups...)
	out = append(out, c.Nodes...)
	return out
}

func stripBOM(data []byte) []byte {
	return bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
}

func decodeYAMLDocument(base []byte) (*yaml.Node, error) {
	data := stripBOM(base)
	var doc yaml.Node
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return nil, cliWrap("not_clash_yaml", "不是有效的 YAML/Clash 配置", err)
	}
	if doc.Kind != yaml.DocumentNode || len(doc.Content) == 0 {
		return nil, cliErr("not_clash_yaml", "配置文件为空")
	}
	root := doc.Content[0]
	if root.Kind != yaml.MappingNode {
		return nil, cliErr("not_clash_yaml", "Clash 配置顶层必须是键值映射")
	}
	return root, nil
}

func mapKV(mapping *yaml.Node, key string) (keyNode, valueNode *yaml.Node) {
	if mapping == nil || mapping.Kind != yaml.MappingNode {
		return nil, nil
	}
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value == key {
			return mapping.Content[i], mapping.Content[i+1]
		}
	}
	return nil, nil
}

func scalarValue(node *yaml.Node) string {
	if node == nil {
		return ""
	}
	if node.Kind == yaml.ScalarNode {
		return node.Value
	}
	return ""
}

func groupTypeDisplay(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "select":
		return "Selector"
	case "url-test":
		return "URLTest"
	case "fallback":
		return "Fallback"
	case "load-balance":
		return "LoadBalance"
	case "relay":
		return "Relay"
	case "smart":
		return "Smart"
	default:
		if raw == "" {
			return "Selector"
		}
		return raw
	}
}

func nodeTypeDisplay(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "ss":
		return "Shadowsocks"
	case "ssr":
		return "ShadowsocksR"
	case "vmess":
		return "Vmess"
	case "vless":
		return "Vless"
	case "trojan":
		return "Trojan"
	case "hysteria":
		return "Hysteria"
	case "hysteria2":
		return "Hysteria2"
	case "tuic":
		return "Tuic"
	case "wireguard":
		return "WireGuard"
	case "socks5":
		return "Socks5"
	case "http":
		return "Http"
	case "snell":
		return "Snell"
	case "ssh":
		return "Ssh"
	case "mieru":
		return "Mieru"
	case "anytls":
		return "AnyTLS"
	case "sudoku":
		return "Sudoku"
	case "direct":
		return "Direct"
	case "reject":
		return "Reject"
	case "dns":
		return "Dns"
	default:
		if raw == "" {
			return "Proxy"
		}
		return raw
	}
}

func isBuiltinOption(name, typ string) bool {
	if builtinProxyNames[name] || builtinProxyTypes[typ] {
		return true
	}
	return false
}

func isGroupType(typ string) bool {
	return groupTypes[typ]
}

// inspectBaseConfig extracts the proxy/group catalog from Clash YAML without
// requiring Mihomo or network access. It is used for offline node selection,
// selecting a default exit, and as an early "is this Clash YAML?" check.
func inspectBaseConfig(base []byte) (*OfflineConfig, error) {
	root, err := decodeYAMLDocument(base)
	if err != nil {
		return nil, err
	}
	cfg := &OfflineConfig{Allowed: map[string]bool{}}
	var proxyCount int

	if _, val := mapKV(root, "proxies"); val != nil {
		if val.Kind != yaml.SequenceNode {
			return nil, cliErr("not_clash_yaml", "proxies 必须是列表")
		}
		proxyCount = len(val.Content)
		for _, item := range val.Content {
			if item.Kind != yaml.MappingNode {
				continue
			}
			_, nameNode := mapKV(item, "name")
			_, typeNode := mapKV(item, "type")
			name := scalarValue(nameNode)
			rawType := scalarValue(typeNode)
			if name == "" {
				continue
			}
			typ := nodeTypeDisplay(rawType)
			if isBuiltinOption(name, typ) {
				continue
			}
			cfg.Nodes = append(cfg.Nodes, OfflineOption{Name: name, Kind: "node", Type: typ})
			cfg.Allowed[name] = true
		}
	}

	if _, val := mapKV(root, "proxy-providers"); val != nil {
		if val.Kind == yaml.MappingNode && len(val.Content) > 0 {
			cfg.HasProviders = true
		}
	}

	if _, val := mapKV(root, "proxy-groups"); val != nil {
		if val.Kind != yaml.SequenceNode {
			return nil, cliErr("not_clash_yaml", "proxy-groups 必须是列表")
		}
		for _, item := range val.Content {
			if item.Kind != yaml.MappingNode {
				continue
			}
			_, nameNode := mapKV(item, "name")
			_, typeNode := mapKV(item, "type")
			name := scalarValue(nameNode)
			rawType := scalarValue(typeNode)
			if name == "" {
				continue
			}
			typ := groupTypeDisplay(rawType)
			if isBuiltinOption(name, typ) {
				continue
			}
			cfg.Groups = append(cfg.Groups, OfflineOption{Name: name, Kind: "group", Type: typ})
			cfg.Allowed[name] = true
		}
	}

	if proxyCount == 0 && !cfg.HasProviders {
		return nil, cliErr("not_clash_yaml", "配置中没有 proxies 或 proxy-providers，可能不是 Clash YAML 订阅")
	}
	if len(cfg.Groups) == 0 && len(cfg.Nodes) == 0 {
		return nil, cliErr("not_clash_yaml", "配置中没有可用的代理节点或策略组")
	}
	cfg.DefaultProxy = chooseDefaultProxy(cfg)
	return cfg, nil
}

func isAutoGroupName(name string) bool {
	lower := strings.ToLower(name)
	for _, key := range []string{"自动", "auto", "fast", "最快", "测速", "url-test"} {
		if strings.Contains(lower, key) {
			return true
		}
	}
	return false
}

func isMainSelectGroupName(name string) bool {
	lower := strings.ToLower(name)
	for _, key := range []string{"节点选择", "代理", "proxy", "选择", "airport", "机场"} {
		if strings.Contains(lower, key) {
			return true
		}
	}
	return false
}

// chooseDefaultProxy picks a resilient first exit for new imports. The first
// inline proxy is often an arbitrary/dead node; a URLTest auto group is a much
// better default, followed by a main selector group. Users can still choose any
// group or node in the WebUI afterwards.
func chooseDefaultProxy(cfg *OfflineConfig) string {
	for _, group := range cfg.Groups {
		if group.Type == "URLTest" && isAutoGroupName(group.Name) {
			return group.Name
		}
	}
	for _, group := range cfg.Groups {
		if group.Type == "URLTest" {
			return group.Name
		}
	}
	for _, group := range cfg.Groups {
		if group.Type == "Selector" && isMainSelectGroupName(group.Name) {
			return group.Name
		}
	}
	if len(cfg.Groups) > 0 {
		return cfg.Groups[0].Name
	}
	if len(cfg.Nodes) > 0 {
		return cfg.Nodes[0].Name
	}
	return ""
}

func defaultSelection(offline *OfflineConfig, current string) string {
	if offline != nil {
		if current != "" && offline.Allowed[current] {
			return current
		}
		if offline.DefaultProxy != "" {
			return offline.DefaultProxy
		}
	}
	return ""
}

type runtimeProfile struct {
	StoreSelected bool `yaml:"store-selected"`
	StoreFakeIP   bool `yaml:"store-fake-ip"`
}

type runtimeDNS struct {
	Enable                bool     `yaml:"enable"`
	IPv6                  bool     `yaml:"ipv6"`
	EnhancedMode          string   `yaml:"enhanced-mode"`
	FakeIPRange           string   `yaml:"fake-ip-range"`
	FakeIPFilter          []string `yaml:"fake-ip-filter"`
	DefaultNameserver     []string `yaml:"default-nameserver"`
	Nameserver            []string `yaml:"nameserver"`
	ProxyServerNameserver []string `yaml:"proxy-server-nameserver"`
}

type runtimeTun struct {
	Enable              bool     `yaml:"enable"`
	Stack               string   `yaml:"stack"`
	Device              string   `yaml:"device"`
	MTU                 int      `yaml:"mtu"`
	AutoRoute           bool     `yaml:"auto-route"`
	AutoDetectInterface bool     `yaml:"auto-detect-interface"`
	StrictRoute         bool     `yaml:"strict-route"`
	AutoRedirect        bool     `yaml:"auto-redirect"`
	IncludeInterface    []string `yaml:"include-interface"`
	IncludePackage      []string `yaml:"include-package"`
	DNSHijack           []string `yaml:"dns-hijack"`
	IPRoute2TableIndex  int      `yaml:"iproute2-table-index"`
	IPRoute2RuleIndex   int      `yaml:"iproute2-rule-index"`
}

type runtimeHeader struct {
	Mode               string         `yaml:"mode"`
	LogLevel           string         `yaml:"log-level"`
	IPv6               bool           `yaml:"ipv6"`
	AllowLan           bool           `yaml:"allow-lan"`
	BindAddress        string         `yaml:"bind-address"`
	ExternalController string         `yaml:"external-controller"`
	Secret             string         `yaml:"secret"`
	UnifiedDelay       bool           `yaml:"unified-delay"`
	TCPConcurrent      bool           `yaml:"tcp-concurrent"`
	FindProcessMode    string         `yaml:"find-process-mode"`
	Profile            runtimeProfile `yaml:"profile"`
	DNS                runtimeDNS     `yaml:"dns"`
	Tun                runtimeTun     `yaml:"tun"`
}

func nodeFromValue(value any) (*yaml.Node, error) {
	raw, err := yaml.Marshal(value)
	if err != nil {
		return nil, err
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	if doc.Kind != yaml.DocumentNode || len(doc.Content) == 0 {
		return nil, errors.New("failed to build yaml node")
	}
	return doc.Content[0], nil
}

func filterGlobalGroup(root *yaml.Node) {
	_, groups := mapKV(root, "proxy-groups")
	if groups == nil || groups.Kind != yaml.SequenceNode {
		return
	}
	out := make([]*yaml.Node, 0, len(groups.Content))
	for _, item := range groups.Content {
		if item.Kind == yaml.MappingNode {
			_, nameNode := mapKV(item, "name")
			if scalarValue(nameNode) == "GLOBAL" {
				continue
			}
		}
		out = append(out, item)
	}
	groups.Content = out
}

// buildRuntimeConfig creates the controlled Mihomo config. It never mutates
// base. selectedPackages is the complete selected-app list. If it is empty,
// TUN is disabled instead of leaving include-package empty (which Mihomo would
// interpret as "capture all apps"): the engine must never capture unrelated
// applications, even if a caller accidentally tries to start it.
func buildRuntimeConfig(base []byte, selectedPackages []string, preferredProxy, secret, tunName, controllerAddr string) ([]byte, error) {
	if strings.TrimSpace(secret) == "" {
		return nil, cliErr("invalid_argument", "内部错误：缺少控制器密钥")
	}
	if tunName == "" {
		tunName = DefaultTunInterface
	}
	if controllerAddr == "" {
		controllerAddr = DefaultController
	}
	root, err := decodeYAMLDocument(base)
	if err != nil {
		return nil, err
	}

	// Reject files that are not usable Clash configs early and give a clear
	// message instead of a low-level Mihomo parser error.
	offline, err := inspectBaseConfig(base)
	if err != nil {
		return nil, err
	}

	var providerNames []string
	if _, providers := mapKV(root, "proxy-providers"); providers != nil && providers.Kind == yaml.MappingNode {
		for i := 0; i+1 < len(providers.Content); i += 2 {
			name := providers.Content[i].Value
			if name != "" {
				providerNames = append(providerNames, name)
			}
		}
	}
	sortStrings(providerNames)

	packages := make([]string, 0, len(selectedPackages))
	for _, pkg := range selectedPackages {
		pkg = strings.TrimSpace(pkg)
		if pkg == "" {
			continue
		}
		if !validPackageName(pkg) {
			return nil, cliErr("invalid_argument", "应用包名不合法："+sanitizeOneLine(pkg, 120))
		}
		packages = append(packages, pkg)
	}
	packages = dedupeSorted(packages)

	filterGlobalGroup(root)

	// Mihomo's auto-generated GLOBAL selector defaults to DIRECT on a fresh
	// profile, which would let the first packets leak outside the proxy until
	// the first API call. Build GLOBAL explicitly with the user's saved exit
	// (or a deterministic proxy fallback) as its first member. This also keeps
	// all inline nodes, strategy groups, and provider nodes selectable.
	desired := defaultSelection(offline, preferredProxy)
	globalProxies := make([]string, 0, 1+len(offline.Groups)+len(offline.Nodes))
	seenGlobal := map[string]bool{}
	addGlobalProxy := func(name string) {
		if name == "" || name == "GLOBAL" || builtinProxyNames[name] || seenGlobal[name] {
			return
		}
		seenGlobal[name] = true
		globalProxies = append(globalProxies, name)
	}
	addGlobalProxy(desired)
	for _, group := range offline.Groups {
		addGlobalProxy(group.Name)
	}
	for _, node := range offline.Nodes {
		addGlobalProxy(node.Name)
	}
	globalGroup := struct {
		Name    string   `yaml:"name"`
		Type    string   `yaml:"type"`
		Proxies []string `yaml:"proxies,omitempty"`
		Use     []string `yaml:"use,omitempty"`
	}{
		Name:    "GLOBAL",
		Type:    "select",
		Proxies: globalProxies,
		Use:     providerNames,
	}
	globalGroupNode, err := nodeFromValue(globalGroup)
	if err != nil {
		return nil, err
	}

	remaining := make([]*yaml.Node, 0, len(root.Content))
	for i := 0; i+1 < len(root.Content); i += 2 {
		key := root.Content[i].Value
		if strippedTopLevel[key] {
			continue
		}
		remaining = append(remaining, root.Content[i], root.Content[i+1])
	}
	// Append our explicit GLOBAL group to proxy-groups (creating the key if
	// absent). Existing proxy-groups were already filtered to remove GLOBAL.
	groupsAttached := false
	for i := 0; i+1 < len(remaining); i += 2 {
		if remaining[i].Value != "proxy-groups" {
			continue
		}
		if remaining[i+1].Kind == yaml.SequenceNode {
			remaining[i+1].Content = append(remaining[i+1].Content, globalGroupNode)
		} else {
			remaining[i+1] = &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq", Content: []*yaml.Node{globalGroupNode}}
		}
		groupsAttached = true
		break
	}
	if !groupsAttached {
		remaining = append(remaining,
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "proxy-groups"},
			&yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq", Content: []*yaml.Node{globalGroupNode}},
		)
	}

	header := runtimeHeader{
		Mode:               "global",
		LogLevel:           "info",
		IPv6:               true,
		AllowLan:           false,
		BindAddress:        "127.0.0.1",
		ExternalController: controllerAddr,
		Secret:             secret,
		UnifiedDelay:       true,
		TCPConcurrent:      true,
		FindProcessMode:    "off",
		Profile: runtimeProfile{
			StoreSelected: true,
			StoreFakeIP:   true,
		},
		DNS: runtimeDNS{
			Enable:       true,
			IPv6:         false,
			EnhancedMode: "fake-ip",
			FakeIPRange:  "198.18.0.1/16",
			FakeIPFilter: []string{
				"*.lan",
				"*.local",
				"+.local",
				"localhost.ptlogin2.qq.com",
				"+.msftconnecttest.com",
				"+.msftncsi.com",
			},
			DefaultNameserver: []string{"223.5.5.5", "119.29.29.29"},
			Nameserver: []string{
				"https://dns.alidns.com/dns-query",
				"https://doh.pub/dns-query",
			},
			ProxyServerNameserver: []string{
				"https://dns.alidns.com/dns-query",
				"https://doh.pub/dns-query",
			},
		},
		Tun: runtimeTun{
			// With no selected packages, leaving TUN enabled and
			// include-package empty would capture every app. Disable TUN.
			Enable:              len(packages) > 0,
			Stack:               runtimeTunStack,
			Device:              tunName,
			MTU:                 9000,
			AutoRoute:           true,
			AutoDetectInterface: true,
			StrictRoute:         true,
			AutoRedirect:        false,
			IncludeInterface:    []string{"lo"},
			IncludePackage:      packages,
			DNSHijack:           []string{"any:53", "tcp://any:53"},
			// Use the same route/rule indexes as Mihomo's Android defaults
			// (table 2022, rules starting at 9000). Custom higher priorities
			// collide with Android's own policy-routing rules on some ROMs.
			IPRoute2TableIndex: runtimeIPRoute2TableIndex,
			IPRoute2RuleIndex:  runtimeIPRoute2RuleIndex,
		},
	}
	headerNode, err := nodeFromValue(header)
	if err != nil {
		return nil, err
	}
	headerNode.Content = append(headerNode.Content, remaining...)
	doc := &yaml.Node{Kind: yaml.DocumentNode, Content: []*yaml.Node{headerNode}}
	var out bytes.Buffer
	enc := yaml.NewEncoder(&out)
	enc.SetIndent(2)
	if err := enc.Encode(doc); err != nil {
		return nil, err
	}
	_ = enc.Close()
	return out.Bytes(), nil
}

func sanitizeValidationOutput(output []byte) string {
	text := strings.ToValidUTF8(string(output), "�")
	text = strings.ReplaceAll(text, "\r\n", "\n")
	lines := strings.Split(text, "\n")
	kept := make([]string, 0, 8)
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		kept = append(kept, line)
	}
	if len(kept) > 8 {
		kept = kept[len(kept)-8:]
	}
	joined := redactSensitiveText(strings.Join(kept, " | "))
	if len(joined) > 1400 {
		joined = joined[len(joined)-1400:]
	}
	return joined
}

// validateRuntimeConfig runs `mihomo -t` against a candidate runtime config.
// It does not touch the active runtime files.
func validateRuntimeConfig(runtime []byte, secret string) error {
	mihomo := paths.MihomoPath
	info, err := os.Stat(mihomo)
	if err != nil || info.IsDir() {
		return cliErr("core_unavailable", "Mihomo 内核文件不存在，请重新安装模块")
	}
	if err := os.MkdirAll(paths.TmpDir, 0o700); err != nil {
		return cliErr("validation_failed", "无法创建校验临时目录")
	}
	tmpDir, err := os.MkdirTemp(paths.TmpDir, "validate-*")
	if err != nil {
		return cliErr("validation_failed", "无法创建校验临时目录")
	}
	defer os.RemoveAll(tmpDir)
	cfgPath := filepath.Join(tmpDir, "config.yaml")
	if err := os.WriteFile(cfgPath, runtime, 0o600); err != nil {
		return cliErr("validation_failed", "无法写入校验配置")
	}
	_ = secret // secret is already embedded in runtime; kept in signature for callers.
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, mihomo, "-t", "-d", tmpDir, "-f", cfgPath)
	output, err := cmd.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return cliErr("validation_failed", "Mihomo 配置校验超时（可能是节点提供者下载失败）")
	}
	if err != nil {
		detail := sanitizeValidationOutput(output)
		if detail == "" {
			detail = err.Error()
		}
		return cliErr("validation_failed", "Clash 配置未通过 Mihomo 校验："+detail)
	}
	return nil
}

func runtimeFingerprint(data []byte) string {
	// SHA-256 is implemented in hash.go to keep config.go focused.
	return sha256Hex(data)
}
