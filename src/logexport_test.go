package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReverseLogLines(t *testing.T) {
	cases := map[string]string{
		"":          "",
		"one":       "one",
		"a\nb\nc":   "c\nb\na",
		"a\nb\nc\n": "c\nb\na",
		"a\n\nb\n":  "b\n\na",
		"\n":        "",
	}
	for input, want := range cases {
		if got := reverseLogLines(input); got != want {
			t.Fatalf("reverseLogLines(%q)=%q, want %q", input, got, want)
		}
	}
}

func TestExportLogsWritesRedactedChronologicalBundle(t *testing.T) {
	setupTestEnv(t)
	oldDir := logExportDir
	logExportDir = t.TempDir()
	t.Cleanup(func() { logExportDir = oldDir })

	service := "SERVICE-OLD https://example.com/private?token=abc123\nSERVICE-NEW\n"
	mihomo := "MIHOMO-OLD password=hunter2\nMIHOMO-NEW Authorization: Bearer xyz.abc\n"
	if err := os.WriteFile(paths.ServiceLog, []byte(service), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths.MihomoLog, []byte(mihomo), 0o600); err != nil {
		t.Fatal(err)
	}

	info, err := handleExportLogs()
	if err != nil {
		t.Fatal(err)
	}
	if info.Path == "" || info.Filename == "" || filepath.Base(info.Path) != info.Filename {
		t.Fatalf("bad export identity: %+v", info)
	}
	if filepath.Dir(info.Path) != logExportDir {
		t.Fatalf("export dir=%q, want %q", filepath.Dir(info.Path), logExportDir)
	}
	if !strings.HasSuffix(info.Filename, ".log") {
		t.Fatalf("export filename is not a .log: %q", info.Filename)
	}
	if info.ServiceLines != 2 || info.MihomoLines != 2 {
		t.Fatalf("line counts: %+v", info)
	}
	if info.Timezone == "" || info.UTCOffset == "" {
		t.Fatalf("missing timezone fields: %+v", info)
	}
	if _, err := time.Parse(time.RFC3339, info.ExportedAt); err != nil {
		t.Fatalf("exported_at=%q: %v", info.ExportedAt, err)
	}

	data, err := os.ReadFile(info.Path)
	if err != nil {
		t.Fatal(err)
	}
	if len(data) != info.Bytes {
		t.Fatalf("bytes=%d, file=%d", info.Bytes, len(data))
	}
	content := string(data)
	for _, secret := range []string{"example.com/private", "abc123", "hunter2", "xyz.abc"} {
		if strings.Contains(content, secret) {
			t.Fatalf("export leaked %q", secret)
		}
	}
	for _, marker := range []string{
		"NetLattice Clash 日志导出", "order: chronological", "===== service.log", "===== mihomo.log",
		"<url>", "password=<redacted>", "Bearer <redacted>", "privacy:",
	} {
		if !strings.Contains(content, marker) {
			t.Fatalf("export missing %q:\n%s", marker, content)
		}
	}
	if strings.Index(content, "SERVICE-OLD") > strings.Index(content, "SERVICE-NEW") {
		t.Fatalf("service section is not chronological:\n%s", content)
	}
	if strings.Index(content, "MIHOMO-OLD") > strings.Index(content, "MIHOMO-NEW") {
		t.Fatalf("mihomo section is not chronological:\n%s", content)
	}
	if strings.Contains(content, "\n\n\n===== mihomo.log") {
		t.Fatalf("empty line moved to the top by reversal:\n%s", content)
	}

	// Two clicks within the same second must not overwrite the first file.
	second, err := handleExportLogs()
	if err != nil {
		t.Fatal(err)
	}
	if second.Path == info.Path {
		t.Fatal("second export reused the same path")
	}
	if info2, err := os.Stat(info.Path); err != nil || info2.Size() == 0 {
		t.Fatalf("first export disappeared after second export: %v", err)
	}
}
