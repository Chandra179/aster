package providers

import (
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/csv"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	books "github.com/Chandra179/aster/server/internal/books/catalog"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// gutenbergFeedTimeout bounds the daily catalog download. The feed is a large
// gzipped CSV streamed over possibly slow links, so it cannot run inside the
// short per-search budgets; it gets a dedicated HTTP client for the same
// reason.
const gutenbergFeedTimeout = 10 * time.Minute

// projectGutenbergProvider searches a daily PostgreSQL mirror.
type projectGutenbergProvider struct {
	db         *pgxpool.Pool
	feedClient *http.Client
	feedURL    string
}

func newProjectGutenbergProvider(db *pgxpool.Pool, feedClient *http.Client, feedURL string) *projectGutenbergProvider {
	if feedClient == nil {
		feedClient = &http.Client{Timeout: gutenbergFeedTimeout}
	}
	return &projectGutenbergProvider{db: db, feedClient: feedClient, feedURL: feedURL}
}

func (p *projectGutenbergProvider) Capabilities() books.ProviderCapability {
	return books.ProviderCapability{ID: "project_gutenberg", Name: "Project Gutenberg", Filters: []string{books.FilterTopics, books.FilterGenre, books.FilterYear, books.FilterLanguage, books.FilterPopularity}, PopularityMetric: "downloads", Notes: []string{"Year is the Project Gutenberg release year, not the original print publication year."}}
}

func (p *projectGutenbergProvider) Search(ctx context.Context, request books.SearchRequest) ([]books.Book, error) {
	terms := queryTerms(request)
	if len(terms) == 0 {
		if strings.EqualFold(strings.ReplaceAll(request.Genre, "-", " "), "non fiction") {
			terms = append([]string(nil), books.DefaultGenreTopics...)
		} else if strings.TrimSpace(request.Genre) != "" {
			terms = []string{request.Genre}
		}
	}
	query := `WITH latest AS (
   SELECT max(observed) AS day FROM books.popularity WHERE observed >= (now() AT TIME ZONE 'UTC')::date-1
  )
  SELECT c.id,title,authors,subjects,bookshelves,languages,issued_year,
         coalesce(today.downloads,nullif(c.downloads,0)) as downloads, today.downloads - prior.downloads AS change
  FROM books.catalog c CROSS JOIN latest
  LEFT JOIN books.popularity today ON today.id=c.id AND today.observed=latest.day
  LEFT JOIN books.popularity prior ON prior.id=c.id AND prior.observed=latest.day-1`
	var clauses []string
	var args []any
	add := func(value any) string { args = append(args, value); return "$" + strconv.Itoa(len(args)) }
	var matches []string
	for _, term := range terms {
		matches = append(matches, "terms @@ plainto_tsquery('simple',"+add(term)+")")
	}
	if len(matches) > 0 {
		clauses = append(clauses, "("+strings.Join(matches, " OR ")+")")
	}
	if request.MinYear != nil {
		clauses = append(clauses, "issued_year >= "+add(*request.MinYear))
	}
	if request.MaxYear != nil {
		clauses = append(clauses, "issued_year <= "+add(*request.MaxYear))
	}
	if request.Language != "" {
		clauses = append(clauses, add(books.CanonicalLanguageCode(request.Language))+" = ANY(string_to_array(lower(languages), chr(31)))")
	}
	if len(clauses) > 0 {
		query += " WHERE " + strings.Join(clauses, " AND ")
	}
	query += " ORDER BY change DESC NULLS LAST, downloads DESC NULLS LAST, title, c.id LIMIT " + add(withLimit(request, 200))
	rows, err := p.db.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("query Project Gutenberg catalog: %w", err)
	}
	defer rows.Close()
	result := make([]books.Book, 0)
	for rows.Next() {
		var id, title, authors, subjects, bookshelves, languages string
		var year sql.NullInt64
		var downloads, change sql.NullInt64
		if err := rows.Scan(&id, &title, &authors, &subjects, &bookshelves, &languages, &year, &downloads, &change); err != nil {
			return nil, err
		}
		book := books.Book{ID: id, Title: title, Authors: splitList(authors), Subjects: append(splitList(subjects), splitList(bookshelves)...), Languages: splitList(strings.ReplaceAll(languages, ",", ";")), URL: "https://www.gutenberg.org/ebooks/" + url.PathEscape(id), YearKind: "gutenberg_release_year"}
		book.DownloadChange = change.Int64
		book.Genres = append([]string(nil), book.Subjects...)
		if year.Valid {
			parsed := int(year.Int64)
			book.Year = &parsed
		}
		if downloads.Valid && downloads.Int64 >= 0 {
			book.Popularity = &books.Metric{Value: float64(downloads.Int64), Metric: "downloads"}
		}
		book.Source = books.BookSource{Provider: "project_gutenberg", ID: id, URL: book.URL}
		result = append(result, book)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

func (p *projectGutenbergProvider) refreshIfNeeded(ctx context.Context) error {
	var current bool
	if err := p.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM books.sync WHERE synced_at > now() - interval '24 hours')`).Scan(&current); err != nil || current {
		return err
	}
	return p.refresh(ctx)
}

func (p *projectGutenbergProvider) refresh(ctx context.Context) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, p.feedURL, nil)
	if err != nil {
		return err
	}
	request.Header.Set("Accept", "text/csv, application/gzip, application/octet-stream")
	request.Header.Set("Accept-Encoding", "identity")
	request.Header.Set("User-Agent", "AsterBookDiscovery/1.0")
	response, err := p.feedClient.Do(request)
	if err != nil {
		return fmt.Errorf("request Project Gutenberg catalog: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("Project Gutenberg catalog returned HTTP %d", response.StatusCode)
	}
	var reader io.Reader = response.Body
	if strings.HasSuffix(strings.ToLower(p.feedURL), ".gz") {
		gz, err := gzip.NewReader(response.Body)
		if err != nil {
			return fmt.Errorf("open Project Gutenberg catalog gzip: %w", err)
		}
		defer gz.Close()
		reader = gz
	}
	rows, err := catalogRows(reader)
	if err != nil {
		return err
	}
	tx, err := p.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `CREATE TEMP TABLE book_import ON COMMIT DROP AS SELECT id,title,authors,subjects,bookshelves,languages,issued_year,downloads FROM books.catalog WITH NO DATA`); err != nil {
		return err
	}
	count, err := tx.CopyFrom(ctx, pgx.Identifier{"book_import"}, []string{"id", "title", "authors", "subjects", "bookshelves", "languages", "issued_year", "downloads"}, rows)
	if err != nil {
		return fmt.Errorf("import Project Gutenberg catalog: %w", err)
	}
	if count == 0 {
		return fmt.Errorf("Project Gutenberg catalog contained no books")
	}
	// Replace only changed rows, keeping the previous catalog visible until commit.
	_, err = tx.Exec(ctx, `
        INSERT INTO books.catalog AS c(id,title,authors,subjects,bookshelves,languages,issued_year,downloads)
        SELECT id,title,authors,subjects,bookshelves,languages,issued_year,downloads FROM book_import
        ON CONFLICT (id) DO UPDATE SET
        (title,authors,subjects,bookshelves,languages,issued_year,downloads) =
        (excluded.title,excluded.authors,excluded.subjects,excluded.bookshelves,excluded.languages,excluded.issued_year,excluded.downloads)
        WHERE (c.title,c.authors,c.subjects,c.bookshelves,c.languages,c.issued_year,c.downloads) IS DISTINCT FROM
        (excluded.title,excluded.authors,excluded.subjects,excluded.bookshelves,excluded.languages,excluded.issued_year,excluded.downloads);
        DELETE FROM books.catalog c WHERE NOT EXISTS (SELECT FROM book_import i WHERE i.id=c.id);
        INSERT INTO books.sync VALUES (1, now()) ON CONFLICT (id) DO UPDATE SET synced_at=now();`)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func normalizeHeader(value string) string {
	return strings.ToLower(strings.TrimSpace(strings.TrimPrefix(value, "\ufeff")))
}
func column(columns map[string]int, names ...string) int {
	for _, name := range names {
		if index, ok := columns[normalizeHeader(name)]; ok {
			return index
		}
	}
	return -1
}
func valueAt(record []string, index int) string {
	if index < 0 || index >= len(record) {
		return ""
	}
	return strings.TrimSpace(record[index])
}
func fieldValues(record []string, columns map[string]int, names ...string) []string {
	for _, name := range names {
		if value := valueAt(record, column(columns, name)); value != "" {
			return splitList(value)
		}
	}
	return nil
}
func joinList(values []string) string { return strings.Join(values, "\x1f") }
func splitList(value string) []string {
	result := []string{}
	value = strings.ReplaceAll(value, "\x1f", ";")
	for _, item := range strings.Split(value, ";") {
		if strings.TrimSpace(item) != "" {
			result = append(result, strings.TrimSpace(item))
		}
	}
	return result
}

func catalogRows(reader io.Reader) (pgx.CopyFromSource, error) {
	csvReader := csv.NewReader(reader)
	csvReader.FieldsPerRecord = -1
	header, err := csvReader.Read()
	if err != nil {
		return nil, fmt.Errorf("read Project Gutenberg catalog header: %w", err)
	}
	columns := make(map[string]int, len(header))
	for i, field := range header {
		columns[normalizeHeader(field)] = i
	}
	idColumn := column(columns, "text#", "text", "ebook#", "ebook")
	titleColumn := column(columns, "title")
	if idColumn < 0 || titleColumn < 0 {
		return nil, fmt.Errorf("Project Gutenberg CSV is missing required id/title columns")
	}
	return pgx.CopyFromFunc(func() ([]any, error) {
		for {
			record, err := csvReader.Read()
			if err == io.EOF {
				return nil, nil
			}
			if err != nil {
				return nil, err
			}
			id, title := valueAt(record, idColumn), valueAt(record, titleColumn)
			if id == "" || title == "" {
				continue
			}
			year := parseYear(valueAt(record, column(columns, "issued", "release date", "date")))
			downloads, _ := strconv.ParseInt(valueAt(record, column(columns, "downloads", "download count")), 10, 64)
			return []any{id, title, joinList(fieldValues(record, columns, "authors", "author")), joinList(fieldValues(record, columns, "subjects", "subject")), joinList(fieldValues(record, columns, "bookshelves", "shelves")), joinList(splitList(strings.ReplaceAll(valueAt(record, column(columns, "language", "languages")), ",", ";"))), year, downloads}, nil
		}
	}), nil
}
