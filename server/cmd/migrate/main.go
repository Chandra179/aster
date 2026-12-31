package main

import (
	"context"
	"github.com/Chandra179/aster/server/internal/platform/postgres"
	"log"
	"os"
	"path/filepath"
	"time"
)

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	db, err := postgres.Open(ctx, "DATABASE_DIRECT_URL")
	check(err)
	defer db.Close()
	files, err := filepath.Glob("migrations/*.sql")
	check(err)
	if len(files) == 0 {
		log.Fatal("run from repository root")
	}
	tx, err := db.Begin(ctx)
	check(err)
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(17539584); CREATE TABLE IF NOT EXISTS public.aster_migrations(name text PRIMARY KEY)")
	check(err)
	for _, file := range files {
		var done bool
		check(tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM public.aster_migrations WHERE name=$1)", file).Scan(&done))
		if done {
			continue
		}
		sql, err := os.ReadFile(file)
		check(err)
		log.Print(file)
		_, err = tx.Exec(ctx, string(sql))
		check(err)
		_, err = tx.Exec(ctx, "INSERT INTO public.aster_migrations(name) VALUES($1)", file)
		check(err)
	}
	check(tx.Commit(ctx))
}
func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
