package main

import (
	"regexp"
	"strings"
)

// `dumpsys activity activities` prints a record like:
//
//	topResumedActivity=ActivityRecord{e3c5c6 u0 com.example.app/.MainActivity t123}
//
// `dumpsys window windows` prints a record like:
//
//	mCurrentFocus=Window{a1b2 u0 com.example.app/com.example.app.MainActivity}
//
// OEM builds occasionally omit the "u0 " user token, so it is optional here.
var recordPackageRE = regexp.MustCompile(`\b(?:u\d+\s+)?([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)/`)

func extractForegroundPackage(line string) string {
	match := recordPackageRE.FindStringSubmatch(line)
	if len(match) < 2 {
		return ""
	}
	if !validPackageName(match[1]) {
		return ""
	}
	return match[1]
}

func parseForegroundFromActivityDump(output string) string {
	lines := splitLines(output)
	// Highest priority: the dedicated top-resumed record on Android 13+.
	for _, line := range lines {
		if containsAny(line, "topResumedActivity") {
			if pkg := extractForegroundPackage(line); pkg != "" {
				return pkg
			}
		}
	}
	// Android 8-12 and some OEM variants.
	for _, line := range lines {
		if containsAny(line, "mResumedActivity", "ResumedActivity") {
			if pkg := extractForegroundPackage(line); pkg != "" {
				return pkg
			}
		}
	}
	// Older builds / some OEM dumps.
	for _, line := range lines {
		if containsAny(line, "mFocusedApp", "mFocusedActivity", "mCurrentFocus") {
			if pkg := extractForegroundPackage(line); pkg != "" {
				return pkg
			}
		}
	}
	return ""
}

func parseForegroundFromWindowDump(output string) string {
	lines := splitLines(output)
	for _, key := range []string{"mCurrentFocus", "mFocusedWindow", "mFocusedApp"} {
		for _, line := range lines {
			if containsAny(line, key) {
				if pkg := extractForegroundPackage(line); pkg != "" {
					return pkg
				}
			}
		}
	}
	return ""
}

func splitLines(output string) []string {
	lines := make([]string, 0, 64)
	start := 0
	for i := 0; i < len(output); i++ {
		if output[i] == '\n' || output[i] == '\r' {
			if i > start {
				lines = append(lines, output[start:i])
			}
			start = i + 1
		}
	}
	if start < len(output) {
		lines = append(lines, output[start:])
	}
	return lines
}

func containsAny(s string, needles ...string) bool {
	for _, needle := range needles {
		if needle != "" && strings.Contains(s, needle) {
			return true
		}
	}
	return false
}

// processBaseName converts a /proc/<pid>/cmdline-style string into the Android
// package component. App processes look like "com.example.app" or
// "com.example.app:remote"; argv[0] is everything before the first space.
func processBaseName(cmdline string) string {
	name := cmdline
	if idx := strings.IndexByte(name, ' '); idx >= 0 {
		name = name[:idx]
	}
	if idx := strings.IndexByte(name, ':'); idx >= 0 {
		name = name[:idx]
	}
	return name
}
