package social

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Chandra179/aster/server/internal/content"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed regions.json
var settings []byte

type region struct {
	ID        string   `json:"id"`
	Label     string   `json:"label"`
	Entities  []string `json:"entities"`
	Languages []string `json:"languages"`
	Queries   []string `json:"queries"`
	Enabled   bool     `json:"enabled"`
}
type service struct {
	db       *pgxpool.Pool
	regions  []region
	mu       sync.Mutex
	requests []time.Time
}

func New(db *pgxpool.Pool) content.Provider {
	s := &service{db: db}
	if err := json.Unmarshal(settings, &s.regions); err != nil {
		panic(err)
	}
	return s
}
func (*service) Kind() string { return "social" }

type embedCard struct{ External struct{ URI, Title string } }
type post struct {
	Embed  embedCard
	URI    string
	Author struct {
		DID, Handle string
		Labels      []json.RawMessage
	}
	Record struct {
		Type   string `json:"$type"`
		Text   string
		Embed  embedCard
		Facets []struct {
			Features []struct {
				Type string `json:"$type"`
				URI  string
			}
		}
		Langs     []string
		Labels    struct{ Values []json.RawMessage }
		Reply     any
		CreatedAt time.Time
	}
	Labels                 []struct{ Val string }
	LikeCount, RepostCount int
}

var handlePattern = regexp.MustCompile(`^[a-zA-Z0-9.-]+$`)
var links = regexp.MustCompile(`(?i)(https?://|www\.)\S+`)
var words = regexp.MustCompile(`[\p{L}\p{N}]+`)

func classify(regions []region, text string, langs []string) string {
	plain := " " + strings.Join(words.FindAllString(strings.ToLower(text), -1), " ") + " "
	fallback := ""
	for _, r := range regions {
		if !r.Enabled || len(langs) > 0 && !slices.ContainsFunc(langs, func(l string) bool { return slices.Contains(r.Languages, l) }) {
			continue
		}
		if r.ID == "global" {
			fallback = r.ID
			continue
		}
		for _, e := range r.Entities {
			if strings.Contains(plain, " "+strings.ToLower(e)+" ") {
				return r.ID
			}
		}
	}
	return fallback
}

var uriPattern = regexp.MustCompile(`^at://(did:(?:plc|web):[a-zA-Z0-9.:-]+)/app\.bsky\.feed\.post/([a-zA-Z0-9]+)$`)

func convert(p post, area, topic string, now time.Time) (content.Item, bool) {
	m := uriPattern.FindStringSubmatch(p.URI)
	raw := p.Record
	text := strings.Join(strings.Fields(links.ReplaceAllString(raw.Text, " ")), " ")
	link, title := preview(p)
	if text == "" {
		text = title
	}
	if !handlePattern.MatchString(p.Author.Handle) || len(p.Author.Labels) > 0 || len(raw.Labels.Values) > 0 || len(m) != 3 || m[1] != p.Author.DID || raw.Type != "app.bsky.feed.post" || raw.Reply != nil || len(p.Labels) > 0 || text == "" || raw.CreatedAt.After(now) || now.Sub(raw.CreatedAt) > 24*time.Hour {
		return content.Item{}, false
	}
	it := makePost("https://bsky.app/profile/"+m[1]+"/post/"+m[2], p.Author.Handle, p.Author.DID, text, area, topic, raw.CreatedAt, p.LikeCount, p.RepostCount)
	if link != "" {
		it.Details["external"] = map[string]string{"url": link, "title": title}
		it.Details["destination"] = link
		if title != "" {
			it.Title = "@" + p.Author.Handle + " · " + title
		}
	}
	return it, true
}
func makePost(link, author, did, text, area, topic string, at time.Time, likes, reposts int) content.Item {
	title := "@" + author + " on " + topic
	return content.Item{ID: fmt.Sprintf("social:%x", sha256.Sum256([]byte(link))), Kind: "social", Title: title, Description: text,
		Source: "Bluesky · Unverified", URL: link, Published: at, Topics: []string{topic},
		Details: map[string]any{"region": area, "author": author, "did": did, "likes": likes, "reposts": reposts, "credible": false, "impact": false}}
}
func (s *service) fetch(ctx context.Context, topic string, now time.Time) ([]content.Item, bool, error) {
	q := url.Values{"q": {topic}, "sort": {"latest"}, "limit": {"25"}, "since": {now.Add(-24 * time.Hour).UTC().Format(time.RFC3339)}}
	req, err := http.NewRequestWithContext(ctx, "GET", "https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?"+q.Encode(), nil)
	if err != nil {
		return nil, false, err
	}
	res, err := (&http.Client{Timeout: 7 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}).Do(req)
	if err != nil {
		return nil, false, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, false, fmt.Errorf("bluesky status %d", res.StatusCode)
	}
	var payload struct{ Posts []post }
	if err := json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&payload); err != nil {
		return nil, false, err
	}
	if payload.Posts == nil {
		return nil, false, errors.New("invalid Bluesky response")
	}
	items := []content.Item{}
	complete := len(payload.Posts) < 25
	seen := map[string]bool{}
	for _, p := range payload.Posts {
		if !p.Record.CreatedAt.IsZero() && now.Sub(p.Record.CreatedAt) >= 20*time.Minute {
			complete = true
		}
		area := classify(s.regions, p.Record.Text, p.Record.Langs)
		if area == "" {
			continue
		}
		if it, ok := convert(p, area, topic, now); ok && !seen[it.ID] {
			seen[it.ID] = true
			items = append(items, it)
		}
	}
	return items, complete, nil
}
func (s *service) Refresh(ctx context.Context) error {
	if s.db == nil {
		return nil
	}
	if _, err := s.db.Exec(ctx, "DELETE FROM social.posts WHERE published<now()-interval '7 days'; DELETE FROM social.samples WHERE sampled<now()-interval '1 day'"); err != nil {
		return err
	}
	var errs []error
	for _, r := range s.regions {
		if !r.Enabled {
			continue
		}
		for _, topic := range r.Queries {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			now := time.Now()
			items, complete, err := s.fetch(ctx, topic, now)
			if err != nil {
				errs = append(errs, err)
				continue
			}
			var b pgx.Batch
			for _, it := range items {
				b.Queue(`INSERT INTO social.posts(id,published,item) VALUES($1,$2,$3)
    ON CONFLICT(id) DO UPDATE SET item=excluded.item
    WHERE social.posts.item IS DISTINCT FROM excluded.item`, it.ID, it.Published, it)
			}
			b.Queue("INSERT INTO social.samples(topic,sampled,complete) VALUES($1,$2,$3)", topic, now, complete)
			if err := s.db.SendBatch(ctx, &b).Close(); err != nil {
				return err
			}
		}
	}
	return errors.Join(errs...)
}

