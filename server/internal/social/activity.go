package social

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/Chandra179/aster/server/internal/content"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

var aliases = map[string]string{
	"banjir": "flood", "flooding": "flood", "floods": "flood", "gempa": "earthquake", "quakes": "earthquake", "quake": "earthquake",
	"pemilu": "election", "elections": "election", "kebakaran": "fire", "hujan": "rain", "badai": "storm", "selatan": "south",
	"utara": "north", "barat": "west", "timur": "east", "longsor": "landslide", "kereta": "train", "ekonomi": "economy",
	"iklim": "climate", "presiden": "president", "erupsi": "eruption",
}

func terms(text string) map[string]bool {
	stop := " and the for from with this that was were have after over about their are more will news breaking latest today update updates says reported live via yang dan dari oleh untuk ini ada pada dalam atau saat dengan setelah hari berita terkini karena "
	out := map[string]bool{}
	for _, w := range words.FindAllString(strings.ToLower(text), -1) {
		if len(w) < 3 || strings.Contains(stop, " "+w+" ") {
			continue
		}
		if a := aliases[w]; a != "" {
			w = a
		}
		out[w] = true
		if len(out) >= 24 {
			break
		}
	}
	return out
}
func related(a, b map[string]bool) bool {
	n := 0
	for k := range a {
		if b[k] {
			n++
		}
	}
	return n == 2 && len(a) == 2 && len(b) == 2 || n >= 3 && n*100 >= 45*min(len(a), len(b))
}

// At a 15-minute cadence, require at least three complete collections in
// each window. A truncated search or a gap suppresses acceleration claims.
func covered(samples []time.Time, now time.Time) bool {
	var current, prior int
	last := now.Add(-2 * time.Hour)
	for _, at := range samples {
		age := now.Sub(at)
		if age < 0 || age >= 2*time.Hour {
			continue
		}
		if at.Sub(last) > 30*time.Minute {
			return false
		}
		last = at
		if age < time.Hour {
			current++
		} else {
			prior++
		}
	}
	return current >= 3 && prior >= 3 && now.Sub(last) <= 30*time.Minute
}
func (s *service) coverage(ctx context.Context, now time.Time) map[string]bool {
	if s.db == nil {
		return map[string]bool{"Go": true}
	}
	rows, err := s.db.Query(ctx, `SELECT topic,array_agg(sampled ORDER BY sampled),bool_and(complete) FROM social.samples WHERE sampled>$1 GROUP BY topic`, now.Add(-2*time.Hour))
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var topic string
		var samples []time.Time
		var ok bool
		if err := rows.Scan(&topic, &samples, &ok); err != nil {
			return nil
		}
		out[topic] = ok && covered(samples, now)
	}
	if rows.Err() != nil {
		return nil
	}
	return out
}

func (s *service) grouped(ctx context.Context, items []content.Item, now time.Time) []content.Item {
	return discussions(items, now, s.coverage(ctx, now))
}
func discussions(items []content.Item, now time.Time, coverage map[string]bool) []content.Item {
	type group struct {
		first content.Item
		terms map[string]bool
		link  string
		items []content.Item
	}
	groups := []*group{}
	for _, it := range items {
		if now.Sub(it.Published) > 6*time.Hour {
			continue
		}
		link, _ := it.Details["destination"].(string)
		tokens := terms(it.Description)
		var match *group
		for _, g := range groups {
			if it.Details["region"] != g.first.Details["region"] {
				continue
			}
			if link != "" && link == g.link || (link == "" || g.link == "") && related(tokens, g.terms) {
				match = g
				break
			}
		}
		if match == nil {
			match = &group{first: it, terms: tokens, link: link}
			groups = append(groups, match)
		}
		if link != "" && match.link == "" {
			match.link = link
		}
		match.items = append(match.items, it)
	}
	out := []content.Item{}
	for _, g := range groups {
		it := g.first
		a := metrics(g.items, now, coverage)
		for k, v := range a {
			it.Details[k] = v
		}
		if n := a["accounts"].(int); n > 1 {
			it.Title = fmt.Sprintf("%s · %d accounts", it.Topics[0], n)
		}
		if a["trending"] == true {
			it.Score = float64(a["recent"].(int) - a["previous"].(int))
		}
		out = append(out, it)
	}
	return out
}

func metrics(items []content.Item, now time.Time, coverage map[string]bool) gin.H {
	accounts, recent, previous, seen := map[string]bool{}, map[string]bool{}, map[string]bool{}, map[string]bool{}
	posts := []map[string]string{}
	complete := len(items) > 0
	for _, it := range items {
		did, _ := it.Details["did"].(string)
		author, _ := it.Details["author"].(string)
		if len(it.Topics) == 0 || !coverage[it.Topics[0]] {
			complete = false
		}
		fingerprint := strings.Join(words.FindAllString(strings.ToLower(it.Description), -1), " ")
		if seen[fingerprint] || did == "" {
			continue
		}
		seen[fingerprint] = true
		if !accounts[did] && len(posts) < 12 {
			posts = append(posts, map[string]string{"author": author, "link": it.URL})
		}
		accounts[did] = true
		age := now.Sub(it.Published)
		if age < time.Hour {
			recent[did] = true
		} else if age < 2*time.Hour {
			previous[did] = true
		}
	}
	return gin.H{"accounts": len(accounts), "discussions": len(seen), "posts": posts, "recent": len(recent), "previous": len(previous), "covered": complete, "trending": complete && len(recent) >= 5 && len(recent) >= len(previous)*2}
}
func (s *service) activity(c *gin.Context) {
	link := canonical(c.Query("url"))
	if link == "" {
		c.JSON(400, gin.H{"error": "Invalid article URL"})
		return
	}
	now := time.Now()
	ctx := c.Request.Context()
	var items []content.Item
	if s.db == nil {
		for _, it := range demo(now) {
			if it.Details["destination"] == link {
				items = append(items, it)
			}
		}
	} else {
		rows, err := s.db.Query(ctx, `SELECT item FROM social.posts WHERE item->'details'->>'destination'=$1 AND published>now()-interval '24 hours' ORDER BY published DESC LIMIT 350`, link)
		if err != nil {
			c.JSON(503, gin.H{"error": "Activity unavailable"})
			return
		}
		items, err = pgx.CollectRows(rows, pgx.RowTo[content.Item])
		if err != nil {
			c.JSON(503, gin.H{"error": "Activity unavailable"})
			return
		}
	}
	c.JSON(200, metrics(items, now, s.coverage(ctx, now)))
}
