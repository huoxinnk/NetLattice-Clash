package main

import "testing"

func TestParseForegroundFromActivityDump(t *testing.T) {
	cases := []struct {
		name string
		dump string
		want string
	}{
		{
			name: "android13-topResumedActivity",
			dump: "ACTIVITY MANAGER ACTIVITIES (dumpsys activity activities)\n" +
				"  ResumedActivity: ActivityRecord{aaa u0 com.android.launcher3/.Launcher t1}\n" +
				"  topResumedActivity=ActivityRecord{bbb u0 com.example.one/.MainActivity t42}\n",
			want: "com.example.one",
		},
		{
			name: "android11-mResumedActivity",
			dump: "ACTIVITY MANAGER ACTIVITIES\n" +
				"  mResumedActivity: ActivityRecord{ccc u0 com.example.two/.ui.HomeActivity t9}\n" +
				"  mFocusedApp=ActivityRecord{ddd u0 com.example.other/.Main t8}\n",
			want: "com.example.two",
		},
		{
			name: "legacy-ResumedActivity-spacing",
			dump: "  ResumedActivity: ActivityRecord{e12 u10 com.example.multi/.MainActivity t3}\n",
			want: "com.example.multi",
		},
		{
			name: "oem-no-user-token",
			dump: "  topResumedActivity=ActivityRecord{x1 com.example.oem/.MainActivity t1}\n",
			want: "com.example.oem",
		},
		{
			name: "focused-app-fallback",
			dump: "  mFocusedApp=ActivityRecord{x2 u0 com.example.focus/.MainActivity t1}\n",
			want: "com.example.focus",
		},
		{
			name: "null-top-resumed-uses-next",
			dump: "  topResumedActivity=null\n" +
				"  mResumedActivity: ActivityRecord{x3 u0 com.example.next/.MainActivity t1}\n",
			want: "com.example.next",
		},
		{
			name: "transition-no-record",
			dump: "  topResumedActivity=null\n  mFocusedApp=null\n",
			want: "",
		},
		{
			name: "screen-off-no-record",
			dump: "ACTIVITY MANAGER ACTIVITIES\n  mResumedActivity: null\n",
			want: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseForegroundFromActivityDump(tc.dump); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestParseForegroundFromWindowDump(t *testing.T) {
	cases := []struct {
		name string
		dump string
		want string
	}{
		{
			name: "current-focus",
			dump: "WINDOW MANAGER WINDOWS\n" +
				"  mCurrentFocus=Window{aaa u0 com.example.one/com.example.one.MainActivity}\n" +
				"  mFocusedApp=ActivityRecord{bbb u0 com.android.launcher3/.Launcher t1}\n",
			want: "com.example.one",
		},
		{
			name: "focused-window",
			dump: "  mFocusedWindow=Window{ccc u0 com.example.two/.Main}\n",
			want: "com.example.two",
		},
		{
			name: "focused-app-only",
			dump: "  mFocusedApp=ActivityRecord{ddd u0 com.example.three/.MainActivity t1}\n",
			want: "com.example.three",
		},
		{
			name: "null-focus",
			dump: "  mCurrentFocus=null\n  mFocusedApp=null\n",
			want: "",
		},
		{
			name: "systemui-shade",
			dump: "  mCurrentFocus=Window{e1 u0 com.android.systemui/com.android.systemui.statusbar.phone.NotificationShadeWindow}\n",
			want: "com.android.systemui",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseForegroundFromWindowDump(tc.dump); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestProcessBaseName(t *testing.T) {
	cases := []struct {
		input string
		want  string
	}{
		{"com.example.app", "com.example.app"},
		{"com.example.app:remote", "com.example.app"},
		{"com.example.app:service:worker", "com.example.app"},
		{"com.example.app --flag value", "com.example.app"},
		{"com.example.app:remote --flag", "com.example.app"},
		{"", ""},
	}
	for _, tc := range cases {
		if got := processBaseName(tc.input); got != tc.want {
			t.Errorf("processBaseName(%q)=%q, want %q", tc.input, got, tc.want)
		}
	}
}

func TestExtractForegroundPackageRejectsInvalid(t *testing.T) {
	for _, line := range []string{
		"mCurrentFocus=null",
		"ActivityRecord{abc u0 noPackageSlash}",
		"mResumedActivity: ActivityRecord{abc u0 com.foo/.Main}",
	} {
		got := extractForegroundPackage(line)
		if line == "mResumedActivity: ActivityRecord{abc u0 com.foo/.Main}" {
			if got != "com.foo" {
				t.Fatalf("valid package not extracted: %q", got)
			}
			continue
		}
		if got != "" {
			t.Fatalf("unexpected package %q from %q", got, line)
		}
	}
}
