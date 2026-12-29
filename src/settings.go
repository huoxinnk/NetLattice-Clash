package main

import (
	"encoding/json"
	"errors"
	"os"
)

// Source records where the active base YAML came from. URL and UserAgent are
// private and must never be returned to the WebUI in full.
type Source struct {
	Type      string `json:"type"` // "", "url", "file"
	URL       string `json:"url,omitempty"`
	UserAgent string `json:"user_agent,omitempty"`
	FileName  string `json:"file_name,omitempty"`
	UpdatedAt string `json:"updated_at,omitempty"`
}

type Settings struct {
	Schema           int      `json:"schema"`
	SelectedPackages []string `json:"selected_packages"`
	SelectedProxy    string   `json:"selected_proxy"`
	Source           Source   `json:"source"`
}

func defaultSettings() Settings {
	return Settings{Schema: 1, SelectedPackages: []string{}}
}

func loadSettings() (Settings, error) {
	data, err := os.ReadFile(paths.SettingsFile)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return defaultSettings(), nil
		}
		return Settings{}, err
	}
	s := defaultSettings()
	if err := json.Unmarshal(data, &s); err != nil {
		return Settings{}, cliWrap("settings_corrupt", "设置文件损坏，无法读取", err)
	}
	s.SelectedPackages = dedupeSorted(s.SelectedPackages)
	if s.SelectedPackages == nil {
		s.SelectedPackages = []string{}
	}
	if s.Schema == 0 {
		s.Schema = 1
	}
	return s, nil
}

func saveSettings(s Settings) error {
	s.Schema = 1
	s.SelectedPackages = dedupeSorted(s.SelectedPackages)
	if s.SelectedPackages == nil {
		s.SelectedPackages = []string{}
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	if err := atomicWriteFile(paths.SettingsFile, data, 0o600); err != nil {
		return cliWrap("save_failed", "保存设置失败", err)
	}
	return nil
}

func (s Settings) selectedSet() map[string]bool {
	return setFromStrings(s.SelectedPackages)
}

func (s Settings) sourceSummary(configured bool) SourceView {
	label := ""
	host := ""
	switch s.Source.Type {
	case "url":
		label = "订阅链接"
		host = safeHost(s.Source.URL)
	case "file":
		label = "本地 YAML"
	}
	return SourceView{
		Configured: configured,
		Type:       s.Source.Type,
		Label:      label,
		Host:       host,
		FileName:   s.Source.FileName,
		UpdatedAt:  s.Source.UpdatedAt,
	}
}

type SourceView struct {
	Configured bool   `json:"configured"`
	Type       string `json:"type"`
	Label      string `json:"label"`
	Host       string `json:"host"`
	FileName   string `json:"file_name"`
	UpdatedAt  string `json:"updated_at"`
}
