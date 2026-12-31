package discovery

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Chandra179/aster/server/internal/content"
	"github.com/gin-gonic/gin"
)

type Profile struct {
	Goals     []string `json:"goals"`
	Interests []string `json:"interests"`
	Location  string   `json:"location"`
	Muted     []string `json:"muted"`
}
type Request struct {
	Profile
	Kind string `json:"kind"`
	Q    string `json:"q"`
	Mode string `json:"mode"`
}
type Result struct {
	Items   []content.Item `json:"items"`
	Worth   []content.Item `json:"worth"`
	Missing []string       `json:"missing"`
}

func contains(text, word string) bool {
	word = strings.TrimSpace(strings.ToLower(word))
	if word == "" {
		return false
	}
	if len(word) <= 3 {
		return strings.Contains(" "+strings.Join(strings.FieldsFunc(text, func(r rune) bool { return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')) }), " ")+" ", " "+word+" ")
	}
	return strings.Contains(text, word)
}
func rank(req Request, all []content.Item, now time.Time) Result {
	out := Result{Items: []content.Item{}, Worth: []content.Item{}}
	seen := map[string]bool{}
	for _, v := range all {
		if req.Kind != "" && req.Kind != v.Kind {
			continue
		}
		u, err := url.Parse(v.URL)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			continue
		}
		u.Fragment = ""
		q := u.Query()
		for k := range q {
			if strings.HasPrefix(k, "utm_") {
				q.Del(k)
			}
		}
		u.RawQuery = q.Encode()
		key := u.String()
		text := strings.ToLower(strings.Join([]string{v.Title, v.Source, v.Location, v.Description, strings.Join(v.Topics, " ")}, " "))
		muted := false
		for _, m := range req.Muted {
			if contains(text, m) {
				muted = true
				break
			}
		}
		if muted || seen[key] {
			continue
		}
		seen[key] = true
		age := max(0, now.Sub(v.Published).Hours())
		if req.Mode == "trending" {
			if v.Kind == "jobs" && v.Reason != "" {
				if seen[v.Reason] {
					continue
				}
				seen[v.Reason] = true
			}
			if v.Score <= 0 {
				continue
			}
		} else if req.Mode == "briefing" {
			v.Score = 10 / (1 + age/24)
			v.Reason = "Recent in " + v.Kind
			matched := false
			for _, i := range req.Interests {
				if contains(text, i) {
					v.Score += 25
					v.Reason = "Following " + i
					matched = true
					break
				}
			}
			if v.Kind != "jobs" && contains(text, req.Location) {
				v.Score += 12
				v.Reason = "Mentions " + req.Location
				matched = true
			} else if contains(strings.ToLower(v.Location), req.Location) {
				v.Score += 15
				v.Reason = "Near " + req.Location
				matched = true
			}
			for _, goal := range req.Goals {
				if (goal == "Find work" && v.Kind == "jobs") || (goal == "Learn" && v.Kind == "books") || (goal == "Follow markets" && contains(text, "finance")) || (goal == "Stay informed" && v.Kind == "news") {
					v.Score += 35
					v.Reason = goal
					matched = true
					break
				}
			}
			if !matched && v.Details["credible"] == true && v.Details["impact"] == true && age <= 48 {
				v.Reason = "Recent, high-impact coverage"
				out.Worth = append(out.Worth, v)
				continue
			}
			if !matched && (len(req.Interests)+len(req.Goals) > 0) {
				continue
			}
		} else {
			v.Score = 0
		}
		out.Items = append(out.Items, v)
	}
	sort.SliceStable(out.Items, func(i, j int) bool {
		a, b := out.Items[i], out.Items[j]
		if a.Score != b.Score {
			return a.Score > b.Score
		}
		return a.Published.After(b.Published)
	})
	sort.SliceStable(out.Worth, func(i, j int) bool { return out.Worth[i].Published.After(out.Worth[j].Published) })
	out.Worth = out.Worth[:min(3, len(out.Worth))]
	if req.Mode == "briefing" {
		// Limit consecutive cards of the same kind when alternatives are available.
		for i := 2; i < min(20, len(out.Items)); i++ {
			k := out.Items[i-1].Kind
			if out.Items[i-2].Kind != k || out.Items[i].Kind != k {
				continue
			}
			for j := i + 1; j < len(out.Items); j++ {
				if out.Items[j].Kind != k {
					next := out.Items[j]
					copy(out.Items[i+1:j+1], out.Items[i:j])
					out.Items[i] = next
					break
				}
			}
		}
		out.Items = out.Items[:min(20, len(out.Items))]
	}
	return out
}

type entry struct {
	expires time.Time
	result  Result
}

func Register(g *gin.RouterGroup, providers []content.Provider) {
	var mu sync.Mutex
	cache := map[[32]byte]entry{}
	handle := func(c *gin.Context) {
		req := Request{Mode: c.Param("mode"), Q: c.Query("q"), Kind: c.Query("kind")}
		if c.Request.Method == "POST" {
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
			if c.ShouldBindJSON(&req) != nil {
				c.Status(400)
				return
			}
			req.Mode = "briefing"
		}
		if len(req.Location) > 160 || len(req.Q) > 160 || len(req.Muted) > 500 || len(req.Interests) > 100 || len(req.Goals) > 20 {
			c.Status(400)
			return
		}
		raw, _ := json.Marshal(req)
		key := sha256.Sum256(raw)
		mu.Lock()
		e, ok := cache[key]
		mu.Unlock()
		if ok && time.Now().Before(e.expires) {
			c.JSON(200, e.result)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
		defer cancel()
		type response struct {
			items []content.Item
			err   error
		}
		type job struct {
			kind string
			done chan response
		}
		var jobs []job
		for _, p := range providers {
			if req.Kind != "" && req.Kind != p.Kind() {
				continue
			}
			ch := make(chan response, 1)
			jobs = append(jobs, job{p.Kind(), ch})
			go func() {
				items, err := p.Candidates(ctx, req.Q)
				// Include targeted results from the local indexes even when they
				// fall outside the most recent items. Never query upstream here.
				if req.Mode == "briefing" && err == nil && (p.Kind() == "books" || p.Kind() == "jobs") {
					for _, term := range req.Interests[:min(len(req.Interests), 3)] {
						if strings.TrimSpace(term) == "" {
							continue
						}
						matches, e := p.Candidates(ctx, term)
						if e == nil {
							items = append(items, matches...)
						}
					}
				}
				ch <- response{items, err}
			}()
		}
		var all []content.Item
		missing := []string{}
		for _, j := range jobs {
			select {
			case r := <-j.done:
				if r.err != nil {
					missing = append(missing, j.kind)
				}
				all = append(all, r.items...)
			case <-ctx.Done():
				missing = append(missing, j.kind)
			}
		}
		res := rank(req, all, time.Now())
		res.Missing = missing
		if len(missing) == 0 {
			mu.Lock()
			if len(cache) >= 64 {
				clear(cache)
			}
			cache[key] = entry{time.Now().Add(5 * time.Minute), res}
			mu.Unlock()
		}
		c.JSON(200, res)
	}
	g.POST("/discovery/briefing", handle)
	g.GET("/discovery/:mode", func(c *gin.Context) {
		switch c.Param("mode") {
		case "trending", "search":
			handle(c)
		default:
			c.Status(404)
		}
	})
}
