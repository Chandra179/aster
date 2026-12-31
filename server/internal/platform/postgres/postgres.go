package postgres

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
	"time"
)

func Open(ctx context.Context, key string) (*pgxpool.Pool, error) {
	if os.Getenv("ASTER_DEMO") == "1" {
		if key == "DATABASE_URL" {
			return nil, nil
		}
		return nil, errors.New("demo cannot run migrations")
	}
	url := os.Getenv(key)
	if url == "" {
		return nil, errors.New(key + " required")
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("invalid database configuration")
	}
	cfg.MaxConns = 6
	cfg.MaxConnIdleTime = time.Minute
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err = db.Ping(ctx); err != nil {
		db.Close()
		return nil, errors.New("database unavailable")
	}
	return db, nil
}
