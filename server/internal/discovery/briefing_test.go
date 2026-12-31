package discovery

import (
	"github.com/Chandra179/aster/server/internal/content"
	"testing"
	"time"
)

func TestRank(t *testing.T) {
	now := time.Now()
	items := []content.Item{
		{Kind: "jobs", Title: "Golang", URL: "https://example.org/job", Published: now},
		{Kind: "jobs", Title: "copy", URL: "https://example.org/job?utm_source=other", Published: now},
		{Kind: "social", Title: "Unrelated", URL: "https://example.org/chat", Published: now},
		{Kind: "news", Title: "Important", URL: "https://example.org/news", Published: now, Details: map[string]any{"impact": true, "credible": true}},
	}
	r := Request{Mode: "briefing", Profile: Profile{Goals: []string{"Find work"}}}
	out := rank(r, items, now)
	if len(out.Items) != 1 || out.Items[0].Title != "Golang" || len(out.Worth) != 1 {
		t.Fatal(out)
	}
	r.Muted = []string{"Golang", "copy"}
	if len(rank(r, items, now).Items) != 0 {
		t.Fatal("muted listing")
	}
	items[3].Published = now.Add(-72 * time.Hour)
	if len(rank(r, items, now).Worth) != 0 {
		t.Fatal("stale event")
	}
}
func TestTrendsRequireEvidence(t *testing.T) {
	items := []content.Item{{URL: "https://one.test", Score: 0}, {URL: "https://two.test", Score: 2}}
	out := rank(Request{Mode: "trending"}, items, time.Now())
	if len(out.Items) != 1 || out.Items[0].Score != 2 {
		t.Fatal(out)
	}
}

func TestLocationAndInterest(t *testing.T) {
	now := time.Now()
	items := []content.Item{
		{Kind: "news", Title: "Jakarta transport", URL: "https://news.example/id", Published: now},
		{Kind: "jobs", Title: "Go engineer", URL: "https://jobs.example/id", Location: "Jakarta", Published: now.Add(-time.Hour)},
		{Kind: "books", Title: "Google", URL: "https://books.example/id"},
	}
	out := rank(Request{Mode: "briefing", Profile: Profile{Interests: []string{"Go"}, Location: "Jakarta"}}, items, now)
	if len(out.Items) != 2 || out.Items[0].Kind != "jobs" || out.Items[1].Reason != "Mentions Jakarta" {
		t.Fatal(out)
	}
}
