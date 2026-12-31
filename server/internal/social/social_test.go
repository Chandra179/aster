package social

import (
	"testing"
	"time"
)

func TestOriginals(t *testing.T) {
	now := time.Now()
	var p post
	p.Author.DID = "did:plc:abc"
	p.Author.Handle = "example.bsky.social"
	p.Record.Type = "app.bsky.feed.post"
	p.URI = "at://did:plc:abc/app.bsky.feed.post/key"
	p.Record.CreatedAt = now
	p.Record.Text = "Example"
	if it, ok := convert(p, "global", "example", now); !ok || it.URL != "https://bsky.app/profile/did:plc:abc/post/key" {
		t.Fatal("valid post rejected")
	}
	p.Record.Reply = struct{}{}
	if _, ok := convert(p, "global", "example", now); ok {
		t.Fatal("reply accepted")
	}
	p.Record.Reply = nil
	p.Author.Labels = append(p.Author.Labels, nil)
	if _, ok := convert(p, "global", "example", now); ok {
		t.Fatal("labeled author accepted")
	}
	p.Author.Labels = nil
	p.Record.Labels.Values = append(p.Record.Labels.Values, nil)
	if _, ok := convert(p, "global", "example", now); ok {
		t.Fatal("self-labeled record accepted")
	}
	p.Record.Labels.Values = nil
	p.Author.DID = "did:plc:other"
	if _, ok := convert(p, "global", "example", now); ok {
		t.Fatal("mismatched author accepted")
	}
}
func TestTrendingRequiresDistinctPostsAndAccounts(t *testing.T) {
	now := time.Now()
	for _, mode := range []string{"distinct", "same author", "same text", "old"} {
		items := demo(now)
		switch mode {
		case "same author":
			items[3].Details["did"] = items[1].Details["did"]
		case "same text":
			items[3].Description = items[1].Description
		case "old":
			items[3].Published = now.Add(-61 * time.Minute)
		}
		got := discussions(items, now, map[string]bool{"Go": true})
		if len(got) != 3 || (got[1].Score > 0) != (mode == "distinct") {
			t.Errorf("%s: %+v", mode, got)
		}
	}
}
func TestClassification(t *testing.T) {
	regions := New(nil).(*service).regions
	for _, tc := range []struct{ text, lang, want string }{{"Flooding in Jakarta.", "en", "id"}, {"Jakartan", "en", "global"}, {"New post", "fr", ""}, {"Banjir Jakarta", "id", "id"}} {
		if got := classify(regions, tc.text, []string{tc.lang}); got != tc.want {
			t.Errorf("%s: %s", tc.text, got)
		}
	}
}

func TestExternal(t *testing.T) {
	var p post
	p.Record.Text = "See https://example.org/page?utm_source=feed&id=3#comment"
	if link, _ := preview(p); link != "https://example.org/page?id=3" {
		t.Fatal(link)
	}
	p.Record.Text += " and https://example.org/blog"
	if link, _ := preview(p); link != "" {
		t.Fatal("ambiguous preview")
	}
	p.Embed.External.URI = "https://Example.org/news"
	p.Embed.External.Title = "News"
	if link, title := preview(p); link != "https://example.org/news" || title != "News" {
		t.Fatal(link, title)
	}
	for _, s := range []string{"javascript:alert(1)", "https://example@example.org", "https://bsky.app/profile/author", "/relative"} {
		if canonical(s) != "" {
			t.Fatal(s)
		}
	}
}
func TestLiveSearchPolicy(t *testing.T) {
	for _, raw := range []string{"a", "words AND terms", "from:bsky.social", "ab\nc", "a b c d e f g h i", "https://example.org"} {
		if validQuery(raw) {
			t.Fatal(raw)
		}
	}
	if !validQuery("Jakarta banjir") {
		t.Fatal("plain text rejected")
	}
	s := service{}
	now := time.Now()
	for range 30 {
		if !s.allowLive(now) {
			t.Fatal("budget too low")
		}
	}
	if s.allowLive(now) || !s.allowLive(now.Add(time.Minute)) {
		t.Fatal("rate limit")
	}
}
func TestSampleCoverage(t *testing.T) {
	now := time.Now()
	var samples []time.Time
	for i := 7; i >= 0; i-- {
		samples = append(samples, now.Add(-time.Duration(15*i+5)*time.Minute))
	}
	if !covered(samples, now) || covered(samples[2:], now) {
		t.Fatal("missing early samples")
	}
	items := demo(now)
	got := discussions(items, now, nil)
	if got[1].Score > 0 || got[1].Details["covered"] != false {
		t.Fatal("unsupported growth claim")
	}
	if !related(terms("Jakarta banjir kereta"), terms("Flood Jakarta train")) || related(terms("Jakarta banjir kereta"), terms("Jakarta economy expands")) {
		t.Fatal("topic grouping")
	}
}
