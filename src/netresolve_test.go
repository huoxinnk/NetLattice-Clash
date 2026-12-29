package main

import (
	"context"
	"net"
	"testing"
)

func TestEmbeddedCABundle(t *testing.T) {
	if len(embeddedCACerts) < 100000 {
		t.Fatalf("embedded CA bundle looks truncated: %d bytes", len(embeddedCACerts))
	}
	pool := subscriptionCertPool()
	if pool == nil {
		t.Fatal("nil cert pool")
	}
	// Subjects is deprecated but is the simplest way for this host test to
	// confirm that the embedded public roots were actually parsed.
	if n := len(pool.Subjects()); n < 50 {
		t.Fatalf("cert pool has only %d certificates", n)
	}
}

func TestSubscriptionDNSServers(t *testing.T) {
	t.Setenv("NETLATTICE_CLASH_DNS_SERVERS", "223.5.5.5, 1.1.1.1:5353, [::1]:53, not-an-ip")
	got := subscriptionDNSServers()
	want := []string{"223.5.5.5:53", "1.1.1.1:5353", "[::1]:53"}
	if len(got) != len(want) {
		t.Fatalf("servers=%v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("servers=%v, want %v", got, want)
		}
	}
}

func TestLookupSubscriptionHostIPLiteral(t *testing.T) {
	ips, err := lookupSubscriptionHost(context.Background(), "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	if len(ips) != 1 || !ips[0].Equal(net.ParseIP("127.0.0.1")) {
		t.Fatalf("ips=%v", ips)
	}
}

func TestPreferIPv4(t *testing.T) {
	v6 := net.ParseIP("2001:db8::1")
	v4 := net.ParseIP("192.0.2.1")
	got := preferIPv4([]net.IP{v6, v4})
	if got[0].To4() == nil || got[1].To4() != nil {
		t.Fatalf("preferIPv4=%v", got)
	}
}
