package news

import (
	"context"
	"net/netip"
	"net/url"
	"testing"
	"time"

	"github.com/Chandra179/aster/server/internal/content"
)

func TestFeedAddresses(t *testing.T) {
	for _, raw := range []string{"http://example.org/f", "https://user:pass@example.org", "https://example.org:8443/"} {
		u, _ := url.Parse(raw)
		if validFeed(u) {
			t.Errorf("unsafe URL %q", raw)
		}
	}
	for _, raw := range []string{"127.0.0.1", "100.80.0.1", "169.254.169.254", "10.0.0.1", "::1", "::ffff:172.16.0.1", "fc00::1", "64:ff9b::a00:1", "168.63.129.16"} {
		if allowed(netip.MustParseAddr(raw)) {
			t.Errorf("unsafe IP %q", raw)
		}
	}
	if !allowed(netip.MustParseAddr("1.1.1.1")) {
		t.Error("public IP blocked")
	}
}
func TestParse(t *testing.T) {
	now := time.Date(2026, 1, 4, 0, 0, 0, 0, time.UTC)
	s := source{FeedURL: "https://example.org/feed", Name: "Paper", Lane: "news"}
	for _, feed := range []string{
		`<rss><channel><item><link>https://example.org/a#news</link><title>News</title><pubDate>Sat, 03 Jan 2026 00:00:00 +0000</pubDate><description><![CDATA[<strong>Update</strong>]]></description></item>
 <item><link>https://example.org/a</link><title>Repeat</title></item><item><link>javascript:example</link><title>Unsafe</title></item></channel></rss>`,
		`<feed xmlns="http://www.w3.org/2005/Atom"><entry><link rel="self" href="/feed"/><link rel="alternate" href="/a"/><title>News</title><summary>Update</summary><published>2026-01-03T00:00:00Z</published></entry></feed>`,
	} {
		items, err := parse([]byte(feed), s, now)
		if err != nil || len(items) != 1 || items[0].URL != "https://example.org/a" || items[0].Description != "Update" || now.Sub(items[0].Published) != 24*time.Hour {
			t.Fatalf("%+v %v", items, err)
		}
	}
}
func TestStories(t *testing.T) {
	now := time.Now()
	makeArticle := func(name, title string) content.Item {
		return article(source{Name: name, Lane: "news"}, name, title, "", now)
	}
	title := "Tsunami warning issued for eastern county"
	for _, test := range []struct {
		name, title string
		credible    bool
	}{
		{"A", "Eastern county issues tsunami warning", false},
		{"B", title, false},
		{"B", "Eastern county issues tsunami warning", true},
	} {
		grouped := stories([]content.Item{makeArticle("A", title), makeArticle(test.name, test.title)}, now)
		if len(grouped) != 1 || grouped[0].Details["impact"] != true || grouped[0].Details["credible"] != test.credible {
			t.Fatalf("%+v", grouped)
		}
	}
}
func TestRSSRoundTrip(t *testing.T) {
	now := time.Now()
	articles := demo(now)
	rows, err := parse(rss(articles), source{FeedURL: "https://aster.chan179.com/api/v1/news/rss"}, now)
	if err != nil || len(rows) != len(articles) || rows[0].Title != articles[0].Title {
		t.Fatalf("roundtrip %v %v", rows, err)
	}
}
func TestEnvironment(t *testing.T) {
	if got := envTopics("Wildfire smoke and air quality", ""); len(got) != 2 || got[0] != "Climate and weather" || got[1] != "Pollution and water" {
		t.Fatalf("%v", got)
	}
	got, err := parse([]byte(`<rss><item><title>Space lab</title><link>/space</link></item><item><title>River pollution</title><link>/pollution</link></item></rss>`), source{FeedURL: "https://example.org/rss", Lane: "environment", TopicalOnly: true}, time.Now())
	if err != nil || len(got) != 1 || got[0].Title != "River pollution" {
		t.Fatal(got, err)
	}
}

func TestPublicFeedRetryPolicy(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want bool
	}{
		{nil, false}, {feedStatus(403), false}, {feedStatus(429), false},
		{feedStatus(502), true}, {feedStatus(503), true}, {feedStatus(504), true},
		{context.Canceled, false}, {&url.Error{Err: invalid}, false},
		{&url.Error{Err: context.DeadlineExceeded}, true},
	} {
		if got := retryableFeedError(tc.err); got != tc.want {
			t.Errorf("retry(%v) = %v", tc.err, got)
		}
	}
}
