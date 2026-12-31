package providers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"

	books "github.com/Chandra179/aster/server/internal/books/catalog"
)

const maxResponseBytes = 16 << 20

func requestJSON(ctx context.Context, client *http.Client, endpoint string, values url.Values, userAgent string, target any) error {
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return fmt.Errorf("parse provider URL: %w", err)
	}
	query := parsed.Query()
	for key, list := range values {
		for _, value := range list {
			query.Add(key, value)
		}
	}
	parsed.RawQuery = query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return fmt.Errorf("create provider request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	if userAgent != "" {
		request.Header.Set("User-Agent", userAgent)
	}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("request %s: %w", parsed.Host, err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
		return fmt.Errorf("%s returned HTTP %d", parsed.Host, response.StatusCode)
	}
	decoder := json.NewDecoder(io.LimitReader(response.Body, maxResponseBytes))
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("decode %s response: %w", parsed.Host, err)
	}
	return nil
}

func queryTerms(request books.SearchRequest) []string {
	terms := make([]string, 0, len(request.Topics)+1)
	seen := map[string]struct{}{}
	for _, term := range request.Topics {
		term = strings.TrimSpace(term)
		if term != "" {
			key := strings.ToLower(term)
			if _, ok := seen[key]; !ok {
				seen[key] = struct{}{}
				terms = append(terms, term)
			}
		}
	}
	return terms
}

func parseYear(value any) *int {
	var parsed int
	switch v := value.(type) {
	case int:
		parsed = v
	case int64:
		parsed = int(v)
	case float64:
		parsed = int(v)
	case json.Number:
		n, err := v.Int64()
		if err != nil {
			return nil
		}
		parsed = int(n)
	case string:
		v = strings.TrimSpace(v)
		var year strings.Builder
		for i, r := range v {
			if i == 0 && (r == '+' || r == '-') {
				year.WriteRune(r)
				continue
			}
			if r < '0' || r > '9' {
				break
			}
			year.WriteRune(r)
			if year.Len() >= 5 {
				break
			}
		}
		n, err := strconv.Atoi(year.String())
		if err != nil {
			return nil
		}
		parsed = n
	default:
		return nil
	}
	if parsed < -3000 || parsed > 3000 {
		return nil
	}
	return &parsed
}

func stringValues(value any) []string {
	values := make([]string, 0)
	switch v := value.(type) {
	case string:
		if strings.TrimSpace(v) != "" {
			values = append(values, strings.TrimSpace(v))
		}
	case []string:
		for _, item := range v {
			if strings.TrimSpace(item) != "" {
				values = append(values, strings.TrimSpace(item))
			}
		}
	case []any:
		for _, item := range v {
			switch item := item.(type) {
			case string:
				if strings.TrimSpace(item) != "" {
					values = append(values, strings.TrimSpace(item))
				}
			case map[string]any:
				for _, key := range []string{"name", "value", "label"} {
					if name, ok := item[key].(string); ok && strings.TrimSpace(name) != "" {
						values = append(values, strings.TrimSpace(name))
						break
					}
				}
			}
		}
	}
	return values
}

func number(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case json.Number:
		n, err := v.Float64()
		return n, err == nil
	case string:
		n, err := strconv.ParseFloat(v, 64)
		return n, err == nil
	default:
		return 0, false
	}
}

func withLimit(request books.SearchRequest, max int) int {
	limit := request.Limit * 3
	if limit < 30 {
		limit = 30
	}
	if limit > max {
		limit = max
	}
	return limit
}

// defaultClient returns the client for provider API calls. It carries no
// client-level Timeout: http.Client.Timeout covers reading the response body,
// so it would silently cap the per-provider context deadlines configured in
// providers.search_timeouts_in_second. Every search call runs under such a
// deadline already; long downloads (the Gutenberg catalog feed) use their own
// client.
func defaultClient(client *http.Client) *http.Client {
	if client != nil {
		return client
	}
	return &http.Client{}
}

// termConcurrency bounds the per-topic upstream fan-out inside one provider
// call; topics beyond the bound queue behind an in-flight one.
const termConcurrency = 4

// searchTerms runs one upstream query per term, up to termConcurrency at a
// time, and returns per-term results and errors in term order. A failing term
// does not abort the others: its error is collected so callers can serve the
// results that did succeed instead of dropping the provider entirely.
func searchTerms(ctx context.Context, terms []string, search func(context.Context, string) ([]books.Book, error)) ([][]books.Book, []error) {
	bookResults := make([][]books.Book, len(terms))
	errResults := make([]error, len(terms))
	workers := termConcurrency
	if workers > len(terms) {
		workers = len(terms)
	}
	indices := make(chan int)
	var wg sync.WaitGroup
	for worker := 0; worker < workers; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for index := range indices {
				bookResults[index], errResults[index] = search(ctx, terms[index])
			}
		}()
	}
	for index := range terms {
		indices <- index
	}
	close(indices)
	wg.Wait()
	return bookResults, errResults
}

