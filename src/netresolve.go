package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"sort"
	"strings"
	"time"
)

// Public resolvers are used only for subscription downloads. The controller is
// a GOOS=linux static binary running on Android, where the pure-Go resolver
// cannot use netd's per-network DNS configuration. The bundled Mihomo binary
// still handles all proxy/DNS traffic; this resolver exists solely to find the
// subscription host.
var defaultSubscriptionDNSServers = []string{
	"223.5.5.5:53",
	"119.29.29.29:53",
	"114.114.114.114:53",
	"1.1.1.1:53",
	"8.8.8.8:53",
}

func subscriptionDNSServers() []string {
	raw := strings.TrimSpace(os.Getenv("NETLATTICE_CLASH_DNS_SERVERS"))
	if raw == "" {
		return defaultSubscriptionDNSServers
	}
	out := make([]string, 0, 4)
	for _, item := range strings.Split(raw, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if _, _, err := net.SplitHostPort(item); err != nil {
			// Bare IP: default to port 53 (supports IPv6 literals without brackets too).
			if ip := net.ParseIP(strings.Trim(item, "[]")); ip != nil {
				item = net.JoinHostPort(ip.String(), "53")
			} else {
				continue
			}
		}
		out = append(out, item)
	}
	if len(out) == 0 {
		return defaultSubscriptionDNSServers
	}
	return out
}

func preferIPv4(ips []net.IP) []net.IP {
	sort.SliceStable(ips, func(i, j int) bool {
		return ips[i].To4() != nil && ips[j].To4() == nil
	})
	return ips
}

func lookupWithResolver(ctx context.Context, resolver *net.Resolver, host string) ([]net.IP, error) {
	ips, err := resolver.LookupIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	ips = preferIPv4(ips)
	if len(ips) == 0 {
		return nil, errors.New("no addresses")
	}
	return ips, nil
}

// lookupSubscriptionHost resolves a subscription hostname without relying on
// /etc/resolv.conf or Android netd. It tries public resolvers first and then
// falls back to the platform resolver (useful for internal/corporate DNS and
// desktop tests). It never logs the hostname or query results.
func lookupSubscriptionHost(ctx context.Context, host string) ([]net.IP, error) {
	host = strings.TrimSuffix(strings.TrimSpace(host), ".")
	if host == "" {
		return nil, errors.New("empty host")
	}
	if ip := net.ParseIP(host); ip != nil {
		return []net.IP{ip}, nil
	}
	var lastErr error
	for _, server := range subscriptionDNSServers() {
		server := server
		resolver := &net.Resolver{
			PreferGo: true,
			Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
				dialer := net.Dialer{Timeout: 3 * time.Second}
				return dialer.DialContext(ctx, "udp", server)
			},
		}
		lookupCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		ips, err := lookupWithResolver(lookupCtx, resolver, host)
		cancel()
		if err == nil {
			return ips, nil
		}
		lastErr = err
		if ctx.Err() != nil {
			break
		}
	}
	if ctx.Err() == nil {
		lookupCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		ips, err := lookupWithResolver(lookupCtx, net.DefaultResolver, host)
		cancel()
		if err == nil {
			return ips, nil
		}
		if lastErr == nil {
			lastErr = err
		}
	}
	if lastErr == nil {
		lastErr = errors.New("no DNS resolver available")
	}
	return nil, lastErr
}

// subscriptionDialContext resolves through lookupSubscriptionHost and dials the
// resulting IPs directly. TLS ServerName is still derived from the original
// URL host by net/http, so certificate validation remains correct.
func subscriptionDialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	ips, err := lookupSubscriptionHost(ctx, host)
	if err != nil {
		return nil, fmt.Errorf("无法解析订阅域名: %w", err)
	}
	var lastErr error
	for _, ip := range ips {
		if network == "tcp4" && ip.To4() == nil {
			continue
		}
		if network == "tcp6" && ip.To4() != nil {
			continue
		}
		dialer := net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
		conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	if lastErr == nil {
		lastErr = errors.New("no usable address")
	}
	return nil, lastErr
}
