package main

import (
	"context"
	"github.com/Chandra179/aster/server/internal/app"
	"github.com/Chandra179/aster/server/internal/platform/postgres"
	"log"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := postgres.Open(ctx, "DATABASE_URL")
	if err != nil {
		log.Fatal(err)
	}
	if db == nil {
		log.Print("No collection in demo mode")
		return
	}
	defer db.Close()
	var wg sync.WaitGroup
	for _, p := range app.Providers(db) {
		wg.Go(func() {
			interval := map[string]time.Duration{"jobs": time.Hour, "news": 15 * time.Minute, "social": 15 * time.Minute, "books": 24 * time.Hour}[p.Kind()]
			for ctx.Err() == nil {
				run, cancel := context.WithTimeout(ctx, 12*time.Minute)
				err := p.Refresh(run)
				cancel()
				if err != nil {
					log.Printf("%s refresh incomplete (%T)", p.Kind(), err)
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(interval):
				}
			}
		})
	}
	wg.Go(func() {
		for ctx.Err() == nil {
			if _, err := db.Exec(ctx, "DELETE FROM identity.sessions WHERE expires_at<=now()"); err != nil {
				log.Print("session cleanup failed")
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(24 * time.Hour):
			}
		}
	})
	wg.Wait()
}
