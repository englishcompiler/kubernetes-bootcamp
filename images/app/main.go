// The bootcamp's demo application: one small program that can be made to
// behave well or badly, so every lesson has something real to deploy.
//
// It uses only Go's standard library. Everything is set with environment
// variables, the way a container is configured in Kubernetes:
//
//	PORT              port to listen on (8080)
//	VERSION, COLOR    shown in every answer, to tell two versions apart
//	MESSAGE           a text shown in the answer (set it from a ConfigMap)
//	MESSAGE_FILE      a file whose content is shown (mount a ConfigMap or Secret)
//	STARTUP_DELAY     wait this long before listening, e.g. 10s (startup probes)
//	READY_AFTER       /readyz fails for this long after start (readiness probes)
//	CRASH_ON_START    "true": exit with code 1 at once (CrashLoopBackOff)
//	CRASH_AFTER       exit with code 1 after this long, e.g. 20s
//	REQUIRE_ENV       name of a variable that must be set, or the program exits
//	IGNORE_SIGTERM    "true": do not stop on SIGTERM (ends with SIGKILL, code 137)
//	DRAIN             on SIGTERM, keep serving this long before exit (5s)
//	REDIS_ADDR        host:port of a Redis server for /visits
//	BACKEND_URL       a URL that /call fetches (calls between Services)
//
// Sub-commands: "app job" runs a short task and ends, for Jobs and CronJobs.
package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"log"
	"math/rand"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var (
	started  = time.Now()
	requests atomic.Int64
	errors5  atomic.Int64
	ready    atomic.Bool
	alive    atomic.Bool
	hog      [][]byte
	hogMu    sync.Mutex
)

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

func duration(name string, fallback time.Duration) time.Duration {
	v := os.Getenv(name)
	if v == "" {
		return fallback
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		log.Fatalf("%s=%q is not a duration such as 10s: %v", name, v, err)
	}
	return d
}

