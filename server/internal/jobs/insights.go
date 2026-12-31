package jobs

import (
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/processor"
)

type insightsResult struct {
	SearchKey  string                    `json:"search_key"`
	Days       []processor.DatedDailyRow `json:"days"`
	Sources    []aggregator.SourceStatus `json:"sources,omitempty"`
	Pagination pagination                `json:"pagination"`
}

func (d *dependencies) HandleInsights(c *gin.Context) {
	key := c.DefaultQuery("search_key", "all")
	if key == "intelligence" {
		d.intelligence(c)
		return
	}
	if key != processor.SoftwareEngineer && key != "search" && key != processor.AllJobs {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid insights key"})
		return
	}
	var request searchRequest
	if err := c.ShouldBindQuery(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid search insights query"})
		return
	}
	if c.Query("page_size") == "" {
		request.PageSize = 30
	}
	if _, ok := locationFilters[request.Location]; request.Location != "" && !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid location"})
		return
	}
	if err := request.parseExperienceQuery(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	now := time.Now().UTC()
	end := now.Truncate(24 * time.Hour)
	if request.PostedTo != nil {
		end = *request.PostedTo
	}
	if request.PostedFrom != nil && request.PostedFrom.After(end) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "posted_from must be on or before posted_to"})
		return
	}
	start := end.AddDate(0, 0, -29)
	if request.PostedFrom == nil || request.PostedFrom.Before(start) {
		request.PostedFrom = &start
	}
	request.PostedTo = &end
	ctx := c.Request.Context()
	var snapshot aggregator.Snapshot
	var err error
	if key != "search" && d.db != nil {
		days, err := d.daily(ctx, key, *request.PostedFrom, end)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "could not read market insights"})
			return
		}
		writeDays(c, days, request, key, nil)
		return
	}
	if key == "search" {
		snapshot, err = d.collect(ctx, request.Source...)
	} else {
		snapshot, err = d.load(ctx)
	}
	switch {
	case errors.Is(err, aggregator.ErrSourceNotEnabled):
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	case errors.Is(err, aggregator.ErrFeedsUnavailable):
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error(), "sources": snapshot.Sources})
		return
	case ctx.Err() != nil:
		return
	case err != nil:
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "could not read search insights"})
		return
	}

	activityDays := request.Recency != ""
	matches := matchingJobs(snapshot.Jobs, request, now, activityDays)
	jobs := make([]*aggregator.Job, 0, len(matches))
	for _, match := range matches {
		jobs = append(jobs, match.job)
	}
	days, err := processor.Summarize(jobs, key, activityDays)
	if err != nil {
		if ctx.Err() == nil {
			_ = c.Error(err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "could not read search insights"})
		}
		return
	}
	writeDays(c, days, request, key, snapshot.Sources)
}
func writeDays(c *gin.Context, days []processor.DatedDailyRow, request searchRequest, key string, sources []aggregator.SourceStatus) {
	if days == nil {
		days = []processor.DatedDailyRow{}
	}
	total := len(days)
	totalPages := (total + request.PageSize - 1) / request.PageSize
	page := days[:0]
	if request.Page <= totalPages {
		offset := (request.Page - 1) * request.PageSize
		page = days[offset:min(offset+request.PageSize, total)]
	}
	c.JSON(http.StatusOK, insightsResult{
		SearchKey: key, Days: page, Sources: sources,
		Pagination: pagination{Page: request.Page, PageSize: request.PageSize, Total: total, TotalPages: totalPages, HasNext: request.Page < totalPages},
	})
}
