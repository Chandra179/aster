package providers

import (
	"context"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"io"
	"net/http"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	books "github.com/Chandra179/aster/server/internal/books/catalog"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) { return f(request) }

func fakeClient(t *testing.T, handler func(*http.Request) string) *http.Client {
	t.Helper()
	return &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		body := handler(request)
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
	})}
}

func responseClient(handler func(*http.Request) *http.Response) *http.Client {
	return &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) { return handler(request), nil })}
}

func jsonResponse(request *http.Request, value string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(strings.NewReader(value)), Request: request}
}

func providerRequest() books.SearchRequest {
	return books.SearchRequest{Topics: []string{"biology"}, Genre: "non-fiction", Limit: 10}
}

func TestOpenLibrarySearchMapsWorkAndRating(t *testing.T) {
	client := fakeClient(t, func(r *http.Request) string {
		if r.URL.Path != "/search.json" || r.URL.Query().Get("subject") != "biology" {
			t.Errorf("unexpected request: %s", r.URL.String())
		}
		return `{"docs":[{"key":"/works/OL1W","title":"Biology","author_name":["Ada Author"],"first_publish_year":1910,"subject":["Biology","Non-Fiction"],"isbn":["9780123456789"],"ratings_average":4.4,"ratings_count":21,"cover_i":123}]}`
	})
	provider := newOpenLibraryProvider(client, "https://openlibrary.test", "")
	results, err := provider.Search(context.Background(), providerRequest())
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0].Rating == nil || results[0].Rating.Count != 21 || results[0].Year == nil || *results[0].Year != 1910 {
		t.Fatalf("unexpected result: %#v", results)
	}
}

func TestGutendexSearchMapsTopicsAndDownloads(t *testing.T) {
	client := fakeClient(t, func(r *http.Request) string {
		if r.URL.Query().Get("topic") != "biology" {
			t.Errorf("topic = %q", r.URL.Query().Get("topic"))
		}
		return `{"next":null,"results":[{"id":42,"title":"Biology","authors":[{"name":"Ada Author"}],"subjects":["Biology","Non-Fiction"],"bookshelves":["Science"],"languages":["en"],"download_count":900,"formats":{"text/plain":"https://example.test/book.txt"}}]}`
	})
	provider := newGutendexProvider(client, "https://gutendex.test/books")
	results, err := provider.Search(context.Background(), providerRequest())
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0].Popularity == nil || results[0].Popularity.Value != 900 || len(results[0].AccessURLs) != 1 {
		t.Fatalf("unexpected result: %#v", results)
	}
}

func TestGutendexSearchesEveryTopic(t *testing.T) {
	items := make([]string, 0, 30)
	for i := 0; i < 30; i++ {
		items = append(items, fmt.Sprintf(`{"id":%d,"title":"Book %d","authors":[{"name":"Ada Author"}]}`, i, i))
	}
	body := `{"next":null,"results":[` + strings.Join(items, ",") + `]}`
	var mu sync.Mutex
	var topics []string
	client := fakeClient(t, func(r *http.Request) string {
		mu.Lock()
		topics = append(topics, r.URL.Query().Get("topic"))
		mu.Unlock()
		return body
	})
	provider := newGutendexProvider(client, "https://gutendex.test/books")
	request := providerRequest()
	request.Topics = []string{"biology", "history"}
	results, err := provider.Search(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	collected := append([]string(nil), topics...)
	mu.Unlock()
	sort.Strings(collected)
	if len(collected) != 2 || collected[0] != "biology" || collected[1] != "history" {
		t.Fatalf("upstream topics = %v, want one request per topic", collected)
	}
	if len(results) != 30 {
		t.Fatalf("results = %d, want 30", len(results))
	}
}

func TestGutendexSearchesTopicsConcurrently(t *testing.T) {
	secondStarted := make(chan struct{})
	client := fakeClient(t, func(r *http.Request) string {
		if r.URL.Query().Get("topic") == "history" {
			close(secondStarted)
			return `{"next":null,"results":[]}`
		}
		select {
		case <-secondStarted:
		case <-time.After(2 * time.Second):
			t.Error("second topic did not start before the first finished; per-topic requests look sequential")
		}
		return `{"next":null,"results":[]}`
	})
	provider := newGutendexProvider(client, "https://gutendex.test/books")
	request := providerRequest()
	request.Topics = []string{"biology", "history"}
	if _, err := provider.Search(context.Background(), request); err != nil {
		t.Fatal(err)
	}
}

func TestGutendexKeepsPartialResultsWhenOneTopicFails(t *testing.T) {
	client := responseClient(func(request *http.Request) *http.Response {
		if request.URL.Query().Get("topic") == "history" {
			return &http.Response{StatusCode: http.StatusInternalServerError, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("{}")), Request: request}
		}
		return jsonResponse(request, `{"next":null,"results":[{"id":42,"title":"Biology","authors":[{"name":"Ada Author"}]}]}`)
	})
	provider := newGutendexProvider(client, "https://gutendex.test/books")
	request := providerRequest()
	request.Topics = []string{"biology", "history"}
	results, err := provider.Search(context.Background(), request)
	if err == nil {
		t.Fatal("Search() returned nil error when a topic request failed")
	}
	if len(results) != 1 || results[0].Title != "Biology" {
		t.Fatalf("results = %#v, want the successful topic's books alongside the error", results)
	}
}

