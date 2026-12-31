package news

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Chandra179/aster/server/internal/content"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed sources.json
var catalog []byte

type source struct {
	Name        string `json:"name"`
	FeedURL     string `json:"feedUrl"`
	SiteURL     string `json:"siteUrl"`
	Lane        string `json:"lane"`
	Section     string `json:"section"`
	Category    string `json:"category"`
	Country     string `json:"country"`
	Outlet      string `json:"outlet"`
	Trust       string `json:"trust,omitempty"`
	NoSummary   bool   `json:"noSummary,omitempty"`
	TopicalOnly bool   `json:"topicalOnly,omitempty"`
	Kind        string `json:"kind,omitempty"`
}

func article(s source, link, title, desc string, pub time.Time) content.Item {
	topics := []string{s.Lane}
	for _, v := range []string{s.Category, s.Section, s.Kind} {
		if v != "" {
			topics = append(topics, v)
		}
	}
	return content.Item{Kind: "news", ID: articleID(link), URL: link, Title: title, Source: first(s.Outlet, s.Name), Published: pub, Topics: topics, Description: desc,
		Details: map[string]any{"lane": s.Lane, "section": s.Section, "country": s.Country, "trust": s.Trust, "name": s.Name}}
}

type service struct {
	db      *pgxpool.Pool
	sources []source
}

func New(db *pgxpool.Pool) content.Provider {
	s := &service{db: db}
	if err := json.Unmarshal(catalog, &s.sources); err != nil {
		panic(err)
	}
	return s
}
func (*service) Kind() string { return "news" }

func (s *service) Refresh(ctx context.Context) error {
	if s.db == nil {
		return nil
	}
	if _, err := s.db.Exec(ctx, "DELETE FROM news.articles WHERE published<now()-interval '30 days'"); err != nil {
		return err
	}
	rows, err := s.db.Query(ctx, "SELECT feed,etag,modified,refreshed FROM news.feed_state")
	if err != nil {
		return err
	}
	state := map[string]validators{}
	recent := map[string]bool{}
	for rows.Next() {
		var url string
		var v validators
		var last time.Time
		if err := rows.Scan(&url, &v.ETag, &v.Modified, &last); err != nil {
			rows.Close()
			return err
		}
		state[url] = v
		recent[url] = time.Since(last) < 15*time.Minute
	}
	if err := rows.Err(); err != nil {
		return err
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	failures := make(chan error, len(s.sources))
	for _, f := range s.sources {
		if recent[f.FeedURL] || ctx.Err() != nil {
			continue
		}
		sem <- struct{}{}
		wg.Go(func() {
			defer func() { <-sem }()
			if err := s.ingest(ctx, f, state[f.FeedURL]); err != nil {
				log.Printf("public feed %q failed (%T)", f.Name, err)
				failures <- fmt.Errorf("%s: %w", f.Name, err)
			}
		})
	}
	wg.Wait()
	close(failures)
	errs := []error{ctx.Err()}
	for e := range failures {
		errs = append(errs, e)
	}
	return errors.Join(errs...)
}
func (s *service) ingest(ctx context.Context, f source, old validators) error {
	items, v, err := fetch(ctx, f, old)
	// Only retry public downloads. Never replay a database batch or private URL.
	if retryableFeedError(err) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
		items, v, err = fetch(ctx, f, old)
	}
	if err != nil {
		return err
	}
	var batch pgx.Batch
	for _, it := range items {
		batch.Queue(`INSERT INTO news.articles(id,published,item) VALUES($1,$2,$3)
   ON CONFLICT(id) DO UPDATE SET item=excluded.item,published=excluded.published
   WHERE news.articles.item->>'title' IS DISTINCT FROM excluded.item->>'title'
   OR news.articles.item->>'description' IS DISTINCT FROM excluded.item->>'description'`, it.ID, it.Published, it)
	}
	batch.Queue(`INSERT INTO news.feed_state(feed,etag,modified) VALUES($1,$2,$3) ON CONFLICT(feed)
 DO UPDATE SET etag=excluded.etag,modified=excluded.modified,refreshed=now()`, f.FeedURL, v.ETag, v.Modified)
	return s.db.SendBatch(ctx, &batch).Close()
}

type filters struct{ lane, section, country, source, topic string }