func (s *service) posts(ctx context.Context, q, area, topic string) ([]content.Item, error) {
	q = strings.ToLower(strings.TrimSpace(q))
	if s.db == nil {
		return slices.DeleteFunc(demo(time.Now()), func(it content.Item) bool {
			return !strings.Contains(strings.ToLower(it.Title+" "+it.Description), q)
		}), nil
	}
	rows, err := s.db.Query(ctx, `SELECT item FROM social.posts WHERE
 ($1='' OR to_tsvector('simple', coalesce(item->>'title','') || ' ' || coalesce(item->>'description','')) @@ plainto_tsquery('simple',$1))
 AND ($2='' OR item->'details'->>'region'=$2)
 AND ($3='' OR lower(item->'topics'->>0)=lower($3))
 ORDER BY published DESC,id LIMIT 350`, q, area, topic)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[content.Item])
}
func (s *service) Candidates(ctx context.Context, q string) ([]content.Item, error) {
	items, err := s.posts(ctx, q, "", "")
	if err != nil {
		return nil, err
	}
	return s.grouped(ctx, items, time.Now()), nil
}

func (s *service) Register(g *gin.RouterGroup) {
	g.GET("/social/activity", s.activity)
	g.GET("/social/regions", func(c *gin.Context) { c.JSON(200, s.regions) })
	for _, route := range []string{"posts", "topics"} {
		g.GET("/social/"+route, func(c *gin.Context) {
			var items []content.Item
			var err error
			if route == "posts" && c.Query("live") == "1" && s.db != nil {
				q := strings.TrimSpace(c.Query("q"))
				if !validQuery(q) {
					c.JSON(400, gin.H{"error": "Use 2–100 letters or numbers in up to eight words"})
					return
				}
				if !s.allowLive(time.Now()) {
					c.JSON(429, gin.H{"error": "Please wait before searching again"})
					return
				}
				items, _, err = s.fetch(c.Request.Context(), q, time.Now())
			} else {
				items, err = s.posts(c.Request.Context(), c.Query("q"), c.Query("region"), c.Query("topic"))
			}
			if err != nil {
				c.JSON(503, gin.H{"error": "Social unavailable"})
				return
			}
			items = slices.DeleteFunc(items, func(it content.Item) bool {
				if area := c.Query("region"); area != "" && area != it.Details["region"] {
					return true
				}
				return c.Query("topic") != "" && !strings.EqualFold(c.Query("topic"), it.Topics[0])
			})
			if route == "topics" {
				items = s.grouped(c.Request.Context(), items, time.Now())
			}
			c.JSON(200, items)
		})
	}
}

func demo(now time.Time) []content.Item {
	var out []content.Item
	for i, p := range [][4]string{
		{"bima", "Jakarta", "id", "A new pedestrian connection at the station cuts two crossings off my commute."},
		{"mina", "Go", "global", "We compared bounded worker pools and channels under bursty workloads. The most useful metric was time spent waiting in the queue."},
		{"nico", "Climate", "global", "Our open sensor project now has a public map of shade along walking routes."},
		{"yara", "Go", "global", "If you're learning concurrency, build a log processor and compare the timings."},
		{"leo", "Go", "global", "One small improvement to our Go API was cancelling queries when the browser disconnects."},
		{"sam", "Go", "global", "We finally published the slides from our local Go meetup."},
		{"rani", "Go", "global", "A reminder to check the error path when closing a channel with multiple writers."},
	} {
		out = append(out, makePost("https://example.org/discussion/"+p[0], p[0], p[0], p[3], p[2], p[1], now.Add(-time.Duration(i*7+5)*time.Minute), 0, 0))
	}
	for _, it := range out {
		if it.Topics[0] == "Go" {
			const link = "https://example.org/stories/32"
			it.Details["destination"] = link
			it.Details["external"] = map[string]string{"url": link, "title": "How a Go service cut database round trips in half"}
		}
	}
	return out
}