func TestDOABSearchMapsMetadata(t *testing.T) {
	client := fakeClient(t, func(r *http.Request) string {
		if !strings.Contains(r.URL.Query().Get("query"), "biology") || r.URL.Query().Get("page") != "0" || r.URL.Query().Get("size") == "" {
			t.Errorf("unexpected query: %s", r.URL.String())
		}
		return `{"_embedded":{"searchResult":{"_embedded":{"objects":[{"_embedded":{"indexableObject":{"uuid":"uuid-1","handle":"20.500.12071/123","name":"Open Biology","metadata":{"dc.title":[{"value":"Open Biology"}],"dc.contributor.author":[{"value":"Ada Author"}],"dc.subject":[{"value":"Biology"}],"dc.date.issued":[{"value":"2020"}],"dc.language.iso":[{"value":"en"}],"dc.rights.uri":[{"value":"https://creativecommons.org/licenses/by/4.0/"}],"dc.identifier.uri":[{"value":"https://directory.doabooks.org/handle/20.500.12071/123"}]}}}}]}}}}`
	})
	provider := newDOABProvider(client, "https://doab.test/rest/api/discover/search/objects")
	results, err := provider.Search(context.Background(), providerRequest())
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0].Title != "Open Biology" || results[0].License == "" || results[0].Year == nil {
		t.Fatalf("unexpected result: %#v", results)
	}
	if results[0].URL != "https://directory.doabooks.org/handle/20.500.12071/123" {
		t.Fatalf("unexpected URL: %s", results[0].URL)
	}
}

func TestInternetArchiveSearchMapsNativeMetrics(t *testing.T) {
	client := fakeClient(t, func(r *http.Request) string {
		if !strings.Contains(r.URL.Query().Get("q"), "biology") {
			t.Errorf("q = %q", r.URL.Query().Get("q"))
		}
		return `{"response":{"docs":[{"identifier":"ia-1","title":"Biology","creator":["Ada Author"],"year":"1990","subject":["Biology","Non-Fiction"],"language":["eng"],"downloads":120,"avg_rating":4.2,"num_reviews":9}]}}`
	})
	provider := newInternetArchiveProvider(client, "https://archive.test/advancedsearch.php")
	results, err := provider.Search(context.Background(), providerRequest())
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0].Popularity == nil || results[0].Popularity.Value != 120 || results[0].Rating == nil {
		t.Fatalf("unexpected result: %#v", results)
	}
}

func TestLibraryOfCongressSearchMapsBookRecord(t *testing.T) {
	client := fakeClient(t, func(r *http.Request) string {
		if r.URL.Query().Get("fo") != "json" || !strings.Contains(r.URL.Query().Get("q"), "biology") {
			t.Errorf("unexpected query: %s", r.URL.String())
		}
		return `{"results":[{"id":"https://www.loc.gov/item/123/","title":"Biology","contributor":["Ada Author"],"date":"2001","subject":["Biology","Non-Fiction"],"language":["English"],"image_url":"https://example.test/cover.jpg"}]}`
	})
	provider := newLibraryOfCongressProvider(client, "https://loc.test/books/")
	results, err := provider.Search(context.Background(), providerRequest())
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0].Title != "Biology" || results[0].Year == nil || *results[0].Year != 2001 {
		t.Fatalf("unexpected result: %#v", results)
	}
}

