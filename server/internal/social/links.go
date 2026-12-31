package social

import (
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

func canonical(raw string) string {
	if len(raw) > 2048 {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Scheme != "https" && u.Scheme != "http" || strings.EqualFold(u.Hostname(), "bsky.app") {
		return ""
	}
	u.Fragment = ""
	u.Host = strings.ToLower(u.Host)
	q := u.Query()
	for k := range q {
		name := strings.ToLower(k)
		if strings.HasPrefix(name, "utm_") || name == "gclid" || name == "fbclid" || name == "mc_cid" {
			q.Del(k)
		}
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func preview(p post) (string, string) {
	for _, e := range []embedCard{p.Embed, p.Record.Embed} {
		if u := canonical(e.External.URI); u != "" {
			title := []rune(strings.Join(strings.Fields(links.ReplaceAllString(e.External.Title, " ")), " "))
			return u, string(title[:min(200, len(title))])
		}
	}
	urls := map[string]bool{}
	for _, facet := range p.Record.Facets {
		for _, feature := range facet.Features {
			if feature.Type == "app.bsky.richtext.facet#link" {
				if u := canonical(feature.URI); u != "" {
					urls[u] = true
				}
			}
		}
	}
	if len(urls) == 0 {
		for _, link := range links.FindAllString(p.Record.Text, -1) {
			if u := canonical(strings.TrimRight(link, ".,;)")); u != "" {
				urls[u] = true
			}
		}
	}
	if len(urls) == 1 {
		for link := range urls {
			return link, ""
		}
	}
	return "", ""
}

var plainQuery = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N}\p{M} ]*$`)
var operator = regexp.MustCompile(`\b(AND|OR|NOT)\b`)

func validQuery(q string) bool {
	n := utf8.RuneCountInString(strings.ReplaceAll(q, " ", ""))
	return n >= 2 && utf8.RuneCountInString(q) <= 100 && len(strings.Fields(q)) <= 8 && plainQuery.MatchString(q) && !operator.MatchString(q)
}

// Bound public search traffic independently of scheduled collection.
func (s *service) allowLive(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for len(s.requests) > 0 && now.Sub(s.requests[0]) >= time.Minute {
		s.requests = s.requests[1:]
	}
	if len(s.requests) >= 30 {
		return false
	}
	s.requests = append(s.requests, now)
	return true
}