// termFailure summarizes per-term errors: nil when every term succeeded, the
// single error when one failed, and a count-carrying joined error otherwise.
func termFailure(errs []error) error {
	failed := make([]error, 0, len(errs))
	for _, err := range errs {
		if err != nil {
			failed = append(failed, err)
		}
	}
	switch len(failed) {
	case 0:
		return nil
	case 1:
		return failed[0]
	default:
		return fmt.Errorf("%d topic requests failed: %w", len(failed), errors.Join(failed...))
	}
}

func addUnique(values []string, value string) []string {
	value = strings.TrimSpace(value)
	if value == "" {
		return values
	}
	for _, current := range values {
		if strings.EqualFold(current, value) {
			return values
		}
	}
	return append(values, value)
}

func firstString(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func safeNextURL(base, next string) string {
	baseURL, baseErr := url.Parse(base)
	nextURL, nextErr := url.Parse(next)
	if baseErr != nil || nextErr != nil || next == "" {
		return ""
	}
	if !nextURL.IsAbs() {
		nextURL = baseURL.ResolveReference(nextURL)
	}
	if (nextURL.Scheme != "http" && nextURL.Scheme != "https") || !strings.EqualFold(nextURL.Host, baseURL.Host) {
		return ""
	}
	return nextURL.String()
}

func escapeQuery(value string) string {
	return strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(strings.TrimSpace(value))
}

// gutendexLanguage normalizes any accepted language spelling to its
// two-letter code by delegating to the shared canonical map in books.
func gutendexLanguage(value string) string {
	if code := books.CanonicalLanguageCode(value); len(code) == 2 {
		return code
	}
	return strings.ToLower(strings.TrimSpace(value))
}

func locLanguage(value string) string {
	code := gutendexLanguage(value)
	for _, pair := range [][2]string{{"en", "English"}, {"fr", "French"}, {"de", "German"}, {"es", "Spanish"}, {"it", "Italian"}, {"pt", "Portuguese"}} {
		if code == pair[0] {
			return pair[1]
		}
	}
	return strings.TrimSpace(value)
}

// marcLanguage maps any accepted language spelling to the three-letter MARC
// code that Open Library and Internet Archive filter on.
func marcLanguage(value string) string {
	switch gutendexLanguage(value) {
	case "en":
		return "eng"
	case "fr":
		return "fre"
	case "de":
		return "ger"
	case "es":
		return "spa"
	case "it":
		return "ita"
	case "pt":
		return "por"
	}
	return strings.TrimSpace(value)
}

// wikidataLanguage maps any accepted language spelling to the Wikidata item
// used for "language of work" (P407). Unknown spellings return "" so callers
// skip the upstream filter instead of sending a nonsense value.
func wikidataLanguage(value string) string {
	switch gutendexLanguage(value) {
	case "en":
		return "Q1860"
	case "fr":
		return "Q150"
	case "de":
		return "Q188"
	case "es":
		return "Q1321"
	case "it":
		return "Q652"
	case "pt":
		return "Q5146"
	}
	return ""
}

func stringValue(value any) string {
	switch v := value.(type) {
	case string:
		return strings.TrimSpace(v)
	case json.Number:
		return v.String()
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case int:
		return strconv.Itoa(v)
	default:
		return ""
	}
}

type bookAccumulator struct {
	items []books.Book
	seen  map[string]int
}

func (a *bookAccumulator) add(book books.Book) bool {
	if a.seen == nil {
		a.seen = make(map[string]int)
	}
	key := strings.ToLower(book.Source.Provider + ":" + book.Source.ID)
	if book.Source.ID == "" {
		key = strings.ToLower(book.Title + ":" + strings.Join(book.Authors, ":"))
	}
	if index, ok := a.seen[key]; ok {
		current := &a.items[index]
		current.Authors = mergeStrings(current.Authors, book.Authors)
		current.Subjects = mergeStrings(current.Subjects, book.Subjects)
		current.Genres = mergeStrings(current.Genres, book.Genres)
		current.Languages = mergeStrings(current.Languages, book.Languages)
		current.ISBNs = mergeStrings(current.ISBNs, book.ISBNs)
		current.AccessURLs = mergeStrings(current.AccessURLs, book.AccessURLs)
		if current.Description == "" {
			current.Description = book.Description
		}
		if current.Year == nil {
			current.Year = book.Year
			current.YearKind = book.YearKind
		}
		if current.Popularity == nil {
			current.Popularity = book.Popularity
		}
		if current.Rating == nil {
			current.Rating = book.Rating
		}
		return false
	}
	a.seen[key] = len(a.items)
	a.items = append(a.items, book)
	return true
}

func (a *bookAccumulator) all() []books.Book { return a.items }

func mergeStrings(left, right []string) []string {
	for _, value := range right {
		left = addUnique(left, value)
	}
	return left
}
