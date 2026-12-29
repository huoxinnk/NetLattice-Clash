package main

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

func freeTCPPort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("find free port: %v", err)
	}
	defer listener.Close()
	return listener.Addr().(*net.TCPAddr).Port
}

// makeTUNLessRuntime disables TUN and points the controller at a free local
// port. It is used only by the host-side API integration test.
func makeTUNLessRuntime(t *testing.T, runtime []byte, controller string) []byte {
	t.Helper()
	var m map[string]any
	if err := yaml.Unmarshal(runtime, &m); err != nil {
		t.Fatalf("parse runtime: %v", err)
	}
	tun, ok := m["tun"].(map[string]any)
	if !ok {
		t.Fatal("runtime has no tun mapping")
	}
	tun["enable"] = false
	m["external-controller"] = controller
	m["secret"] = "test-secret"
	out, err := yaml.Marshal(m)
	if err != nil {
		t.Fatalf("marshal TUN-less runtime: %v", err)
	}
	return out
}

// TestMihomoAPIIntegration validates the exact API parsing and GLOBAL selection
// logic against a real Mihomo v1.19.36 host build. Set
// NETLATTICE_CLASH_TEST_MIHOMO to a runnable Windows/Linux executable. On a
// normal Android build this test is skipped.
func TestMihomoAPIIntegration(t *testing.T) {
	exe := strings.TrimSpace(os.Getenv("NETLATTICE_CLASH_TEST_MIHOMO"))
	if exe == "" {
		t.Skip("NETLATTICE_CLASH_TEST_MIHOMO not set")
	}
	oldPaths := paths
	oldValidator := runtimeValidator
	port := freeTCPPort(t)
	controller := fmt.Sprintf("127.0.0.1:%d", port)
	runtimeDir := t.TempDir()
	dataDir := t.TempDir()
	paths = pathsFor(dataDir, t.TempDir(), exe, filepath.Join(dataDir, "bridge.jar"), controller, DefaultTunInterface)
	if err := paths.ensure(); err != nil {
		t.Fatal(err)
	}
	paths.RuntimeDir = runtimeDir
	paths.RuntimeConfig = filepath.Join(runtimeDir, "config.yaml")
	paths.SecretFile = filepath.Join(runtimeDir, "secret")
	if err := os.WriteFile(paths.SecretFile, []byte("test-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	defer func() {
		paths = oldPaths
		runtimeValidator = oldValidator
	}()

	runtime, err := buildRuntimeConfig(
		readFixture(t, "base.yaml"),
		[]string{"com.example.one", "com.example.two"},
		"新加坡 01",
		"test-secret",
		"mnclash0",
		controller,
	)
	if err != nil {
		t.Fatalf("buildRuntimeConfig: %v", err)
	}
	hostRuntime := makeTUNLessRuntime(t, runtime, controller)
	if err := os.WriteFile(paths.RuntimeConfig, hostRuntime, 0o600); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(runtimeDir, "mihomo.log")
	logFile, err := os.Create(logPath)
	if err != nil {
		t.Fatal(err)
	}
	defer logFile.Close()
	cmd := exec.Command(exe, "-d", runtimeDir, "-f", paths.RuntimeConfig)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		t.Fatalf("start mihomo: %v", err)
	}
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	defer func() {
		_ = cmd.Process.Kill()
		<-done
	}()

	api, err := newMihomoAPI()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var version apiVersion
	for {
		version, err = api.Version(ctx)
		if err == nil {
			break
		}
		if ctx.Err() != nil {
			logs, _ := os.ReadFile(logPath)
			t.Fatalf("mihomo API never became ready: %v\nlogs: %s", err, logs)
		}
		time.Sleep(150 * time.Millisecond)
	}
	if version.Version == "" {
		t.Fatalf("empty version: %+v", version)
	}

	global, err := api.Global(ctx)
	if err != nil {
		t.Fatalf("GLOBAL: %v", err)
	}
	// Our explicit GLOBAL group must start at the saved exit rather than DIRECT.
	if global.Now != "新加坡 01" {
		t.Fatalf("initial GLOBAL.now=%q, want saved exit 新加坡 01 (all=%v)", global.Now, global.All)
	}
	for _, name := range global.All {
		if name == "DIRECT" || name == "REJECT" || name == "COMPATIBLE" || name == "GLOBAL" {
			t.Fatalf("builtin %q leaked into explicit GLOBAL group: %v", name, global.All)
		}
	}
	proxies, err := api.AllProxies(ctx)
	if err != nil {
		t.Fatalf("Proxies: %v", err)
	}
	for _, want := range []string{"GLOBAL", "新加坡 01", "香港 01", "🚀 节点选择", "♻️ 自动选择"} {
		if _, ok := proxies[want]; !ok {
			t.Fatalf("proxies map missing %q (keys=%v)", want, proxyKeys(proxies))
		}
	}
	if proxies["香港 01"].Type != "Shadowsocks" || proxies["新加坡 01"].Type != "Vmess" {
		t.Fatalf("proxy type parse failed: 香港=%+v 新加坡=%+v", proxies["香港 01"], proxies["新加坡 01"])
	}
	options := liveOptions(proxies, global)
	if len(options) != 4 {
		t.Fatalf("live options=%d, want 2 groups + 2 nodes: %+v", len(options), options)
	}
	if options[0].Kind != "group" || options[2].Kind != "node" {
		t.Fatalf("live options order wrong: %+v", options)
	}
	selected := 0
	for _, opt := range options {
		if opt.Selected {
			selected++
			if opt.Name != "新加坡 01" {
				t.Fatalf("selected option=%q, want 新加坡 01", opt.Name)
			}
		}
	}
	if selected != 1 {
		t.Fatalf("selected options=%d, want 1", selected)
	}

	current, effective, chain := effectiveChain(proxies, global)
	if current != "新加坡 01" || effective != "新加坡 01" || strings.Join(chain, ">") != "GLOBAL>新加坡 01" {
		t.Fatalf("chain=%q effective=%q chain=%v", current, effective, chain)
	}
	if err := api.SetGlobal(ctx, "香港 01"); err != nil {
		t.Fatalf("SetGlobal: %v", err)
	}
	global, _ = api.Global(ctx)
	if global.Now != "香港 01" {
		t.Fatalf("GLOBAL after PUT=%q", global.Now)
	}
	if err := api.SetGlobal(ctx, "🚀 节点选择"); err != nil {
		t.Fatalf("SetGlobal group: %v", err)
	}
	global, _ = api.Global(ctx)
	proxies, _ = api.AllProxies(ctx)
	current, effective, chain = effectiveChain(proxies, global)
	if current != "🚀 节点选择" || len(chain) < 2 || effective == "" || effective == "DIRECT" {
		t.Fatalf("group chain: current=%q effective=%q chain=%v", current, effective, chain)
	}
}