func main() {
	log.SetFlags(log.Ltime)
	if len(os.Args) > 1 && os.Args[1] == "job" {
		job()
		return
	}
	host, _ := os.Hostname()
	version, color := env("VERSION", "v1"), env("COLOR", "blue")
	log.Printf("starting app %s (%s) on %s, pid %d, uid %d", version, color, host, os.Getpid(), os.Getuid())

	if name := os.Getenv("REQUIRE_ENV"); name != "" && os.Getenv(name) == "" {
		log.Fatalf("FATAL: the required variable %s is not set", name)
	}
	if os.Getenv("CRASH_ON_START") == "true" {
		log.Fatal("FATAL: cannot start: CRASH_ON_START is true (this version is broken on purpose)")
	}
	if d := duration("CRASH_AFTER", 0); d > 0 {
		time.AfterFunc(d, func() { log.Fatalf("FATAL: crashing after %s, as CRASH_AFTER says", d) })
	}
	if d := duration("STARTUP_DELAY", 0); d > 0 {
		log.Printf("warming up for %s before listening (STARTUP_DELAY)", d)
		time.Sleep(d)
	}
	alive.Store(true)
	if d := duration("READY_AFTER", 0); d > 0 {
		log.Printf("not ready for %s (READY_AFTER)", d)
		time.AfterFunc(d, func() { ready.Store(true); log.Print("ready now") })
	} else {
		ready.Store(true)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintf(w, "Hello from %s | version %s | color %s\n", host, version, color)
		if m := os.Getenv("MESSAGE"); m != "" {
			fmt.Fprintf(w, "message: %s\n", m)
		}
		if f := os.Getenv("MESSAGE_FILE"); f != "" {
			b, err := os.ReadFile(f)
			if err != nil {
				fmt.Fprintf(w, "file %s: %v\n", f, err)
			} else {
				fmt.Fprintf(w, "file %s: %s\n", f, strings.TrimSpace(string(b)))
			}
		}
	})
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if !alive.Load() {
			http.Error(w, "stuck", http.StatusInternalServerError)
			return
		}
		fmt.Fprintln(w, "ok")
	})
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if !ready.Load() {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		fmt.Fprintln(w, "ready")
	})
	mux.HandleFunc("/env", func(w http.ResponseWriter, r *http.Request) {
		vars := os.Environ()
		sort.Strings(vars)
		for _, v := range vars {
			name, _, _ := strings.Cut(v, "=")
			if strings.Contains(strings.ToLower(name), "password") || strings.Contains(strings.ToLower(name), "secret") || strings.Contains(strings.ToLower(name), "token") {
				fmt.Fprintf(w, "%s=(hidden, %d characters)\n", name, len(v)-len(name)-1)
			} else {
				fmt.Fprintln(w, v)
			}
		}
	})
	mux.HandleFunc("/headers", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "%s %s from %s\nHost: %s\n", r.Method, r.URL.Path, r.RemoteAddr, r.Host)
		names := make([]string, 0, len(r.Header))
		for n := range r.Header {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			fmt.Fprintf(w, "%s: %s\n", n, strings.Join(r.Header[n], ", "))
		}
	})
	mux.HandleFunc("/work", func(w http.ResponseWriter, r *http.Request) {
		ms, _ := strconv.Atoi(r.URL.Query().Get("ms"))
		if ms <= 0 {
			ms = 100
		}
		end := time.Now().Add(time.Duration(ms) * time.Millisecond)
		n := 0
		for time.Now().Before(end) {
			n++
		}
		fmt.Fprintf(w, "burned CPU for %d ms on %s\n", ms, host)
	})
	mux.HandleFunc("/slow", func(w http.ResponseWriter, r *http.Request) {
		ms, _ := strconv.Atoi(r.URL.Query().Get("ms"))
		time.Sleep(time.Duration(ms) * time.Millisecond)
		fmt.Fprintf(w, "answered after %d ms\n", ms)
	})
	mux.HandleFunc("/call", func(w http.ResponseWriter, r *http.Request) {
		target := r.URL.Query().Get("url")
		if target == "" {
			target = os.Getenv("BACKEND_URL")
		}
		if target == "" {
			http.Error(w, "give ?url=http://service/ or set BACKEND_URL", http.StatusBadRequest)
			return
		}
		client := http.Client{Timeout: 3 * time.Second}
		resp, err := client.Get(target)
		if err != nil {
			errors5.Add(1)
			http.Error(w, fmt.Sprintf("%s could not reach %s: %v", host, target, err), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		fmt.Fprintf(w, "%s called %s and got %s:\n%s", host, target, resp.Status, body)
	})
	mux.HandleFunc("/visits", func(w http.ResponseWriter, r *http.Request) {
		addr := os.Getenv("REDIS_ADDR")
		if addr == "" {
			http.Error(w, "REDIS_ADDR is not set", http.StatusServiceUnavailable)
			return
		}
		n, err := redisIncr(addr, "visits")
		if err != nil {
			errors5.Add(1)
			http.Error(w, fmt.Sprintf("redis at %s: %v", addr, err), http.StatusBadGateway)
			return
		}
		fmt.Fprintf(w, "visit number %d (counted in Redis at %s, answered by %s)\n", n, addr, host)
	})
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "# HELP app_requests_total Requests answered.\n# TYPE app_requests_total counter\napp_requests_total{version=%q} %d\n", version, requests.Load())
		fmt.Fprintf(w, "# HELP app_errors_total Requests that failed.\n# TYPE app_errors_total counter\napp_errors_total{version=%q} %d\n", version, errors5.Load())
		fmt.Fprintf(w, "# HELP app_uptime_seconds Seconds since start.\n# TYPE app_uptime_seconds gauge\napp_uptime_seconds %.0f\n", time.Since(started).Seconds())
	})
	// The switches a lesson flips to break the program on purpose.
	mux.HandleFunc("/admin/crash", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, "crashing now")
		go func() { time.Sleep(100 * time.Millisecond); log.Fatal("FATAL: /admin/crash was called") }()
	})
	mux.HandleFunc("/admin/hang", func(w http.ResponseWriter, r *http.Request) {
		alive.Store(false)
		log.Print("/admin/hang: /healthz fails from now on")
		fmt.Fprintln(w, "healthz fails from now on")
	})
	mux.HandleFunc("/admin/ready", func(w http.ResponseWriter, r *http.Request) {
		on := r.URL.Query().Get("on") != "false"
		ready.Store(on)
		log.Printf("/admin/ready: ready=%v", on)
		fmt.Fprintf(w, "ready=%v\n", on)
	})
	mux.HandleFunc("/admin/hog", func(w http.ResponseWriter, r *http.Request) {
		mb, _ := strconv.Atoi(r.URL.Query().Get("mb"))
		if mb <= 0 {
			mb = 50
		}
		hogMu.Lock()
		defer hogMu.Unlock()
		for i := 0; i < mb; i++ {
			block := make([]byte, 1<<20)
			for j := range block {
				block[j] = byte(j) // touch every page, or the kernel hands out nothing
			}
			hog = append(hog, block)
		}
		log.Printf("/admin/hog: holding %d MiB now", len(hog))
		fmt.Fprintf(w, "holding %d MiB now\n", len(hog))
	})

	counted := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if !strings.HasSuffix(r.URL.Path, "z") && r.URL.Path != "/metrics" {
			log.Printf("%s %s from %s", r.Method, r.URL.RequestURI(), r.RemoteAddr)
		}
		mux.ServeHTTP(w, r)
	})
	server := &http.Server{Addr: ":" + env("PORT", "8080"), Handler: counted}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		for sig := range stop {
			if os.Getenv("IGNORE_SIGTERM") == "true" {
				log.Printf("got %s and ignoring it (IGNORE_SIGTERM): only SIGKILL will stop me", sig)
				continue
			}
			drain := duration("DRAIN", 5*time.Second)
			log.Printf("got %s: not ready any more, finishing open requests for up to %s", sig, drain)
			ready.Store(false)
			ctx, cancel := context.WithTimeout(context.Background(), drain)
			server.Shutdown(ctx)
			cancel()
			log.Print("stopped cleanly, exit code 0")
			os.Exit(0)
		}
	}()

	log.Printf("listening on %s", server.Addr)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("FATAL: %v", err)
	}
	select {}
}

