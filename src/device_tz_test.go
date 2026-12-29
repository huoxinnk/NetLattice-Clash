package main

import (
	"testing"
	"time"
)

func TestParseUTCOffset(t *testing.T) {
	cases := []struct {
		input string
		want  int
		ok    bool
	}{
		{"+0800", 8 * 3600, true},
		{"-0530", -(5*3600 + 30*60), true},
		{"+0000", 0, true},
		{"+2400", 0, false},
		{"+0860", 0, false},
		{"0800", 0, false},
		{"+08", 0, false},
		{"", 0, false},
	}
	for _, tc := range cases {
		got, ok := parseUTCOffset(tc.input)
		if ok != tc.ok || got != tc.want {
			t.Fatalf("parseUTCOffset(%q)=%d,%v want %d,%v", tc.input, got, ok, tc.want, tc.ok)
		}
	}
}

func TestEmbeddedTimeZoneData(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("embedded tzdata cannot load Asia/Shanghai: %v", err)
	}
	_, offset := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).In(loc).Zone()
	if offset != 8*3600 {
		t.Fatalf("Asia/Shanghai offset=%d, want %d", offset, 8*3600)
	}
}
