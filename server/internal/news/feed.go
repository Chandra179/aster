package news

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Chandra179/aster/server/internal/content"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

// Limit outbound traffic, including redirected requests, to public web addresses.
// Validate the exact destination dialed to avoid a second DNS lookup.
var blocked = []netip.Prefix{
	netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("168.63.129.16/32"),
	netip.MustParsePrefix("2001::/23"), netip.MustParsePrefix("2002::/16"),
}

func allowed(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip) {
		return false
	}
	for _, prefix := range blocked {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}

var invalid = errors.New("unsupported feed address")

func validFeed(u *url.URL) bool {
	return u != nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && (u.Port() == "" || u.Port() == "443")
}

var client = &http.Client{
	Timeout: 20 * time.Second,
	CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if !validFeed(r.URL) || len(via) > 3 {
			return invalid
		}
		return nil
	},
	Transport: &http.Transport{
		MaxResponseHeaderBytes: 65536,
		IdleConnTimeout:        30 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil || port != "443" {
				return nil, invalid
			}
			ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			if err != nil {
				return nil, err
			}
			for _, ip := range ips {
				if !allowed(ip) {
					continue
				}
				c, e := (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if e == nil {
					return c, nil
				}
			}
			return nil, invalid
		},
	},
}

type validators struct{ ETag, Modified string }

type feedStatus int

func (s feedStatus) Error() string { return fmt.Sprintf("feed status %d", int(s)) }

func retryableFeedError(err error) bool {
	if errors.Is(err, invalid) || errors.Is(err, context.Canceled) {
		return false
	}
	var status feedStatus
	if errors.As(err, &status) {
		return status == 502 || status == 503 || status == 504
	}
	var network net.Error
	return errors.As(err, &network) && network.Timeout() || errors.Is(err, io.ErrUnexpectedEOF)
}

func fetch(ctx context.Context, s source, v validators) ([]content.Item, validators, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", s.FeedURL, nil)
	if err != nil || !validFeed(req.URL) {
		return nil, v, invalid
	}
	req.Header.Set("User-Agent", "Aster/1.0 (+https://aster.chan179.com)")
	if v.ETag != "" {
		req.Header.Set("If-None-Match", v.ETag)
	}
	if v.Modified != "" {
		req.Header.Set("If-Modified-Since", v.Modified)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, v, err
	}
	defer res.Body.Close()
	if res.StatusCode == 304 {
		return nil, v, nil
	}
	if res.StatusCode != 200 {
		return nil, v, feedStatus(res.StatusCode)
	}
	const maxBody = 2 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, maxBody+1))
	if err != nil || len(data) > maxBody {
		return nil, v, errors.New("invalid feed body")
	}
	items, err := parse(data, s, time.Now())
	return items, validators{res.Header.Get("ETag"), res.Header.Get("Last-Modified")}, err
}

// PrivateFeed never writes private items or their URLs into shared storage.
func PrivateFeed(ctx context.Context, rawURL string) ([]content.Item, error) {
	u, err := url.Parse(rawURL)
	if err != nil || len(rawURL) > 2048 || !validFeed(u) {
		return nil, invalid
	}
	items, _, err := fetch(ctx, source{FeedURL: rawURL, Name: u.Hostname(), Lane: "private"}, validators{})
	if err != nil {
		return nil, errors.New("feed unavailable")
	}
	return items, nil
}

type entry struct {
	Title string `xml:"title"`
	Links []struct {
		Rel  string `xml:"rel,attr"`
		Href string `xml:"href,attr"`
		Text string `xml:",chardata"`
	} `xml:"link"`
	Guid        string `xml:"guid"`
	Date        string `xml:"date"`
	Pub         string `xml:"pubDate"`
	Published   string `xml:"published"`
	Updated     string `xml:"updated"`
	Description string `xml:"description"`
	Summary     string `xml:"summary"`
	Content     string `xml:"content"`
}

func first(values ...string) string {
	for _, value := range values {
		if v := strings.TrimSpace(value); v != "" {
			return v
		}
	}
	return ""
}
func plain(raw string, n int) string {
	t := html.NewTokenizer(strings.NewReader(raw))
	var b strings.Builder
	for b.Len() < n*4 {
		kind := t.Next()
		if kind == html.ErrorToken {
			break
		}
		if kind == html.TextToken {
			b.Write(t.Text())
			b.WriteByte(' ')
		}
	}
	s := strings.Join(strings.Fields(b.String()), " ")
	if utf8.RuneCountInString(s) > n {
		return string([]rune(s)[:n]) + "…"
	}
	return s
}
func timestamp(raw string, now time.Time) time.Time {
	for _, layout := range []string{time.RFC3339, time.RFC1123Z, time.RFC1123, time.RFC822Z, "Mon, 2 Jan 2006 15:04:05 -0700", "2006-01-02"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t
		}
	}
	return now
}
func articleID(link string) string { return fmt.Sprintf("news:%x", sha256.Sum256([]byte(link))) }
func parse(data []byte, s source, now time.Time) ([]content.Item, error) {
	d := xml.NewDecoder(bytes.NewReader(data))
	d.CharsetReader = charset.NewReaderLabel
	base, err := url.Parse(s.FeedURL)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []content.Item
	for len(out) < 40 {
		tok, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		start, ok := tok.(xml.StartElement)
		if !ok || start.Name.Local != "item" && start.Name.Local != "entry" {
			continue
		}
		var e entry
		if err := d.DecodeElement(&e, &start); err != nil {
			return nil, err
		}
		link := e.Guid
		for _, l := range e.Links {
			if l.Rel == "" || l.Rel == "alternate" {
				link = first(l.Href, l.Text)
				break
			}
		}
		u, err := base.Parse(link)
		if link == "" || len(link) > 2048 || err != nil || u.Hostname() == "" || u.User != nil || u.Scheme != "http" && u.Scheme != "https" {
			continue
		}
		u.Fragment = ""
		link = u.String()
		title := plain(e.Title, 210)
		if title == "" || seen[link] {
			continue
		}
		seen[link] = true
		when := timestamp(first(e.Pub, e.Published, e.Date, e.Updated), now)
		if when.After(now.Add(10*time.Minute)) || when.Before(now.AddDate(0, 0, -30)) {
			continue
		}
		description := ""
		if !s.NoSummary {
			description = plain(first(e.Description, e.Summary, e.Content), 450)
		}
		item := article(s, link, title, description, when)
		if s.Lane == "environment" {
			tags := envTopics(title, description)
			if s.TopicalOnly && tags[0] == "Other" {
				continue
			}
			item.Topics = append(item.Topics, tags...)
		}
		out = append(out, item)
	}
	return out, nil
}

func rss(items []content.Item) []byte {
	type story struct {
		Title       string `xml:"title"`
		Link        string `xml:"link"`
		Description string `xml:"description"`
		Date        string `xml:"pubDate"`
	}
	feed := struct {
		XMLName     xml.Name `xml:"rss"`
		Version     string   `xml:"version,attr"`
		Title       string   `xml:"channel>title"`
		Link        string   `xml:"channel>link"`
		Description string   `xml:"channel>description"`
		Stories     []story  `xml:"channel>item"`
	}{Version: "2.0", Title: "Aster", Link: "https://aster.chan179.com/", Description: "Aster · Latest articles"}
	for _, it := range items[:min(50, len(items))] {
		feed.Stories = append(feed.Stories, story{it.Title, it.URL, it.Description, it.Published.UTC().Format(time.RFC1123Z)})
	}
	data, _ := xml.Marshal(feed)
	return append([]byte(xml.Header), data...)
}
