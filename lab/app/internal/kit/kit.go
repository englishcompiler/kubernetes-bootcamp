// Package kit is what every shop service shares: settings, logs, metrics, clean shutdown.
package kit

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

func Env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func EnvInt(key string, def int) int {
	n, err := strconv.Atoi(Env(key, strconv.Itoa(def)))
	if err != nil {
		slog.Error("setting is not a whole number", "key", key, "value", os.Getenv(key))
		os.Exit(1)
	}
	return n
}

// Must reads a setting that has no sensible default and names it when it is missing.
func Must(key string) string {
	v := os.Getenv(key)
	if v == "" {
		slog.Error("required setting is missing", "key", key)
		os.Exit(1)
	}
	return v
}

func Logs(service string) {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)).With("service", service))
}

var requests = promauto.NewHistogramVec(prometheus.HistogramOpts{
	Name:    "http_request_duration_seconds",
	Help:    "Time to answer a request.",
	Buckets: []float64{.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5},
}, []string{"route", "code"})

type recorder struct {
	http.ResponseWriter
	code int
}

func (r *recorder) WriteHeader(c int) { r.code = c; r.ResponseWriter.WriteHeader(c) }

// Measure records one route. The label is the route, never the raw path: raw paths would
// create one time series per order id.
func Measure(route string, h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		start := time.Now()
		rec := &recorder{w, 200}
		h(rec, req)
		requests.WithLabelValues(route, strconv.Itoa(rec.code)).Observe(time.Since(start).Seconds())
	}
}

// Stop returns a context that ends on SIGTERM (what the kubelet sends) or Ctrl-C.
func Stop() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
}

// Serve listens until ctx ends, then lets requests in progress finish.
func Serve(ctx context.Context, addr string, h http.Handler) error {
	srv := &http.Server{Addr: addr, Handler: h, ReadHeaderTimeout: 5 * time.Second}
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	slog.Info("listening", "addr", addr)
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	slog.Info("stopping: finishing requests in progress")
	grace, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err := srv.Shutdown(grace)
	slog.Info("stopped")
	return err
}
