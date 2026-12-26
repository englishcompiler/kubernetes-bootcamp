package main

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestClient(t *testing.T) {
	for _, c := range []struct {
		name, xff string
		trusted   int
		want      string
	}{
		{"no proxy trusted: header ignored", "203.0.113.5", 0, "192.0.2.1"},
		{"one proxy", "203.0.113.5", 1, "203.0.113.5"},
		{"caller lies, one proxy", "203.0.113.9, 203.0.113.5", 1, "203.0.113.5"},
		{"two proxies", "203.0.113.5, 198.51.100.7", 2, "203.0.113.5"},
		{"fewer entries than expected", "", 2, "192.0.2.1"},
	} {
		r := httptest.NewRequest("GET", "/", nil) // comes from 192.0.2.1
		if c.xff != "" {
			r.Header.Set("X-Forwarded-For", c.xff)
		}
		if got := client(r, c.trusted); got != c.want {
			t.Errorf("%s: got %s, want %s", c.name, got, c.want)
		}
	}
}

func TestLimiter(t *testing.T) {
	l := &limiter{perMinute: 2}
	if !l.allow("a") || !l.allow("a") || l.allow("a") {
		t.Error("the third request in a minute must be refused")
	}
	if !l.allow("b") {
		t.Error("another client has its own count")
	}
	l.window = time.Now().Add(-2 * time.Minute)
	if !l.allow("a") {
		t.Error("a new minute starts a new count")
	}
}
