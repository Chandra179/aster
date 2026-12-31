package jobs

import (
	"cmp"
	"context"
	"slices"
	"strings"
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

func (d *dependencies) search(ctx context.Context, request searchRequest) (searchResult, error) {
	snapshot, err := d.collect(ctx, request.Source...)
	result := searchResult{
		Jobs:    []aggregator.Job{},
		Sources: snapshot.Sources,
		Pagination: pagination{
			Page: request.Page, PageSize: request.PageSize,
		},
	}
	experience := request.experienceFilter
	if experience.CandidateMonths != nil || experience.RequiredMonths != nil {
		result.ExperienceFilter = &experience
	}
	if err != nil {
		return result, err
	}

	matches := matchingJobs(snapshot.Jobs, request, time.Now(), false)
	relevance := len(searchTokens(request.Query)) > 0 && request.Sort != "newest"
	slices.SortFunc(matches, func(a, b searchMatch) int {
		if relevance {
			if order := compareRelevance(a.rank, b.rank); order != 0 {
				return order
			}
		}
		return compareJobs(a, b)
	})

	result.Pagination.Total = len(matches)
	result.Pagination.TotalPages = (len(matches) + request.PageSize - 1) / request.PageSize
	result.Pagination.HasNext = request.Page < result.Pagination.TotalPages
	if request.Page <= result.Pagination.TotalPages {
		start := (request.Page - 1) * request.PageSize
		page := matches[start:min(start+request.PageSize, len(matches))]
		result.Jobs = make([]aggregator.Job, 0, len(page))
		for _, item := range page {
			result.Jobs = append(result.Jobs, *item.job)
		}
	}

	return result, nil
}

type searchMatch struct {
	job  *aggregator.Job
	date *time.Time
	rank keywordRank
}

func recencyStart(period string, now time.Time) time.Time {
	now = now.UTC()
	switch period {
	case "24h":
		return now.Add(-24 * time.Hour)
	case "week":
		daysSinceMonday := (int(now.Weekday()) + 6) % 7
		return now.Truncate(24*time.Hour).AddDate(0, 0, -daysSinceMonday)
	case "month":
		return time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	default:
		return time.Time{}
	}
}

func matchingJobs(jobs []aggregator.Job, request searchRequest, now time.Time, activityDays bool) []searchMatch {
	terms := searchTokens(request.Query)
	roleTerms := searchTokens(request.Role)
	company := strings.ToLower(strings.TrimSpace(request.Company))
	experience := request.experienceFilter
	location, filterLocation := locationFilters[request.Location]
	recentSince := recencyStart(request.Recency, now)
	var postedBefore *time.Time
	if request.PostedTo != nil {
		nextDay := request.PostedTo.AddDate(0, 0, 1)
		postedBefore = &nextDay
	}
	matches := make([]searchMatch, 0, len(jobs))
	for i := range jobs {
		job := &jobs[i]
		sortDate, filterDate := job.PublishedAt, job.PublishedAt
		if !recentSince.IsZero() {
			sortDate = job.ActivityAt()
			if sortDate == nil || sortDate.Before(recentSince) || sortDate.After(now) {
				continue
			}
			if activityDays {
				filterDate = sortDate
			}
		}
		if !matchesDate(filterDate, request.PostedFrom, postedBefore) || !experience.matches(job.Experience) {
			continue
		}
		if !matchesJobExperience(request.JobExperience, job) || (filterLocation && !location.matches(job)) {
			continue
		}
		if company != "" && !strings.Contains(strings.ToLower(job.Company), company) {
			continue
		}
		if request.WorkplaceType != "" && job.WorkplaceType != request.WorkplaceType {
			continue
		}
		var title []string
		if len(roleTerms) > 0 || len(terms) > 0 {
			title = searchTokens(job.Title)
		}
		if !containsTerms(title, roleTerms) {
			continue
		}
		if len(terms) == 0 {
			matches = append(matches, searchMatch{job: job, date: sortDate})
			continue
		}
		if rank, ok := rankKeywords(job, title, terms); ok {
			matches = append(matches, searchMatch{job: job, rank: rank, date: sortDate})
		}
	}
	return matches
}

func matchesDate(published, from, before *time.Time) bool {
	if from == nil && before == nil {
		return true
	}
	return published != nil &&
		(from == nil || !published.Before(*from)) &&
		(before == nil || published.Before(*before))
}

func compareJobs(a, b searchMatch) int {
	switch {
	case a.date == nil && b.date != nil:
		return 1
	case a.date != nil && b.date == nil:
		return -1
	case a.date != nil && b.date != nil:
		if order := b.date.Compare(*a.date); order != 0 {
			return order
		}
	}
	return cmp.Compare(a.job.ID, b.job.ID)
}