func TestWikidataSearchMapsEntities(t *testing.T) {
	client := fakeClient(t, func(r *http.Request) string {
		query := r.URL.Query()
		switch query.Get("action") {
		case "query":
			if !strings.Contains(query.Get("srsearch"), "biology") || !strings.Contains(query.Get("srsearch"), "haswbstatement:P31=Q571") {
				t.Errorf("unexpected srsearch: %q", query.Get("srsearch"))
			}
			return `{"query":{"search":[{"title":"Q1"}]}}`
		case "wbgetentities":
			if query.Get("props") == "labels|claims" {
				return `{"entities":{"Q1":{"id":"Q1","labels":{"en":{"value":"Biology","language":"en"}},"claims":{"P577":[{"mainsnak":{"datavalue":{"value":{"time":"+2001-01-01T00:00:00Z","precision":9}}}}],"P50":[{"mainsnak":{"datavalue":{"value":{"entity-type":"item","numeric-id":42,"id":"Q42"}}}}],"P921":[{"mainsnak":{"datavalue":{"value":{"id":"Q111"}}}}],"P212":[{"mainsnak":{"datavalue":{"value":"9780123456789"}}}]}}}}`
			}
			if !strings.Contains(query.Get("ids"), "Q42") || !strings.Contains(query.Get("ids"), "Q111") {
				t.Errorf("unexpected label ids: %q", query.Get("ids"))
			}
			return `{"entities":{"Q42":{"id":"Q42","labels":{"en":{"value":"Ada Author","language":"en"}}},"Q111":{"id":"Q111","labels":{"en":{"value":"Biology","language":"en"}}}}}`
		}
		t.Errorf("unexpected action: %s", r.URL.String())
		return "{}"
	})
	provider := newWikidataProvider(client, "https://wikidata.test/w/api.php")
	results, err := provider.Search(context.Background(), providerRequest())
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0].Title != "Biology" || results[0].Year == nil || *results[0].Year != 2001 {
		t.Fatalf("unexpected result: %#v", results)
	}
	book := results[0]
	if len(book.Authors) != 1 || book.Authors[0] != "Ada Author" || len(book.Subjects) != 1 || book.Subjects[0] != "Biology" || len(book.ISBNs) != 1 {
		t.Fatalf("unexpected metadata: %#v", book)
	}
	if book.Source.Provider != "wikidata" || book.URL != "https://www.wikidata.org/wiki/Q1" {
		t.Fatalf("unexpected source: %#v", book.Source)
	}
}

func TestDefaultProviderClientHasNoTimeoutCap(t *testing.T) {
	client := defaultClient(nil)
	if client.Timeout != 0 {
		t.Fatalf("default client timeout = %v, want 0; per-provider context deadlines must govern instead", client.Timeout)
	}
}

func TestProjectGutenbergFeedClientDefaultsToLongTimeout(t *testing.T) {
	provider := newProjectGutenbergProvider(nil, nil, "https://gutenberg.test/catalog.csv.gz")
	if provider.feedClient == nil || provider.feedClient.Timeout != gutenbergFeedTimeout {
		t.Fatalf("feed client timeout = %v, want %v (the catalog download must not share the search budgets)", provider.feedClient, gutenbergFeedTimeout)
	}
}

func TestDefaultProviderSetAdvertisesSevenSources(t *testing.T) {
	deps := NewDependencies(&DependenciesConfig{DB: new(pgxpool.Pool)})
	if got := len(deps.All()); got != 7 {
		t.Fatalf("provider count = %d, want 7", got)
	}
	want := map[string]bool{"open_library": true, "doab": true, "gutendex": true, "internet_archive": true, "library_of_congress": true, "project_gutenberg": true, "wikidata": true}
	for _, provider := range deps.All() {
		delete(want, provider.Capabilities().ID)
	}
	if len(want) != 0 {
		t.Fatalf("providers not registered: %v", want)
	}
}

