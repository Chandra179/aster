package app

import (
	"github.com/Chandra179/aster/server/internal/books"
	"github.com/Chandra179/aster/server/internal/content"
	"github.com/Chandra179/aster/server/internal/discovery"
	"github.com/Chandra179/aster/server/internal/identity"
	"github.com/Chandra179/aster/server/internal/jobs"
	"github.com/Chandra179/aster/server/internal/library"
	"github.com/Chandra179/aster/server/internal/news"
	"github.com/Chandra179/aster/server/internal/social"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"net/http"
	"strings"
)

func Providers(db *pgxpool.Pool) []content.Provider {
	return []content.Provider{news.New(db), social.New(db), jobs.New(db), books.New(db)}
}
func Router(db *pgxpool.Pool) http.Handler {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.ContextWithFallback = true
	r.Use(gin.Recovery(), func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<20)
		c.Header("Cache-Control", "private, no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Referrer-Policy", "no-referrer")
		c.Next()
	})
	g := r.Group("/api/v1")
	auth := identity.Register(r, g, db)
	library.Register(g, auth)
	g.POST("/me/feed", auth.RequireSameReader, func(c *gin.Context) {
		var input struct{ URL string }
		if c.ShouldBindJSON(&input) != nil {
			c.Status(400)
			return
		}
		items, err := news.PrivateFeed(c.Request.Context(), input.URL)
		if err != nil {
			c.Status(422)
			return
		}
		c.JSON(200, items)
	})
	providers := Providers(db)
	for _, p := range providers {
		p.Register(g)
	}
	discovery.Register(g, providers)
	r.GET("/ready", func(c *gin.Context) {
		if db != nil && db.Ping(c.Request.Context()) != nil {
			c.Status(503)
			return
		}
		c.Status(200)
	})
	r.Static("/assets", "web/dist/assets")
	r.NoRoute(func(c *gin.Context) {
		if c.Request.Method == "GET" && !strings.HasPrefix(c.Request.URL.Path, "/api/") {
			c.File("web/dist/index.html")
			return
		}
		c.Status(404)
	})
	return http.NewCrossOriginProtection().Handler(r)
}
