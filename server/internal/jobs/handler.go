package jobs

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/processor"
)

func (d *dependencies) HandleSources(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"platforms": d.platforms(), "roles": processor.RoleOptions(), "themes": processor.ResponsibilityLabels()})
}

func (d *dependencies) HandleSearch(c *gin.Context) {
	var request searchRequest
	if err := c.ShouldBindQuery(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid search query. Use YYYY-MM-DD for dates, recency of 24h, week or month, a positive page, page_size from 1 to 100, sort of relevance or newest, workplace_type of remote, hybrid or onsite, and integer experience filters from 0 to 1200 months."})
		return
	}

	if request.PostedFrom != nil && request.PostedTo != nil && request.PostedFrom.After(*request.PostedTo) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "posted_from must be on or before posted_to"})
		return
	}
	if _, ok := locationFilters[request.Location]; request.Location != "" && !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid location"})
		return
	}
	if err := request.parseExperienceQuery(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	result, err := d.search(c.Request.Context(), request)
	switch {
	case err == nil:
		c.JSON(http.StatusOK, result)
	case errors.Is(err, aggregator.ErrSourceNotEnabled):
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
	case errors.Is(err, aggregator.ErrFeedsUnavailable):
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error(), "sources": result.Sources})
	case c.Request.Context().Err() != nil:
		return
	default:
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "could not search jobs"})
	}
}
