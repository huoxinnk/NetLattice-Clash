package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	logExportMaxBytes   = 4 << 20
	logExportDefaultDir = "/sdcard/Download/NetLattice-Clash"
	logExportManualNote = "privacy: 已脱敏 http(s) URL、key=value 凭据与 Bearer token；仍可能含节点名称/地址。"
)

// logExportDir is a variable so tests can redirect the export without touching
// shared storage. The default is the user-visible Downloads folder.
var logExportDir = logExportDefaultDir

type logExportInfo struct {
	Path         string `json:"path"`
	Filename     string `json:"filename"`
	Bytes        int    `json:"bytes"`
	ExportedAt   string `json:"exported_at"`
	Timezone     string `json:"timezone"`
	UTCOffset    string `json:"utc_offset"`
	ServiceLines int    `json:"service_lines"`
	MihomoLines  int    `json:"mihomo_lines"`
	Truncated    bool   `json:"truncated"`
}

// handleExportLogs writes one redacted, chronological .log bundle containing
// both logs to Downloads. It returns the path so the WebUI can show where the
// file went. The UI reverses the same tails (newest first) for reading.
func handleExportLogs() (logExportInfo, error) {
	var info logExportInfo
	service, serviceTruncated, err := tailTextFile(paths.ServiceLog, logExportMaxBytes, 0)
	if err != nil {
		return info, cliErr("export_failed", "读取服务日志失败，无法导出")
	}
	mihomo, mihomoTruncated, err := tailTextFile(paths.MihomoLog, logExportMaxBytes, 0)
	if err != nil {
		return info, cliErr("export_failed", "读取内核日志失败，无法导出")
	}
	service = strings.TrimRight(redactSensitiveText(service), "\n")
	mihomo = strings.TrimRight(redactSensitiveText(mihomo), "\n")

	now := time.Now()
	utcOffset := now.Format("-07:00")
	var out strings.Builder
	out.WriteString("NetLattice Clash 日志导出\n")
	fmt.Fprintf(&out, "version: %s\n", Version)
	fmt.Fprintf(&out, "exported_at: %s\n", now.Format(time.RFC3339))
	fmt.Fprintf(&out, "timezone: %s (UTC%s)\n", time.Local.String(), utcOffset)
	out.WriteString("order: chronological（每个日志段内旧日志在上，新日志在下）\n")
	fmt.Fprintf(&out, "service_log: %s\n", paths.ServiceLog)
	fmt.Fprintf(&out, "mihomo_log: %s\n", paths.MihomoLog)
	out.WriteString(logExportManualNote + "\n")
	if serviceTruncated || mihomoTruncated {
		fmt.Fprintf(&out, "truncated: true（每个文件仅保留最近 %d 字节）\n", logExportMaxBytes)
	}
	out.WriteString("\n===== service.log（按时间顺序，新日志在下） =====\n")
	if service == "" {
		out.WriteString("（空）\n")
	} else {
		out.WriteString(service)
		out.WriteString("\n")
	}
	out.WriteString("\n===== mihomo.log（按时间顺序，新日志在下） =====\n")
	if mihomo == "" {
		out.WriteString("（空）\n")
	} else {
		out.WriteString(mihomo)
		out.WriteString("\n")
	}
	data := []byte(out.String())

	if err := os.MkdirAll(logExportDir, 0o755); err != nil {
		return info, cliErr("export_failed", "创建下载目录失败，请确认存储已挂载")
	}
	base := "NetLattice-Clash-logs-" + now.Format("20060102-150405")
	path := filepath.Join(logExportDir, base+".log")
	for suffix := 2; ; suffix++ {
		_, statErr := os.Stat(path)
		if os.IsNotExist(statErr) {
			break
		}
		if statErr != nil {
			return info, cliErr("export_failed", "检查导出文件失败")
		}
		if suffix > 100 {
			return info, cliErr("export_failed", "导出文件名冲突，请稍后重试")
		}
		path = filepath.Join(logExportDir, fmt.Sprintf("%s-%d.log", base, suffix))
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return info, cliErr("export_failed", "写入日志文件失败，请确认存储空间与权限")
	}
	return logExportInfo{
		Path:         path,
		Filename:     filepath.Base(path),
		Bytes:        len(data),
		ExportedAt:   now.Format(time.RFC3339),
		Timezone:     time.Local.String(),
		UTCOffset:    utcOffset,
		ServiceLines: countLogLines(service),
		MihomoLines:  countLogLines(mihomo),
		Truncated:    serviceTruncated || mihomoTruncated,
	}, nil
}

func countLogLines(text string) int {
	if text == "" {
		return 0
	}
	return strings.Count(text, "\n") + 1
}
