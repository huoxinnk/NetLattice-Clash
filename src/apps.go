package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const appCacheTTL = 10 * time.Minute

type PackageInfo struct {
	PackageName string `json:"packageName"`
	Label       string `json:"label"`
	IsSystem    *bool  `json:"isSystem"`
}

type appCatalogCache struct {
	GeneratedAt string        `json:"generated_at"`
	Source      string        `json:"source"`
	Warning     string        `json:"warning"`
	Packages    []PackageInfo `json:"packages"`
}

type bridgePackage struct {
	PackageName string `json:"packageName"`
	AppLabel    string `json:"appLabel"`
	IsSystem    *bool  `json:"isSystem"`
}

type bridgeCatalog struct {
	Schema   int             `json:"schema"`
	Scope    string          `json:"scope"`
	Packages []bridgePackage `json:"packages"`
}

type appCatalogResult struct {
	Source   string
	Warning  string
	Packages []PackageInfo
}

func trimLabel(label, packageName string) string {
	label = strings.TrimSpace(label)
	if label == "" {
		label = packageName
	}
	if utf8.RuneCountInString(label) > 128 {
		runes := []rune(label)
		label = string(runes[:128]) + "…"
	}
	return label
}

func parseBridgeCatalog(data []byte) ([]PackageInfo, error) {
	var catalog bridgeCatalog
	if err := json.Unmarshal(data, &catalog); err != nil {
		return nil, err
	}
	if catalog.Schema != 1 || catalog.Scope != "owner_user" {
		return nil, errors.New("unexpected catalog schema")
	}
	if len(catalog.Packages) > 4096 {
		return nil, errors.New("catalog too large")
	}
	seen := map[string]bool{}
	out := make([]PackageInfo, 0, len(catalog.Packages))
	for _, pkg := range catalog.Packages {
		name := strings.TrimSpace(pkg.PackageName)
		if !validPackageName(name) || seen[name] {
			continue
		}
		seen[name] = true
		// Copy the system flag: the bridge always supplies it, older custom
		// bridges may omit it, in which case the UI shows null/unknown.
		var isSystem *bool
		if pkg.IsSystem != nil {
			v := *pkg.IsSystem
			isSystem = &v
		}
		out = append(out, PackageInfo{
			PackageName: name,
			Label:       trimLabel(pkg.AppLabel, name),
			IsSystem:    isSystem,
		})
	}
	if len(out) == 0 {
		return nil, errors.New("empty catalog")
	}
	return out, nil
}

func readAppCatalogBridge() ([]PackageInfo, error) {
	if _, err := os.Stat(paths.JarPath); err != nil {
		return nil, fmt.Errorf("app catalog bridge jar missing: %w", err)
	}
	appProcess := "/system/bin/app_process"
	if _, err := os.Stat(appProcess); err != nil {
		return nil, fmt.Errorf("app_process unavailable: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, appProcess, "/system/bin", "io.github.magicnet.AppCatalogBridge")
	cmd.Env = append(os.Environ(), "CLASSPATH="+paths.JarPath)
	out, err := cmd.Output()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, errors.New("app catalog bridge timed out")
	}
	if err != nil {
		return nil, fmt.Errorf("app catalog bridge failed: %w", err)
	}
	packages, parseErr := parseBridgeCatalog(out)
	if parseErr != nil {
		return nil, fmt.Errorf("app catalog bridge returned invalid data: %w", parseErr)
	}
	return packages, nil
}

func readFallbackCatalog() ([]PackageInfo, error) {
	pm := "/system/bin/pm"
	if _, err := os.Stat(pm); err != nil {
		found, err := exec.LookPath("pm")
		if err != nil {
			return nil, errors.New("pm unavailable")
		}
		pm = found
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, pm, "list", "packages")
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	packages := make([]PackageInfo, 0, 128)
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "package:") {
			continue
		}
		name := strings.TrimSpace(strings.TrimPrefix(line, "package:"))
		if !validPackageName(name) || seen[name] {
			continue
		}
		seen[name] = true
		packages = append(packages, PackageInfo{
			PackageName: name,
			Label:       name,
			IsSystem:    nil,
		})
	}
	if len(packages) == 0 {
		return nil, errors.New("pm returned no packages")
	}
	sort.Slice(packages, func(i, j int) bool { return packages[i].PackageName < packages[j].PackageName })
	return packages, nil
}

func readAppCatalogCache() (appCatalogCache, error) {
	var cache appCatalogCache
	data, err := os.ReadFile(paths.AppsCache)
	if err != nil {
		return cache, err
	}
	if err := json.Unmarshal(data, &cache); err != nil {
		return cache, err
	}
	return cache, nil
}

func saveAppCatalogCache(cache appCatalogCache) {
	data, err := json.Marshal(cache)
	if err != nil {
		return
	}
	_ = atomicWriteFile(paths.AppsCache, data, 0o600)
}

func cacheFresh(cache appCatalogCache) bool {
	generated, err := time.Parse(time.RFC3339, cache.GeneratedAt)
	if err != nil {
		return false
	}
	age := time.Since(generated)
	return age >= 0 && age < appCacheTTL && len(cache.Packages) > 0
}

// loadAppCatalog uses a fresh cache, tries the Android app-process bridge, then
// falls back to package names from `pm list packages`. Any refresh failure is
// allowed to fall back to an older cache so the Apps page does not go blank.
func loadAppCatalog(force bool) (appCatalogResult, error) {
	cached, cacheErr := readAppCatalogCache()
	if !force && cacheErr == nil && cacheFresh(cached) {
		return appCatalogResult{Source: cached.Source, Warning: cached.Warning, Packages: cached.Packages}, nil
	}
	if packages, err := readAppCatalogBridge(); err == nil {
		result := appCatalogResult{Source: "bridge", Packages: packages}
		saveAppCatalogCache(appCatalogCache{
			GeneratedAt: nowRFC3339(), Source: result.Source, Packages: result.Packages,
		})
		return result, nil
	}
	bridgeErr := "应用目录桥不可用，已回退为包名列表（系统应用标签不可用）"
	if packages, err := readFallbackCatalog(); err == nil {
		result := appCatalogResult{Source: "fallback", Warning: bridgeErr, Packages: packages}
		saveAppCatalogCache(appCatalogCache{
			GeneratedAt: nowRFC3339(), Source: result.Source, Warning: result.Warning, Packages: result.Packages,
		})
		return result, nil
	}
	if cacheErr == nil && len(cached.Packages) > 0 {
		cached.Warning = "刷新应用列表失败，当前显示的是缓存结果"
		return appCatalogResult{Source: cached.Source, Warning: cached.Warning, Packages: cached.Packages}, nil
	}
	return appCatalogResult{}, cliErr("apps_unavailable", "无法读取应用列表，请确认设备已获得 root 权限")
}
