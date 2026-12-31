// Package books adapts the Ohara catalogs to Aster's public discovery API.
package books

import (
	"context"
	"fmt"
	"math"
	"os"
	"strings"
	"time"

	"github.com/Chandra179/aster/server/internal/books/catalog"
	"github.com/Chandra179/aster/server/internal/books/providers"
	"github.com/Chandra179/aster/server/internal/content"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

type module struct {
	config  catalog.DependenciesConfig
	mirror  catalog.Provider
	refresh func(context.Context) error
}

func New(pool *pgxpool.Pool) content.Provider {
	m := &module{config: catalog.DependenciesConfig{SearchTimeout: 14 * time.Second, SearchCacheTTL: 10 * time.Minute}}
	if pool == nil {
		m.mirror = demoCatalog{}
		m.config.Providers = []catalog.Provider{m.mirror}
	} else {
		catalogs := providers.NewDependencies(&providers.DependenciesConfig{DB: pool, OpenLibraryEmail: os.Getenv("OPEN_LIBRARY_EMAIL")})
		m.config.Providers = catalogs.All()
		m.config.AccessOptionsProvider = catalogs.AccessOptions()
		m.refresh = catalogs.Refresh
		for _, p := range m.config.Providers {
			if p.Capabilities().ID == "project_gutenberg" {
				m.mirror = p
			}
		}
	}
	return m
}

func (*module) Kind() string { return "books" }
func (m *module) Register(group *gin.RouterGroup) {
	d := catalog.NewDependencies(&m.config)
	g := group.Group("/books")
	g.GET("/search", d.HandleSearch)
	g.GET("/search/stream", d.HandleSearchStream)
	g.GET("/providers", d.HandleProviders)
	g.POST("/access-options", d.HandleAccessOptions)
}
func (m *module) Refresh(ctx context.Context) error {
	if m.refresh == nil {
		return nil
	}
	return m.refresh(ctx)
}

// Briefing reads never reveal users' interests to third-party search providers.
func (m *module) Candidates(ctx context.Context, search string) ([]content.Item, error) {
	req := catalog.SearchRequest{Limit: 36}
	if q := strings.TrimSpace(search); q != "" {
		req.Topics = []string{q}
	}
	records, err := m.mirror.Search(ctx, req)
	if err != nil {
		return nil, err
	}
	items := make([]content.Item, 0, len(records))
	for _, b := range records {
		desc := strings.Join(b.Authors, ", ")
		if b.Description != "" {
			desc = strings.TrimSpace(desc + " · " + b.Description)
		}
		item := content.Item{
			ID: catalog.Key(b), Kind: "books", Title: b.Title, URL: b.URL,
			Source: m.mirror.Capabilities().Name, Description: desc, Topics: b.Subjects,
			Details: map[string]any{"authors": b.Authors, "year": b.Year, "year_kind": b.YearKind, "isbns": b.ISBNs, "languages": b.Languages, "cover_url": b.CoverURL, "access_options": b.AccessOptions},
		}
		if b.DownloadChange > 0 {
			item.Score = math.Log1p(float64(b.DownloadChange))
			item.Reason = fmt.Sprintf("Gutendex download count up %d since previous day", b.DownloadChange)
		}
		if b.License != "" {
			item.Details["license"] = b.License
		}
		if len(b.AccessURLs) > 0 {
			item.Details["access_urls"] = b.AccessURLs
		}
		if b.Year != nil {
			item.Published = time.Date(*b.Year, 1, 1, 0, 0, 0, 0, time.UTC)
		}
		items = append(items, item)
	}
	return items, nil
}
