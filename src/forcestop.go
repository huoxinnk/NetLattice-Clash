package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

// runForceStop is a var so handler tests never invoke Android's am binary.
var runForceStop = forceStopWithAm

// handleForceStop force-stops one currently selected app. The WebUI only offers
// this for apps in the tracked/keep-alive list; the backend additionally
// requires the package to be selected so the command cannot target arbitrary
// apps. am force-stop kills every process of the package (including cached
// background processes), which lets the daemon release it from tracked.
func handleForceStop(pkg string) (map[string]any, error) {
	pkg = strings.TrimSpace(pkg)
	if !packageNameRE.MatchString(pkg) {
		return nil, cliErr("invalid_argument", "应用包名格式不正确")
	}
	settings, err := loadSettings()
	if err != nil {
		return nil, cliWrap("force_stop_failed", "读取已选应用失败，无法强行停止", err)
	}
	selected := false
	for _, item := range settings.SelectedPackages {
		if item == pkg {
			selected = true
			break
		}
	}
	if !selected {
		return nil, cliErr("not_selected", "只能强行停止已选择的应用")
	}
	if err := runForceStop(pkg); err != nil {
		detail := sanitizeOneLine(redactSensitiveText(err.Error()), 200)
		if detail != "" {
			return nil, cliErr("force_stop_failed", "强行停止失败："+detail)
		}
		return nil, cliErr("force_stop_failed", "强行停止失败，请重试")
	}
	// Wake the daemon so it re-checks tracked processes immediately instead of
	// waiting for the next poll. A missing daemon/HUP failure is not fatal.
	notifyDaemonReload()
	return map[string]any{"package": pkg, "force_stopped": true}, nil
}

func forceStopWithAm(pkg string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	binary := "/system/bin/am"
	if info, err := os.Stat(binary); err != nil || info.IsDir() {
		binary = "am"
	}
	out, err := exec.CommandContext(ctx, binary, "force-stop", pkg).CombinedOutput()
	if err != nil {
		detail := sanitizeOneLine(redactSensitiveText(strings.TrimSpace(string(out))), 160)
		if detail != "" {
			return fmt.Errorf("%v: %s", err, detail)
		}
		return err
	}
	return nil
}