func TestLanguageFilterReachesUpstream(t *testing.T) {
	t.Parallel()

	t.Run("open library", func(t *testing.T) {
		client := fakeClient(t, func(r *http.Request) string {
			if got := r.URL.Query().Get("language"); got != "fre" {
				t.Errorf("language param = %q, want fre", got)
			}
			return `{"docs":[]}`
		})
		provider := newOpenLibraryProvider(client, "https://openlibrary.test", "")
		request := providerRequest()
		request.Language = "fr"
		if _, err := provider.Search(context.Background(), request); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("internet archive", func(t *testing.T) {
		provider := newInternetArchiveProvider(responseClient(func(r *http.Request) *http.Response {
			if q := r.URL.Query().Get("q"); !strings.Contains(q, "language:(fre)") {
				t.Errorf("q = %q, want a language:(fre) clause", q)
			}
			return jsonResponse(r, `{"response":{"docs":[]}}`)
		}), "https://archive.test/advancedsearch.php")
		request := providerRequest()
		request.Language = "fr"
		if _, err := provider.Search(context.Background(), request); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("wikidata", func(t *testing.T) {
		client := fakeClient(t, func(r *http.Request) string {
			if q := r.URL.Query().Get("srsearch"); !strings.Contains(q, "haswbstatement:P407=Q150") {
				t.Errorf("srsearch = %q, want a P407=Q150 constraint", q)
			}
			return `{"query":{"search":[]}}`
		})
		provider := newWikidataProvider(client, "https://wikidata.test/w/api.php")
		request := providerRequest()
		request.Language = "fr"
		if _, err := provider.Search(context.Background(), request); err != nil {
			t.Fatal(err)
		}
	})
}

func TestCatalogRows(t *testing.T) {
	rows, err := catalogRows(strings.NewReader("Text#,Type,Issued,Title,Language,Authors,Subjects,Bookshelves,Downloads\n123,Text,1899-01-01,Science and Life,en,Ada Author,Science; Biology,Science,42\n"))
	if err != nil {
		t.Fatal(err)
	}
	if !rows.Next() {
		t.Fatalf("missing row: %v", rows.Err())
	}
	fields, err := rows.Values()
	if err != nil || fields[0] != "123" || fields[3] != "Science\x1fBiology" || *fields[6].(*int) != 1899 || fields[7] != int64(42) {
		t.Fatalf("unexpected import: %#v %v", fields, err)
	}
	if rows.Next() || rows.Err() != nil {
		t.Fatalf("unexpected CSV tail: %v", rows.Err())
	}
	if _, err := catalogRows(strings.NewReader("Text#,Type\n")); err == nil {
		t.Fatal("missing title must reject import")
	}
}

func TestCatalogMultipleLanguagesAndBrokenTail(t *testing.T) {
	rows, err := catalogRows(strings.NewReader("Text#,Title,Language\n1,Book,\"en, fr\"\n2,\"unterminated"))
	if err != nil || !rows.Next() {
		t.Fatalf("missing valid prefix: %v", err)
	}
	values, err := rows.Values()
	if err != nil || values[5] != "en\x1ffr" {
		t.Fatalf("languages: %v %v", values, err)
	}
	if rows.Next() || rows.Err() == nil {
		t.Fatal("broken catalog must abort COPY")
	}
}

func TestDownloadSamplePreservesCompletedPages(t *testing.T) {
	client := fakeClient(t, func(r *http.Request) string {
		if r.URL.Query().Has("sort") {
			t.Error("unexpected sort override")
		}
		if r.URL.Query().Has("page") {
			return "invalid"
		}
		return `{"next":"/books/?page=2","results":[{"id":42,"download_count":50}]}`
	})
	ids, counts, err := newGutendexProvider(client, "https://gutendex.test/books/").sampleDownloads(context.Background())
	if err == nil || len(ids) != 1 || ids[0] != "42" || counts[0] != 50 {
		t.Fatalf("sample %v %v %v", ids, counts, err)
	}
}
