// shop-api: owns the database schema, stores orders, puts work on the queue.
//
//	api           serve HTTP
//	api migrate   create or update the schema, then exit
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/redis/go-redis/v9"

	"shop/internal/kit"
)

const schema = `
CREATE TABLE IF NOT EXISTS orders (
  id         bigserial PRIMARY KEY,
  item       text        NOT NULL,
  qty        int         NOT NULL CHECK (qty > 0),
  status     text        NOT NULL DEFAULT 'new',
  created_at timestamptz NOT NULL DEFAULT now()
);`

type order struct {
	ID        int64     `json:"id"`
	Item      string    `json:"item"`
	Qty       int       `json:"qty"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"created_at"`
}

func reply(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, msg string, err error) {
	slog.Error(msg, "err", err)
	reply(w, code, map[string]string{"error": msg})
}

func main() {
	kit.Logs("shop-api")
	ctx, cancel := kit.Stop()
	defer cancel()

	cfg, err := pgxpool.ParseConfig(kit.Must("DATABASE_URL"))
	if err != nil {
		slog.Error("DATABASE_URL cannot be read") // never print the value: it holds the password
		os.Exit(1)
	}
	cfg.MaxConns = int32(kit.EnvInt("DB_MAX_CONNS", 5))
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		slog.Error("database pool", "err", err)
		os.Exit(1)
	}
	defer db.Close()

	if len(os.Args) > 1 && os.Args[1] == "migrate" {
		c, stop := context.WithTimeout(ctx, 30*time.Second)
		defer stop()
		if _, err := db.Exec(c, schema); err != nil {
			slog.Error("migrate failed", "err", err)
			os.Exit(1)
		}
		slog.Info("migrate done")
		return
	}

	queue := redis.NewClient(&redis.Options{Addr: kit.Must("REDIS_ADDR")})
	defer queue.Close()

	mux := http.NewServeMux()
	mux.Handle("GET /metrics", promhttp.Handler())
	// Alive: the process answers. It must not depend on anything else.
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok\n")) })
	// Ready: this pod can do its job, which needs the database.
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		c, stop := context.WithTimeout(r.Context(), time.Second)
		defer stop()
		if err := db.Ping(c); err != nil {
			fail(w, http.StatusServiceUnavailable, "database not reachable", err)
			return
		}
		w.Write([]byte("ready\n"))
	})

	mux.HandleFunc("POST /orders", kit.Measure("POST /orders", func(w http.ResponseWriter, r *http.Request) {
		var o order
		if err := json.NewDecoder(r.Body).Decode(&o); err != nil || o.Item == "" || o.Qty < 1 {
			reply(w, http.StatusBadRequest, map[string]string{"error": "need item and qty > 0"})
			return
		}
		err := db.QueryRow(r.Context(),
			`INSERT INTO orders (item, qty) VALUES ($1, $2) RETURNING id, status, created_at`, o.Item, o.Qty).
			Scan(&o.ID, &o.Status, &o.CreatedAt)
		if err != nil {
			fail(w, http.StatusInternalServerError, "could not store the order", err)
			return
		}
		// A known weakness, kept on purpose: if this fails, the order exists but nobody will
		// process it. The course asks you to find it and to name the cure (an outbox table).
		if err := queue.XAdd(r.Context(), &redis.XAddArgs{Stream: "orders", MaxLen: 10000, Approx: true,
			Values: map[string]any{"id": o.ID}}).Err(); err != nil {
			slog.Error("order stored but not queued", "id", o.ID, "err", err)
		}
		reply(w, http.StatusCreated, o)
	}))

	mux.HandleFunc("GET /orders/{id}", kit.Measure("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil {
			reply(w, http.StatusBadRequest, map[string]string{"error": "id must be a number"})
			return
		}
		var o order
		err = db.QueryRow(r.Context(), `SELECT id, item, qty, status, created_at FROM orders WHERE id = $1`, id).
			Scan(&o.ID, &o.Item, &o.Qty, &o.Status, &o.CreatedAt)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			reply(w, http.StatusNotFound, map[string]string{"error": "no such order"})
		case err != nil:
			fail(w, http.StatusInternalServerError, "could not read the order", err)
		default:
			reply(w, http.StatusOK, o)
		}
	}))

	// For the load and performance labs only.
	if kit.Env("DEBUG_ENDPOINTS", "false") == "true" {
		ms := func(r *http.Request) time.Duration {
			n, _ := strconv.Atoi(r.URL.Query().Get("ms"))
			return time.Duration(min(max(n, 0), 5000)) * time.Millisecond
		}
		// Uses CPU: shows throttling and makes the autoscaler react.
		mux.HandleFunc("GET /debug/burn", kit.Measure("GET /debug/burn", func(w http.ResponseWriter, r *http.Request) {
			for end := time.Now().Add(ms(r)); time.Now().Before(end); {
			}
			w.Write([]byte("burned\n"))
		}))
		// Holds a database connection without using CPU: shows pool exhaustion.
		mux.HandleFunc("GET /debug/hold", kit.Measure("GET /debug/hold", func(w http.ResponseWriter, r *http.Request) {
			if _, err := db.Exec(r.Context(), `SELECT pg_sleep($1)`, ms(r).Seconds()); err != nil {
				fail(w, http.StatusInternalServerError, "hold failed", err)
				return
			}
			w.Write([]byte("held\n"))
		}))
	}

	if err := kit.Serve(ctx, ":"+kit.Env("PORT", "8080"), mux); err != nil {
		slog.Error("server", "err", err)
		os.Exit(1)
	}
}
