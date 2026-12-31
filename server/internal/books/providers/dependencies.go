package providers

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5/pgxpool"
	"net/http"
	"strings"
	"time"

	books "github.com/Chandra179/aster/server/internal/books/catalog"
)

type DependenciesConfig struct {
	DB         *pgxpool.Pool
	HTTPClient *http.Client
	// GutenbergFeedClient downloads the daily catalog feed; when nil a
	// dedicated client with a long timeout is built, since the download is
	// far larger than any per-search call.
	GutenbergFeedClient *http.Client
	OpenLibraryEmail    string
	GutenbergCatalogURL string
	LibgenBaseURL       string
}

type dependencies struct {
	gutendex      *gutendexProvider
	providers     []books.Provider
	gutenberg     *projectGutenbergProvider
	accessOptions books.AccessOptionsProvider
}

func NewDependencies(cfg *DependenciesConfig) *dependencies {
	if cfg == nil {
		cfg = &DependenciesConfig{}
	}
	client := defaultClient(cfg.HTTPClient)
	openLibrary := newOpenLibraryProvider(client, "https://openlibrary.org", cfg.OpenLibraryEmail)
	doab := newDOABProvider(client, "https://directory.doabooks.org/rest/api/discover/search/objects")
	gutendex := newGutendexProvider(client, "https://gutendex.com/books")
	internetArchive := newInternetArchiveProvider(client, "https://archive.org/advancedsearch.php")
	loc := newLibraryOfCongressProvider(client, "https://www.loc.gov/books/")
	libgen := NewLibgenAccessProvider(client, baseOr(cfg.LibgenBaseURL, "https://libgen.li"))
	var pg *projectGutenbergProvider
	if cfg.DB != nil {
		feedClient := cfg.GutenbergFeedClient
		if feedClient == nil {
			feedClient = &http.Client{Timeout: gutenbergFeedTimeout}
		}
		pg = newProjectGutenbergProvider(cfg.DB, feedClient, baseOr(cfg.GutenbergCatalogURL, "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz"))
	}
	wikidata := newWikidataProvider(client, "https://www.wikidata.org/w/api.php")
	providers := []books.Provider{openLibrary, doab, gutendex, internetArchive, loc, wikidata}
	if pg != nil {
		providers = append(providers, pg)
	}
	return &dependencies{gutendex: gutendex, providers: providers, gutenberg: pg, accessOptions: libgen}
}

func (d *dependencies) All() []books.Provider { return append([]books.Provider(nil), d.providers...) }

func (d *dependencies) AccessOptions() books.AccessOptionsProvider { return d.accessOptions }

func (d *dependencies) Refresh(ctx context.Context) error {
	if d.gutenberg == nil {
		return nil
	}
	return errors.Join(d.gutenberg.refreshIfNeeded(ctx), d.refreshDownloads(ctx))
}

func baseOr(value, fallback string) string {
	if strings.TrimSpace(value) != "" {
		return strings.TrimSpace(value)
	}
	return fallback
}

// Sample the same bounded popular shelf daily. Missing dates or a title's first
// appearance cannot be interpreted as a rise from zero.
func (d *dependencies) refreshDownloads(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	results, err := d.gutendex.Search(ctx, books.SearchRequest{Limit: 96})
	if err != nil {
		return err
	}
	var ids []string
	var counts []int64
	for _, b := range results {
		if b.Popularity != nil && b.Popularity.Value > 0 {
			ids = append(ids, b.ID)
			counts = append(counts, int64(b.Popularity.Value))
		}
	}
	db := d.gutenberg.db
	_, err = db.Exec(ctx, `INSERT INTO books.popularity(observed,id,downloads)
 SELECT (now() AT TIME ZONE 'UTC')::date, id,downloads FROM unnest($1::text[],$2::bigint[]) AS b(id,downloads)
 ON CONFLICT DO NOTHING`, ids, counts)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `DELETE FROM books.popularity WHERE observed < (now() AT TIME ZONE 'UTC')::date-7`)
	return err
}
