package providers

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5/pgxpool"
	"log"
	"net/http"
	"strconv"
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
	gutendex := newGutendexProvider(client, "https://gutendex.com/books/")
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
	ids, counts, err := d.gutendex.sampleDownloads(ctx)
	if err != nil && len(ids) == 0 {
		return err
	}
	if err != nil {
		log.Printf("Gutendex partial sample: retained %d observations (%T)", len(ids), err)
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

// Use the canonical, popularity-ordered collection. Interactive search expands
// limits for ranking and would request up to eight pages for a 96-book shelf.
func (p *gutendexProvider) sampleDownloads(ctx context.Context) ([]string, []int64, error) {
	var ids []string
	var counts []int64
	next := p.endpoint
	for page := 0; page < 3 && next != ""; page++ {
		var result struct {
			Next    string
			Results []struct {
				ID        int
				Downloads int64 `json:"download_count"`
			}
		}
		var err error
		for attempt := 0; attempt < 2; attempt++ {
			req, cancel := context.WithTimeout(ctx, 25*time.Second)
			result.Results = nil
			result.Next = ""
			err = requestJSON(req, p.client, next, nil, "AsterBookDiscovery/1.0", &result)
			cancel()
			if err == nil || ctx.Err() != nil {
				break
			}
		}
		if err != nil {
			return ids, counts, err
		}
		for _, book := range result.Results {
			if book.ID > 0 && book.Downloads > 0 {
				ids = append(ids, strconv.Itoa(book.ID))
				counts = append(counts, book.Downloads)
				if len(ids) == 96 {
					return ids, counts, nil
				}
			}
		}
		next = safeNextURL(p.endpoint, result.Next)
		if strings.HasPrefix(p.endpoint, "https://") && !strings.HasPrefix(next, "https://") {
			break
		}
	}
	if len(ids) == 0 {
		return nil, nil, errors.New("empty Gutendex download sample")
	}
	return ids, counts, nil
}
