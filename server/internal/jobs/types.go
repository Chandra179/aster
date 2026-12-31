package jobs

import (
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

type searchRequest struct {
	experienceFilter
	PostedFrom    *time.Time `form:"posted_from" time_format:"2006-01-02" time_utc:"true"`
	PostedTo      *time.Time `form:"posted_to" time_format:"2006-01-02" time_utc:"true"`
	Role          string     `form:"role" binding:"max=100"`
	Company       string     `form:"company" binding:"max=100"`
	Query         string     `form:"q" binding:"max=200"`
	Sort          string     `form:"sort" binding:"omitempty,oneof=relevance newest"`
	Recency       string     `form:"recency" binding:"omitempty,oneof=24h week month"`
	WorkplaceType string     `form:"workplace_type" binding:"omitempty,oneof=remote hybrid onsite"`
	Location      string     `form:"location" binding:"max=32"`
	JobExperience string     `form:"job_experience" binding:"omitempty,oneof=internship none over-2 over-4 over-6"`
	Source        []string   `form:"source" binding:"max=50,dive,max=50"`
	Page          int        `form:"page,default=1" binding:"min=1"`
	PageSize      int        `form:"page_size,default=20" binding:"min=1,max=100"`
}

type searchResult struct {
	ExperienceFilter *experienceFilter         `json:"experience_filter,omitempty"`
	Jobs             []aggregator.Job          `json:"jobs"`
	Sources          []aggregator.SourceStatus `json:"sources"`
	Pagination       pagination                `json:"pagination"`
}

type experienceFilter struct {
	CandidateMonths *int `form:"candidate_experience_months" binding:"omitempty,min=0,max=1200" json:"candidate_experience_months,omitempty"`
	RequiredMonths  *int `form:"min_required_experience_months" binding:"omitempty,min=0,max=1200" json:"min_required_experience_months,omitempty"`
}

type pagination struct {
	Page       int  `json:"page"`
	PageSize   int  `json:"page_size"`
	Total      int  `json:"total"`
	TotalPages int  `json:"total_pages"`
	HasNext    bool `json:"has_next"`
}
