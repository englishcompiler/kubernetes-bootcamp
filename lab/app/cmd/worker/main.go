// shop-worker: no port, no Service. It takes orders from a Redis stream and marks them done.
package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"shop/internal/kit"
)

const stream, group = "orders", "workers"

func main() {
	kit.Logs("shop-worker")
	ctx, cancel := kit.Stop()
	defer cancel()

	cfg, err := pgxpool.ParseConfig(kit.Must("DATABASE_URL"))
	if err != nil {
		slog.Error("DATABASE_URL cannot be read")
		os.Exit(1)
	}
	cfg.MaxConns = int32(kit.EnvInt("DB_MAX_CONNS", 2))
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		slog.Error("database pool", "err", err)
		os.Exit(1)
	}
	defer db.Close()
	queue := redis.NewClient(&redis.Options{Addr: kit.Must("REDIS_ADDR")})
	defer queue.Close()

	me, _ := os.Hostname()
	work := time.Duration(kit.EnvInt("WORK_MS", 200)) * time.Millisecond
	slog.Info("waiting for orders", "consumer", me)

	for ctx.Err() == nil {
		// Create the group every time round: it is a no-op when it exists, and it heals the
		// worker after Redis lost its data.
		err := queue.XGroupCreateMkStream(ctx, stream, group, "0").Err()
		if err != nil && !strings.HasPrefix(err.Error(), "BUSYGROUP") {
			pause(ctx, "queue not reachable", err)
			continue
		}
		// First, work another worker took and never finished (it crashed or was killed).
		left, _, err := queue.XAutoClaim(ctx, &redis.XAutoClaimArgs{Stream: stream, Group: group,
			Consumer: me, MinIdle: 30 * time.Second, Start: "0", Count: 10}).Result()
		if err != nil {
			pause(ctx, "could not look for unfinished orders", err)
			continue
		}
		handle(db, queue, left, work, true)

		res, err := queue.XReadGroup(ctx, &redis.XReadGroupArgs{Group: group, Consumer: me,
			Streams: []string{stream, ">"}, Count: 1, Block: 5 * time.Second}).Result()
		if errors.Is(err, redis.Nil) {
			continue // nothing new in five seconds
		}
		if err != nil {
			pause(ctx, "could not read the queue", err)
			continue
		}
		handle(db, queue, res[0].Messages, work, false)
	}
	slog.Info("stopped")
}

// handle does not use the shutdown context: an order that was started is finished.
func handle(db *pgxpool.Pool, queue *redis.Client, msgs []redis.XMessage, work time.Duration, again bool) {
	for _, m := range msgs {
		c, stop := context.WithTimeout(context.Background(), 10*time.Second)
		time.Sleep(work)
		// Safe to run twice for the same order: the second time changes nothing.
		_, err := db.Exec(c, `UPDATE orders SET status = 'done' WHERE id = $1::bigint AND status <> 'done'`, m.Values["id"])
		if err != nil {
			slog.Error("order not processed, will be retried", "id", m.Values["id"], "err", err)
		} else if err = queue.XAck(c, stream, group, m.ID).Err(); err != nil {
			slog.Error("order done but not acknowledged, will be seen again", "id", m.Values["id"], "err", err)
		} else {
			slog.Info("order done", "id", m.Values["id"], "retried", again)
		}
		stop()
	}
}

func pause(ctx context.Context, msg string, err error) {
	if ctx.Err() != nil {
		return
	}
	slog.Error(msg, "err", err)
	select {
	case <-ctx.Done():
	case <-time.After(2 * time.Second):
	}
}