// TestMihomoProviderIntegration validates proxy-provider-only configs: our
// explicit GLOBAL group uses `use`, and provider nodes must be merged from
// /providers/proxies because they do not exist in /proxies.
func TestMihomoProviderIntegration(t *testing.T) {
	exe := strings.TrimSpace(os.Getenv("NETLATTICE_CLASH_TEST_MIHOMO"))
	if exe == "" {
		t.Skip("NETLATTICE_CLASH_TEST_MIHOMO not set")
	}
	oldPaths := paths
	oldValidator := runtimeValidator
	port := freeTCPPort(t)
	controller := fmt.Sprintf("127.0.0.1:%d", port)
	dataDir := t.TempDir()
	runtimeDir := t.TempDir()
	paths = pathsFor(dataDir, t.TempDir(), exe, filepath.Join(dataDir, "bridge.jar"), controller, DefaultTunInterface)
	if err := paths.ensure(); err != nil {
		t.Fatal(err)
	}
	paths.RuntimeDir = runtimeDir
	paths.RuntimeConfig = filepath.Join(runtimeDir, "config.yaml")
	paths.SecretFile = filepath.Join(runtimeDir, "secret")
	if err := os.WriteFile(paths.SecretFile, []byte("test-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	defer func() {
		paths = oldPaths
		runtimeValidator = oldValidator
	}()

	providerPath := filepath.Join(runtimeDir, "provider.yaml")
	providerYAML := `proxies:
  - name: "本地节点1"
    type: socks5
    server: 127.0.0.1
    port: 1
  - name: "本地节点2"
    type: socks5
    server: 127.0.0.1
    port: 1
`
	if err := os.WriteFile(providerPath, []byte(providerYAML), 0o600); err != nil {
		t.Fatal(err)
	}
	baseMap := map[string]any{
		"proxy-providers": map[string]any{
			"local": map[string]any{"type": "file", "path": providerPath},
		},
		"proxy-groups": []any{
			map[string]any{"name": "提供商选择", "type": "select", "use": []any{"local"}},
			map[string]any{
				"name": "提供商自动", "type": "url-test", "use": []any{"local"},
				"url": "https://www.gstatic.com/generate_204", "interval": 3600,
			},
		},
	}
	base, err := yaml.Marshal(baseMap)
	if err != nil {
		t.Fatal(err)
	}
	runtime, err := buildRuntimeConfig(base, []string{"com.example.one"}, "提供商选择", "test-secret", "mnclash0", controller)
	if err != nil {
		t.Fatalf("buildRuntimeConfig provider: %v", err)
	}
	hostRuntime := makeTUNLessRuntime(t, runtime, controller)
	if err := os.WriteFile(paths.RuntimeConfig, hostRuntime, 0o600); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(runtimeDir, "mihomo.log")
	logFile, err := os.Create(logPath)
	if err != nil {
		t.Fatal(err)
	}
	defer logFile.Close()
	cmd := exec.Command(exe, "-d", runtimeDir, "-f", paths.RuntimeConfig)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		t.Fatalf("start mihomo: %v", err)
	}
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	defer func() {
		_ = cmd.Process.Kill()
		<-done
	}()

	api, err := newMihomoAPI()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for {
		if _, err = api.Version(ctx); err == nil {
			break
		}
		if ctx.Err() != nil {
			logs, _ := os.ReadFile(logPath)
			t.Fatalf("mihomo provider API never ready: %v\nlogs: %s", err, logs)
		}
		time.Sleep(150 * time.Millisecond)
	}

	proxies, err := api.AllProxies(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"本地节点1", "本地节点2", "提供商选择", "提供商自动"} {
		if _, ok := proxies[want]; !ok {
			t.Fatalf("merged proxies missing provider node/group %q; keys=%v", want, proxyKeys(proxies))
		}
	}
	if proxies["本地节点1"].ProviderName != "local" {
		t.Fatalf("provider node missing provider-name: %+v", proxies["本地节点1"])
	}
	if proxies["本地节点1"].Type != "Socks5" {
		t.Fatalf("provider node type=%q", proxies["本地节点1"].Type)
	}
	global, err := api.Global(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if global.Now != "提供商选择" {
		t.Fatalf("provider GLOBAL.now=%q, want first listed group 提供商选择 (all=%v)", global.Now, global.All)
	}
	options := liveOptions(proxies, global)
	if len(options) != 4 {
		t.Fatalf("provider options=%d, want 2 groups + 2 nodes: %+v", len(options), options)
	}
	nodeCount := 0
	for _, opt := range options {
		if opt.Kind == "node" {
			nodeCount++
			if opt.ProviderName != "local" {
				t.Fatalf("provider node option lost provider name: %+v", opt)
			}
		}
	}
	if nodeCount != 2 {
		t.Fatalf("provider nodes=%d, want 2", nodeCount)
	}

	// Selecting a provider node must work even though it is absent from
	// /proxies; the merged snapshot makes the UI flow validate it, and the
	// controller's PUT accepts the name.
	if err := api.SetGlobal(ctx, "本地节点2"); err != nil {
		t.Fatalf("SetGlobal provider node: %v", err)
	}
	global, _ = api.Global(ctx)
	if global.Now != "本地节点2" {
		t.Fatalf("GLOBAL.now after provider node PUT=%q", global.Now)
	}
	proxies, _ = api.AllProxies(ctx)
	current, effective, chain := effectiveChain(proxies, global)
	if current != "本地节点2" || effective != "本地节点2" || strings.Join(chain, ">") != "GLOBAL>本地节点2" {
		t.Fatalf("provider chain: current=%q effective=%q chain=%v", current, effective, chain)
	}
}

func proxyKeys(proxies map[string]apiProxy) []string {
	out := make([]string, 0, len(proxies))
	for key := range proxies {
		out = append(out, key)
	}
	sortStrings(out)
	return out
}
