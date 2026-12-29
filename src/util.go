package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var packageNameRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$`)
var uploadIDRE = regexp.MustCompile(`^[a-f0-9]{32}$`)
var urlInTextRE = regexp.MustCompile(`https?://[^\s"'<>]+`)
var secretPairRE = regexp.MustCompile(`(?i)\b(password|passwd|token|secret|uuid|key)=([^\s&"']+)`)
var bearerTokenRE = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+`)

// redactSensitiveText removes URL-shaped strings and common credential pairs
// from text shown in the WebUI. Full logs stay in root-only files for
// diagnostics; we only sanitize copies surfaced in errors/status/log views.
func redactSensitiveText(text string) string {
	text = urlInTextRE.ReplaceAllString(text, "<url>")
	text = secretPairRE.ReplaceAllString(text, "$1=<redacted>")
	text = bearerTokenRE.ReplaceAllString(text, "Bearer <redacted>")
	return text
}

// CLIError is a user-facing error with a stable machine code.
type CLIError struct {
	Code    string
	Message string
	Err     error
}

func (e *CLIError) Error() string {
	if e.Err != nil {
		return e.Message + ": " + e.Err.Error()
	}
	return e.Message
}

func (e *CLIError) Unwrap() error { return e.Err }

func cliErr(code, message string) *CLIError {
	return &CLIError{Code: code, Message: message}
}

func cliWrap(code, message string, err error) *CLIError {
	return &CLIError{Code: code, Message: message, Err: err}
}

func errorCode(err error) string {
	var ce *CLIError
	if errors.As(err, &ce) {
		return ce.Code
	}
	return "internal_error"
}

func errorMessage(err error) string {
	var ce *CLIError
	if errors.As(err, &ce) {
		return ce.Message
	}
	return err.Error()
}

func nowRFC3339() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func formatTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

func randomHex(nBytes int) (string, error) {
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func atomicWriteFile(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(name)
	}
	if err := tmp.Chmod(perm); err != nil {
		cleanup()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(name)
		return err
	}
	if err := os.Rename(name, path); err != nil {
		_ = os.Remove(name)
		return err
	}
	_ = os.Chmod(path, perm)
	return nil
}

func decodeB64(value string) ([]byte, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return []byte{}, nil
	}
	// Accept standard padded Base64 first; tolerate missing padding for
	// convenience when a caller constructs arguments manually.
	if decoded, err := base64.StdEncoding.DecodeString(value); err == nil {
		return decoded, nil
	}
	if decoded, err := base64.RawStdEncoding.DecodeString(value); err == nil {
		return decoded, nil
	}
	return nil, cliErr("invalid_argument", "参数不是有效的 Base64 文本")
}

func decodeB64Text(value string) (string, error) {
	raw, err := decodeB64(value)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(raw) {
		return "", cliErr("invalid_argument", "参数不是有效的 UTF-8 文本")
	}
	return string(raw), nil
}

func encodeB64Text(value string) string {
	return base64.StdEncoding.EncodeToString([]byte(value))
}

func validPackageName(name string) bool {
	return packageNameRE.MatchString(name)
}

func dedupeSorted(items []string) []string {
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		out = append(out, item)
	}
	sortStrings(out)
	return out
}

func sortStrings(items []string) {
	// Small insertion sort avoids pulling sort into trivial helpers and is
	// deterministic; the largest list here is a few thousand package names.
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && items[j] < items[j-1]; j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
}

func sortedSet(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for key, enabled := range set {
		if enabled {
			out = append(out, key)
		}
	}
	sortStrings(out)
	return out
}

func setFromStrings(items []string) map[string]bool {
	set := make(map[string]bool, len(items))
	for _, item := range items {
		set[item] = true
	}
	return set
}

func sameStringSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	as := append([]string(nil), a...)
	bs := append([]string(nil), b...)
	sortStrings(as)
	sortStrings(bs)
	for i := range as {
		if as[i] != bs[i] {
			return false
		}
	}
	return true
}

func sanitizeOneLine(value string, max int) string {
	value = strings.ReplaceAll(value, "\r", " ")
	value = strings.ReplaceAll(value, "\n", " ")
	value = strings.TrimSpace(value)
	if max > 0 && len(value) > max {
		value = value[:max] + "…"
	}
	return value
}

func safeHost(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ""
	}
	return u.Host
}

func readLimited(path string, max int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > max {
		return nil, fmt.Errorf("file exceeds %d bytes", max)
	}
	return data, nil
}

func tailTextFile(path string, maxBytes int64, maxLines int) (text string, truncated bool, err error) {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return "", false, nil
		}
		return "", false, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", false, err
	}
	size := info.Size()
	readBytes := size
	if readBytes > maxBytes {
		readBytes = maxBytes
		truncated = true
	}
	if readBytes > 0 {
		if _, err := f.Seek(size-readBytes, io.SeekStart); err != nil {
			return "", false, err
		}
	}
	buf := make([]byte, readBytes)
	if _, err := io.ReadFull(f, buf); err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return "", false, err
	}
	text = strings.ToValidUTF8(string(buf), "�")
	if maxLines > 0 {
		lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
		if len(lines) > maxLines {
			lines = lines[len(lines)-maxLines:]
			truncated = true
		}
		text = strings.Join(lines, "\n")
	}
	return text, truncated, nil
}

// reverseLogLines puts the newest line first. Log files are append-only, so
// the WebUI and downloaded log bundles reverse the tail for display.
func reverseLogLines(text string) string {
	if text == "" {
		return ""
	}
	text = strings.TrimRight(text, "\n")
	if text == "" {
		return ""
	}
	lines := strings.Split(text, "\n")
	for i, j := 0, len(lines)-1; i < j; i, j = i+1, j-1 {
		lines[i], lines[j] = lines[j], lines[i]
	}
	return strings.Join(lines, "\n")
}

func parsePIDFile(path string) int {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || pid <= 0 {
		return 0
	}
	return pid
}
