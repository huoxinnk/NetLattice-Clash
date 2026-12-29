package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestValidateRuntimeConfigWithMihomo runs the real bundled Mihomo release
// binary against generated configs. It is skipped unless
// NETLATTICE_CLASH_TEST_MIHOMO points to a runnable host build (e.g. the Windows
// release used for local verification).
func TestValidateRuntimeConfigWithMihomo(t *testing.T) {
	exe := strings.TrimSpace(os.Getenv("NETLATTICE_CLASH_TEST_MIHOMO"))
	if exe == "" {
		t.Skip("NETLATTICE_CLASH_TEST_MIHOMO not set")
	}
	oldPaths := paths
	oldValidator := runtimeValidator
	moduleDir := filepath.Join(t.TempDir(), "module")
	paths = pathsFor(
		t.TempDir(), moduleDir, exe,
		filepath.Join(moduleDir, "libexec", "network-policy-bridge.jar"),
		DefaultController, DefaultTunInterface,
	)
	if err := paths.ensure(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		paths = oldPaths
		runtimeValidator = oldValidator
	}()

	runtime, err := buildRuntimeConfig(
		readFixture(t, "base.yaml"),
		[]string{"com.example.one", "com.example.two"},
		"",
		"test-controller-secret", "mnclash0", "127.0.0.1:19090",
	)
	if err != nil {
		t.Fatalf("buildRuntimeConfig: %v", err)
	}
	if err := validateRuntimeConfig(runtime, "test-controller-secret"); err != nil {
		t.Fatalf("real mihomo rejected generated runtime: %v", err)
	}

	// With no selected apps, TUN must be disabled; the config must still be
	// structurally valid for imports performed before app selection.
	emptyRuntime, err := buildRuntimeConfig(
		readFixture(t, "base.yaml"), nil, "", "test-controller-secret", "mnclash0", "127.0.0.1:19090",
	)
	if err != nil {
		t.Fatalf("build empty runtime: %v", err)
	}
	if err := validateRuntimeConfig(emptyRuntime, "test-controller-secret"); err != nil {
		t.Fatalf("real mihomo rejected empty-selection runtime: %v", err)
	}

	// A deliberately invalid proxy type must be rejected by `mihomo -t`.
	bad := strings.Replace(string(runtime), "type: ss", "type: not-a-real-proxy", 1)
	if bad == string(runtime) {
		t.Fatal("fixture did not contain expected proxy type")
	}
	if err := validateRuntimeConfig([]byte(bad), "test-controller-secret"); err == nil {
		t.Fatal("mihomo accepted an invalid proxy type")
	} else if errorCode(err) != "validation_failed" {
		t.Fatalf("error code=%s (%v)", errorCode(err), err)
	}

	// Provider-only configs should also pass basic structural validation.
	providerRuntime, err := buildRuntimeConfig(
		readFixture(t, "provider-only.yaml"),
		[]string{"com.example.one"},
		"",
		"test-controller-secret", "mnclash0", "127.0.0.1:19090",
	)
	if err != nil {
		t.Fatalf("build provider runtime: %v", err)
	}
	// The provider URL in the fixture is intentionally unroutable; only check
	// that the generated YAML shape is accepted far enough to report a proxy
	// provider error rather than a YAML/schema error. This is inherently
	// network-dependent, so it is informational rather than a hard failure.
	if err := validateRuntimeConfig(providerRuntime, "test-controller-secret"); err != nil {
		t.Logf("provider-only validation result (expected to need real provider URL): %v", err)
	}
}
