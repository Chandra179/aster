package jobs

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/processor"
	"github.com/jackc/pgx/v5"
)

// Rebuild recent UTC buckets only when the feed changed. Deactivated jobs
// still count toward historical hiring activity, even after leaving search.
func (d *dependencies) rollup(ctx context.Context) error {
	today := time.Now().UTC().Truncate(24 * time.Hour)
	rows, err := d.db.Query(ctx, `WITH buckets AS (
 SELECT (published AT TIME ZONE 'UTC')::date AS day, count(*) AS n, max(changed) AS latest
 FROM jobs.listings WHERE published >= $1 AND published < $2 GROUP BY 1
 )
 SELECT b.day,b.n,b.latest FROM buckets b LEFT JOIN jobs.daily_insights d USING(day)
 WHERE d.row_count IS DISTINCT FROM b.n OR d.newest_change IS DISTINCT FROM b.latest
 ORDER BY b.day DESC`, today.AddDate(0, 0, -29), today.AddDate(0, 0, 1))
	if err != nil {
		return err
	}
	type bucket struct {
		Day    time.Time
		N      int64
		Latest time.Time
	}
	changed, err := pgx.CollectRows(rows, pgx.RowToStructByPos[bucket])
	if err != nil {
		return err
	}
	for _, b := range changed {
		rows, err := d.db.Query(ctx, "SELECT document FROM jobs.listings WHERE published >= $1 AND published < $2 ORDER BY id", b.Day, b.Day.AddDate(0, 0, 1))
		if err != nil {
			return err
		}
		listings, err := pgx.CollectRows(rows, pgx.RowToAddrOf[aggregator.Job])
		if err != nil {
			return err
		}
		var reports [2]json.RawMessage
		for i, key := range []string{processor.AllJobs, processor.SoftwareEngineer} {
			summaries, err := processor.Summarize(listings, key, false)
			if err != nil {
				return err
			}
			if len(summaries) > 0 {
				reports[i] = summaries[0].Payload
			}
		}
		if reports[0] == nil {
			continue
		}
		_, err = d.db.Exec(ctx, `INSERT INTO jobs.daily_insights(day,all_jobs,software,row_count,newest_change)
 VALUES ($1,$2,$3,$4,$5) ON CONFLICT(day) DO UPDATE SET
 all_jobs=excluded.all_jobs,software=excluded.software,row_count=excluded.row_count,newest_change=excluded.newest_change`, b.Day, reports[0], reports[1], b.N, b.Latest)
		if err != nil {
			return err
		}
	}
	_, err = d.db.Exec(ctx, `DELETE FROM jobs.daily_insights d WHERE day >= $1
 AND NOT EXISTS (SELECT FROM jobs.listings l WHERE l.published >= (d.day::timestamp AT TIME ZONE 'UTC')
 AND l.published < ((d.day+1)::timestamp AT TIME ZONE 'UTC'))`, today.AddDate(0, 0, -29))
	if err != nil {
		return err
	}
	if _, err := d.db.Exec(ctx, "DELETE FROM jobs.role_evidence WHERE day < $1", today.AddDate(0, 0, -168)); err != nil {
		return err
	}
	_, err = d.db.Exec(ctx, `DELETE FROM jobs.listings WHERE NOT active AND changed < now()-interval '90 days'`)
	return err
}

func (d *dependencies) daily(ctx context.Context, key string, from, to time.Time) ([]processor.DatedDailyRow, error) {
	rows, err := d.db.Query(ctx, `SELECT to_char(day,'YYYY-MM-DD'),CASE WHEN $1='all' THEN all_jobs ELSE software END
 FROM jobs.daily_insights WHERE day BETWEEN $2 AND $3 AND ($1='all' OR software IS NOT NULL) ORDER BY day DESC`, key, from, to)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[processor.DatedDailyRow])
}

// A rising role is measured across two full weeks. Missing days and tiny
// baselines are not interpreted as hiring growth.
type trend struct{ current, previous int }

func trends(days []processor.DatedDailyRow) map[string]trend {
	if len(days) != 14 {
		return nil
	}
	result := map[string]trend{}
	for i, day := range days {
		var data struct {
			Roles map[string]struct{ Posts int }
		}
		if json.Unmarshal(day.Payload, &data) != nil {
			return nil
		}
		for name, role := range data.Roles {
			v := result[name]
			if i < 7 {
				v.current += role.Posts
			} else {
				v.previous += role.Posts
			}
			result[name] = v
		}
	}
	return result
}
func (t trend) signal(role string) (float64, string) {
	if t.previous < 5 || t.current <= t.previous {
		return 0, ""
	}
	growth := 100 * float64(t.current-t.previous) / float64(t.previous)
	return min(100, growth), fmt.Sprintf("%s postings up %.0f%% in the last 7 days vs the previous 7 (%d vs %d)", role, growth, t.current, t.previous)
}
