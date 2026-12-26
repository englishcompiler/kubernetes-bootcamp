// shop-edge: the only service the outside reaches. Limits each client, then passes /api/ on.
package main

import (
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"shop/internal/kit"
)

var limited = promauto.NewCounter(prometheus.CounterOpts{
	Name: "edge_rate_limited_total", Help: "Requests refused by the per-client limit."})

// limiter counts requests per client per minute, in this pod's memory. Two pods therefore
// allow twice the limit: the course asks why, and what a shared counter would cost.
type limiter struct {
	sync.Mutex
	perMinute int
	window    time.Time
	seen      map[string]int
}

func (l *limiter) allow(client string) bool {
	l.Lock()
	defer l.Unlock()
	if time.Since(l.window) > time.Minute {
		l.window, l.seen = time.Now(), map[string]int{}
	}
	l.seen[client]++
	return l.seen[client] <= l.perMinute
}

// client finds the caller's address. Every proxy in front adds one entry to the END of
// X-Forwarded-For, so with n trusted proxies the caller is the n-th entry from the end.
// Entries before it were written by the caller and prove nothing.
func client(r *http.Request, trusted int) string {
	if trusted > 0 {
		hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		if len(hops) >= trusted {
			if ip := strings.TrimSpace(hops[len(hops)-trusted]); ip != "" {
				return ip
			}
		}
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	return host
}

func main() {
	kit.Logs("shop-edge")
	ctx, cancel := kit.Stop()
	defer cancel()

	target, err := url.Parse(kit.Must("API_URL"))
	if err != nil {
		slog.Error("API_URL cannot be read", "err", err)
		os.Exit(1)
	}
	trusted := kit.EnvInt("TRUSTED_PROXIES", 0)
	lim := &limiter{perMinute: kit.EnvInt("RATE_PER_MINUTE", 60)}

	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 2 * time.Second}).DialContext,
		ResponseHeaderTimeout: 10 * time.Second,
		MaxIdleConnsPerHost:   50,
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		slog.Error("api did not answer", "path", r.URL.Path, "err", err)
		http.Error(w, "api did not answer", http.StatusBadGateway)
	}

	mux := http.NewServeMux()
	mux.Handle("GET /metrics", promhttp.Handler())
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok\n")) })
	// Shows what this pod believes about you. Useful in the source-address lab.
	mux.HandleFunc("GET /whoami", func(w http.ResponseWriter, r *http.Request) {
		me, _ := os.Hostname()
		w.Write([]byte("pod=" + me + " client=" + client(r, trusted) + " peer=" + r.RemoteAddr +
			" xff=" + strings.Join(r.Header.Values("X-Forwarded-For"), ",") + "\n"))
	})
	mux.HandleFunc("/api/", kit.Measure("/api/", func(w http.ResponseWriter, r *http.Request) {
		if !lim.allow(client(r, trusted)) {
			limited.Inc()
			w.Header().Set("Retry-After", "60")
			http.Error(w, "too many requests", http.StatusTooManyRequests)
			return
		}
		r.URL.Path = strings.TrimPrefix(r.URL.Path, "/api")
		proxy.ServeHTTP(w, r)
	}))

	if err := kit.Serve(ctx, ":"+kit.Env("PORT", "8080"), mux); err != nil {
		slog.Error("server", "err", err)
		os.Exit(1)
	}
}
