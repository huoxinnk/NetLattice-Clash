package main

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
)

const deviceTimeZoneProperty = "persist.sys.timezone"

// applyDeviceTimeZone aligns time.Now()/log timestamps with Android's current
// timezone. The static GOOS=linux binary does not reliably see the device's
// zoneinfo paths and otherwise logs in UTC. time/tzdata is embedded above so
// IANA names from persist.sys.timezone resolve without system tzdata.
func applyDeviceTimeZone() {
	if loc := deviceTimeZone(); loc != nil {
		time.Local = loc
	}
}

func deviceTimeZone() *time.Location {
	candidates := []string{deviceTimeZoneName()}
	if tz := strings.TrimSpace(os.Getenv("TZ")); tz != "" {
		candidates = append(candidates, tz)
	}
	for _, name := range candidates {
		if name == "" {
			continue
		}
		if loc, err := time.LoadLocation(name); err == nil {
			return loc
		}
	}
	if offset, ok := deviceUTCOffset(); ok {
		return time.FixedZone("device", offset)
	}
	return nil
}

func deviceTimeZoneName() string {
	for _, binary := range []string{"/system/bin/getprop", "getprop"} {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		out, err := exec.CommandContext(ctx, binary, deviceTimeZoneProperty).Output()
		cancel()
		if err != nil {
			continue
		}
		if name := strings.TrimSpace(string(out)); name != "" {
			return name
		}
	}
	return ""
}

func deviceUTCOffset() (int, bool) {
	for _, binary := range []string{"/system/bin/date", "date"} {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		out, err := exec.CommandContext(ctx, binary, "+%z").Output()
		cancel()
		if err != nil {
			continue
		}
		if offset, ok := parseUTCOffset(strings.TrimSpace(string(out))); ok {
			return offset, true
		}
	}
	return 0, false
}

func parseUTCOffset(value string) (int, bool) {
	if len(value) != 5 || (value[0] != '+' && value[0] != '-') {
		return 0, false
	}
	hours, errHours := strconv.Atoi(value[1:3])
	minutes, errMinutes := strconv.Atoi(value[3:5])
	if errHours != nil || errMinutes != nil || hours > 23 || minutes > 59 {
		return 0, false
	}
	offset := hours*3600 + minutes*60
	if value[0] == '-' {
		offset = -offset
	}
	return offset, true
}