// job is a task that ends: SECONDS of work, then exit code 0, or 1 if FAIL is
// "true" or with the chance FAIL_RATE (0 to 1).
func job() {
	seconds, _ := strconv.Atoi(env("SECONDS", "5"))
	host, _ := os.Hostname()
	log.Printf("job on %s: %d steps of one second", host, seconds)
	for i := 1; i <= seconds; i++ {
		time.Sleep(time.Second)
		log.Printf("step %d of %d done", i, seconds)
	}
	rate, _ := strconv.ParseFloat(env("FAIL_RATE", "0"), 64)
	if os.Getenv("FAIL") == "true" || rand.Float64() < rate {
		log.Fatal("job failed, exit code 1")
	}
	log.Print("job finished, exit code 0")
}

// redisIncr speaks just enough of the Redis protocol to increment a counter.
func redisIncr(addr, key string) (int64, error) {
	conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		return 0, err
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(2 * time.Second))
	if pw := os.Getenv("REDIS_PASSWORD"); pw != "" {
		fmt.Fprintf(conn, "*2\r\n$4\r\nAUTH\r\n$%d\r\n%s\r\n", len(pw), pw)
		if line, err := bufio.NewReader(conn).ReadString('\n'); err != nil || !strings.HasPrefix(line, "+") {
			return 0, fmt.Errorf("AUTH failed: %s %v", strings.TrimSpace(line), err)
		}
	}
	fmt.Fprintf(conn, "*2\r\n$4\r\nINCR\r\n$%d\r\n%s\r\n", len(key), key)
	line, err := bufio.NewReader(conn).ReadString('\n')
	if err != nil {
		return 0, err
	}
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, ":") {
		return 0, fmt.Errorf("unexpected answer %q", line)
	}
	return strconv.ParseInt(line[1:], 10, 64)
}
