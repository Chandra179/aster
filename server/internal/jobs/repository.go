package jobs

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"sync"
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/client"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type dependencies struct {
	db         *pgxpool.Pool
	aggregator *aggregator.Collector
	configErr  error
	mu         sync.Mutex
	cache      aggregator.Snapshot
	version    map[string]time.Time
	cacheUntil time.Time
	growth     map[string]trend
}

func (d *dependencies) Refresh(ctx context.Context) error {
	if d.db == nil {
		return nil
	}
	if d.configErr != nil {
		return d.configErr
	}
	errs := make([]error, len(d.aggregator.Feeds))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	for i, feed := range d.aggregator.Feeds {
		wg.Go(func() {
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				errs[i] = ctx.Err()
				return
			}
			if err := d.refresh(ctx, feed); err != nil {
				errs[i] = fmt.Errorf("%s: %w", feed.Source.ID, err)
			}
		})
	}
	wg.Wait()
	return errors.Join(d.rollup(ctx), errors.Join(errs...))
}

func (d *dependencies) refresh(ctx context.Context, feed *aggregator.Feed) error {
	source, board := feed.Source.ID, feed.Board
	hours := 1
	switch source {
	case "remotive":
		hours = 6
	case "jsearch":
		hours = 12
	}
	// Reserve before fetching so concurrent ticks and restarts respect API quotas.
	result, err := d.db.Exec(ctx, `INSERT INTO jobs.feeds(source,board,next_attempt)
 VALUES ($1,$2,now()+make_interval(hours=>$3))
 ON CONFLICT (source,board) DO UPDATE SET next_attempt=excluded.next_attempt
 WHERE jobs.feeds.next_attempt<=now()`, source, board, hours)
	if err != nil || result.RowsAffected() == 0 {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	listings, err := d.aggregator.FetchJobs(ctx, feed)
	if err != nil {
		log.Printf("job source %q failed (%T)", source, err)
		var re *client.ResponseError
		retry := time.Now()
		if errors.As(err, &re) && re.RetryAt.After(retry) {
			retry = re.RetryAt
		}
		record, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer stop()
		_, storeErr := d.db.Exec(record, `UPDATE jobs.feeds SET failed=true,next_attempt=greatest(next_attempt,$3) WHERE source=$1 AND board=$2`, source, board, retry)
		return errors.Join(err, storeErr)
	}
	seen := map[string]bool{}
	docs := []aggregator.Job{}
	for _, j := range listings {
		if !seen[j.ID] && (j.ExpiresAt == nil || j.ExpiresAt.After(time.Now())) {
			seen[j.ID] = true
			docs = append(docs, j)
		}
	}
	return pgx.BeginFunc(ctx, d.db, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `WITH incoming AS (
 SELECT doc->>'id' id,doc FROM jsonb_array_elements($3::jsonb) AS v(doc)
 ), upserted AS (
 INSERT INTO jobs.listings(id,source,board,published,expires,document)
 SELECT id,$1,$2,(doc->>'published_at')::timestamptz,(doc->>'expires_at')::timestamptz,doc FROM incoming WHERE true
 ON CONFLICT (id) DO UPDATE SET published=excluded.published,expires=excluded.expires,document=excluded.document,active=true,changed=now()
 WHERE NOT jobs.listings.active OR jobs.listings.document<>excluded.document
 )
 UPDATE jobs.listings SET active=false,changed=now() WHERE source=$1 AND board=$2 AND active AND NOT EXISTS (SELECT FROM incoming WHERE incoming.id=jobs.listings.id)`, source, board, docs)
		if err != nil {
			return err
		}
		if err := updateEvidence(ctx, tx, docs); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE jobs.feeds SET refreshed=now(),failed=false WHERE source=$1 AND board=$2`, source, board)
		return err
	})
}

func (d *dependencies) load(ctx context.Context) (aggregator.Snapshot, error) {
	if d.configErr != nil {
		return aggregator.Snapshot{}, d.configErr
	}
	if d.db == nil {
		return demo(), nil
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if time.Now().Before(d.cacheUntil) {
		return d.cache, nil
	}
	var snap aggregator.Snapshot
	statuses, err := d.db.Query(ctx, `SELECT source,board,CASE WHEN refreshed IS NULL OR refreshed<now()-interval '24 hours' THEN 'unavailable' WHEN failed THEN 'stale' ELSE 'ready' END FROM jobs.feeds ORDER BY source,board`)
	if err != nil {
		return snap, err
	}
	snap.Sources, err = pgx.CollectRows(statuses, pgx.RowToStructByPos[aggregator.SourceStatus])
	if err != nil {
		return snap, err
	}
	// Refresh the lightweight manifest first. Unchanged descriptions stay
	// resident rather than crossing the Neon connection on every cache miss.
	rows, err := d.db.Query(ctx, `SELECT l.id,l.changed FROM jobs.listings l JOIN jobs.feeds f USING(source,board)
 WHERE active AND (expires IS NULL OR expires>now()) AND refreshed>=now()-interval '24 hours'`)
	if err != nil {
		return snap, err
	}
	type entry struct {
		ID      string
		Changed time.Time
	}
	manifest, err := pgx.CollectRows(rows, pgx.RowToStructByPos[entry])
	if err != nil {
		return snap, err
	}
	versions := make(map[string]time.Time, len(manifest))
	var missing []string
	for _, row := range manifest {
		versions[row.ID] = row.Changed
		if !row.Changed.Equal(d.version[row.ID]) {
			missing = append(missing, row.ID)
		}
	}
	for _, job := range d.cache.Jobs {
		if current, ok := versions[job.ID]; ok && current.Equal(d.version[job.ID]) {
			snap.Jobs = append(snap.Jobs, job)
		}
	}
	if len(missing) > 0 {
		rows, err = d.db.Query(ctx, "SELECT document FROM jobs.listings WHERE active AND id=ANY($1::text[])", missing)
		if err != nil {
			return snap, err
		}
		fetched, err := pgx.CollectRows(rows, pgx.RowTo[aggregator.Job])
		if err != nil {
			return snap, err
		}
		snap.Jobs = append(snap.Jobs, fetched...)
	}
	today := time.Now().UTC().Truncate(24 * time.Hour)
	daily, _ := d.daily(ctx, "all", today.AddDate(0, 0, -14), today.AddDate(0, 0, -1))
	d.growth = trends(daily)
	d.cache = snap
	d.version = versions
	d.cacheUntil = time.Now().Add(15 * time.Minute)
	return snap, err
}

func (d *dependencies) collect(ctx context.Context, sources ...string) (aggregator.Snapshot, error) {
	snap, err := d.load(ctx)
	if err == nil && len(sources) == 0 && allUnavailable(snap.Sources) {
		return snap, aggregator.ErrFeedsUnavailable
	}
	if err != nil || len(sources) == 0 {
		return snap, err
	}
	var subset aggregator.Snapshot
	for _, s := range sources {
		if !slices.ContainsFunc(snap.Sources, func(r aggregator.SourceStatus) bool { return r.Source == s }) {
			return subset, aggregator.ErrSourceNotEnabled
		}
	}
	for _, s := range snap.Sources {
		if slices.Contains(sources, s.Source) {
			subset.Sources = append(subset.Sources, s)
		}
	}
	for _, j := range snap.Jobs {
		if slices.Contains(sources, j.Source) {
			subset.Jobs = append(subset.Jobs, j)
		}
	}
	if allUnavailable(subset.Sources) {
		return subset, aggregator.ErrFeedsUnavailable
	}
	return subset, nil
}

func allUnavailable(sources []aggregator.SourceStatus) bool {
	return len(sources) > 0 && !slices.ContainsFunc(sources, func(s aggregator.SourceStatus) bool { return s.Status != "unavailable" })
}