func (s *service) articles(ctx context.Context, q string, f filters) ([]content.Item, error) {
	q = strings.ToLower(strings.TrimSpace(q))
	if s.db == nil {
		return slices.DeleteFunc(demo(time.Now()), func(it content.Item) bool {
			return !strings.Contains(strings.ToLower(it.Title+" "+it.Description+" "+it.Source+" "+strings.Join(it.Topics, " ")), q)
		}), nil
	}
	rows, err := s.db.Query(ctx, `SELECT item FROM news.articles
 WHERE ($1='' OR to_tsvector('simple', coalesce(item->>'title','') || ' ' || coalesce(item->>'description','') || ' ' || coalesce(item->>'source','') || ' ' || coalesce(item->>'topics','')) @@ plainto_tsquery('simple',$1))
 AND ($2='' OR lower(item->'details'->>'lane')=lower($2))
 AND ($3='' OR lower(item->'details'->>'section')=lower($3))
 AND ($4='' OR lower(item->'details'->>'country')=lower($4))
 AND ($5='' OR item->>'source'=$5 OR item->'details'->>'name'=$5)
 AND ($6='' OR EXISTS (select 1 from jsonb_array_elements_text(item->'topics') as t(topic) where lower(t.topic)=lower($6)))
 ORDER BY published DESC,id LIMIT 400`, q, f.lane, f.section, f.country, f.source, f.topic)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[content.Item])
}
func (s *service) Candidates(ctx context.Context, q string) ([]content.Item, error) {
	items, err := s.articles(ctx, q, filters{})
	if err != nil {
		return nil, err
	}
	return stories(items, time.Now()), nil
}
func (s *service) Register(g *gin.RouterGroup) {
	g.GET("/news/sources", func(c *gin.Context) { c.JSON(200, s.sources) })
	for _, route := range []string{"articles", "stories", "rss"} {
		g.GET("/news/"+route, func(c *gin.Context) {
			items, err := s.articles(c.Request.Context(), c.Query("q"), filters{c.Query("lane"), c.Query("section"), c.Query("country"), c.Query("source"), c.Query("topic")})
			if err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"error": "News unavailable"})
				return
			}
			if s.db == nil {
				items = slices.DeleteFunc(items, func(it content.Item) bool {
					for _, k := range []string{"section", "country", "lane"} {
						if v := c.Query(k); v != "" && !strings.EqualFold(v, fmt.Sprint(it.Details[k])) {
							return true
						}
					}
					if v := c.Query("source"); v != "" && v != it.Source && v != it.Details["name"] {
						return true
					}
					if v := c.Query("topic"); v != "" && !slices.ContainsFunc(it.Topics, func(t string) bool { return strings.EqualFold(v, t) }) {
						return true
					}
					return false
				})
			}
			if route == "rss" {
				c.Data(200, "application/rss+xml; charset=utf-8", rss(items))
				return
			}
			if route == "stories" {
				items = stories(items, time.Now())
			}
			c.JSON(200, items)
		})
	}
}

func demo(now time.Time) []content.Item {
	var out []content.Item
	add := func(name, lane, topic, title, desc string, min int) {
		out = append(out, article(source{Name: name, Lane: lane, Category: topic}, fmt.Sprintf("https://example.org/stories/%d", min), title, desc, now.Add(-time.Duration(min)*time.Minute)))
	}
	add("City Desk", "news", "Transportation", "Jakarta opens two new commuter rail platforms", "The additional platforms shorten the walk between local and express trains at the morning peak.", 12)
	add("Engineering Notes", "blogs", "Go", "How a Go service cut database round trips in half", "A practical guide to batching PostgreSQL queries and tracing latency under load.", 32)
	add("Transit Journal", "news", "Transportation", "Two commuter rail platforms open in Jakarta", "A closer look at how the new platforms change connections for suburban passengers.", 41)
	add("Field Notes", "environment", "Climate", "Mangrove recovery is reshaping the Java coast", "Researchers are measuring how reopened tidal channels protect young forests.", 54)
	add("Capital Review", "news", "Finance", "What falling bond yields mean for investors", "How a shift in interest rates affects the value of long-term investments.", 69)
	add("Open Systems", "blogs", "Technology", "Designing a distributed queue around failure", "How one engineering team handles retries, ordering and duplicates.", 95)
	return out
}
