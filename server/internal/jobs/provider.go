package jobs

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/Chandra179/aster/server/internal/content"
	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/client"
	"github.com/Chandra179/aster/server/internal/jobs/jobanalysis"
	"github.com/Chandra179/aster/server/internal/jobs/processor"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

func New(pool *pgxpool.Pool) content.Provider {
	d := &dependencies{db: pool}
	if pool != nil {
		d.aggregator, d.configErr = aggregator.NewDependencies(&aggregator.DependenciesConfig{
			Sources: os.Getenv("JOB_SOURCES"),
			Client:  client.Client{JoobleAPIKey: os.Getenv("JOOBLE_API_KEY"), OpenWebNinjaKey: os.Getenv("OPENWEBNINJA_API_KEY")},
		})
	}
	return d
}

func (d *dependencies) Kind() string { return "jobs" }

func (d *dependencies) Register(g *gin.RouterGroup) {
	group := g.Group("/jobs")
	group.GET("/search", d.HandleSearch)
	group.GET("/sources", d.HandleSources)
	group.GET("/insights", d.HandleInsights)
}

func (d *dependencies) platforms() []aggregator.Platform {
	if d.db == nil {
		return []aggregator.Platform{{ID: "demo", Name: "Sample listings"}}
	}
	if d.configErr != nil {
		return []aggregator.Platform{}
	}
	return d.aggregator.Platforms()
}

func (d *dependencies) Candidates(ctx context.Context, q string) ([]content.Item, error) {
	r := searchRequest{Query: q, PageSize: 60, Page: 1}
	if err := r.parseExperienceQuery(); err != nil {
		return nil, err
	}
	res, err := d.search(ctx, r)
	if err != nil {
		return nil, err
	}
	d.mu.Lock()
	growth := d.growth
	d.mu.Unlock()
	result := make([]content.Item, 0, len(res.Jobs))
	for _, j := range res.Jobs {
		source := j.Company
		if source == "" {
			source = j.Source
		}
		topics := []string{"Jobs"}
		if j.WorkplaceType != "" {
			topics = append(topics, j.WorkplaceType)
		}
		item := content.Item{
			Kind: "jobs", ID: "jobs:" + j.ID, Title: j.Title, Source: source, URL: j.URL,
			Description: j.Description, Location: j.Location, Topics: append(topics, j.Tags...),
			Details: map[string]any{"job": j},
		}
		if t := j.ActivityAt(); t != nil {
			item.Published = *t
		}
		role := processor.RoleName(j.Title)
		if role != "" {
			item.Score, item.Reason = growth[role].signal(role)
		}
		result = append(result, item)
	}
	return result, nil
}

func demo() aggregator.Snapshot {
	rows := []struct {
		id, title, org, location, mode, tags, pay, desc string
		hours, months                                   int
	}{
		{"platform", "Backend Engineer · Go", "Bayline", "Jakarta, Indonesia", "hybrid", "Go,PostgreSQL,Technology", "Rp 24–34m / month", "Build payment APIs in Go and PostgreSQL. Maintain event streams with Kafka.\nRequirements\n3 years of experience in backend engineering.\nPreferred\nExperience with Kubernetes.", 2, 36},
		{"data", "Data Analyst", "Lentera Research", "Bandung, Indonesia", "onsite", "Finance,Data,Python", "Rp 14–21m / month", "Build dashboards using Python and SQL. Analyze consumer finance data. Partner with local researchers.", 7, 24},
		{"ui", "Product Designer", "Tidal Studio", "Worldwide", "remote", "Design,Accessibility", "USD 65–82k / year", "Design accessible interfaces in Figma. Interview readers, prototype ideas and run usability studies.", 19, 48},
		{"cloud", "Software Engineer", "Orchard Labs", "Asia", "remote", "Technology,Go,Cloud", "USD 70–95k / year", "Build distributed systems in Go. Maintain Kubernetes and Docker workloads. Review pull requests and mentor engineers.", 39, 60},
		{"energy", "Energy Analyst Intern", "Sora Energy", "Jakarta, Indonesia", "hybrid", "Climate,Energy,Internship", "Rp 5m / month", "Use SQL and Python to study solar generation across Indonesia. No prior experience required.", 72, 0},
		{"apps", "Software Engineer · Frontend", "Bracken", "Europe", "remote", "Technology,React", "EUR 65–75k / year", "Develop an investment research workspace using React and TypeScript. Collaborate with product designers.", 103, 36},
	}
	snap := aggregator.Snapshot{Sources: []aggregator.SourceStatus{{Source: "demo", Status: "ready"}}}
	now := time.Now().UTC().Truncate(time.Hour)
	for _, row := range rows {
		date := now.Add(-time.Duration(row.hours) * time.Hour)
		a := jobanalysis.Extract(row.desc)
		snap.Jobs = append(snap.Jobs, aggregator.Job{
			ID: "demo:" + row.id, SourceID: row.id, Source: "demo",
			Title: row.title, Company: row.org, Location: row.location, WorkplaceType: row.mode,
			Description: row.desc, Tags: strings.Split(row.tags, ","), PublishedAt: &date,
			URL: "https://example.org/jobs/" + row.id, Salary: &aggregator.Salary{Text: row.pay}, Analysis: &a,
			Experience: &aggregator.Experience{MinimumRequiredMonths: &row.months},
		})
	}
	return snap
}
