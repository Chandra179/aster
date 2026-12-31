package jobs

import (
	"slices"
	"testing"
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

func TestRecencyUsesPublicationOrSourceUpdate(t *testing.T) {
	at := func(value string) *time.Time {
		parsed, err := time.Parse(time.RFC3339Nano, value)
		if err != nil {
			t.Fatal(err)
		}
		return &parsed
	}
	now := *at("2026-04-15T12:00:00Z")
	jobs := []aggregator.Job{
		{ID: "updated", PublishedAt: at("2026-03-01T00:00:00Z"), UpdatedAt: at("2026-04-15T11:00:00Z")},
		{ID: "update-only", UpdatedAt: at("2026-04-15T10:00:00Z")},
		{ID: "24h", PublishedAt: at("2026-04-14T12:00:00Z")},
		{ID: "before-24h", PublishedAt: at("2026-04-14T11:59:59.999Z"), UpdatedAt: at("2026-04-11T12:00:00Z")},
		{ID: "monday", PublishedAt: at("2026-04-13T00:00:00Z")},
		{ID: "sunday", PublishedAt: at("2026-04-12T23:59:59Z")},
		{ID: "month-start", PublishedAt: at("2026-04-01T00:00:00Z")},
		{ID: "last-month", PublishedAt: at("2026-03-31T23:59:59Z")},
		{ID: "future", PublishedAt: at("2026-04-15T12:00:00.001Z")},
		{ID: "undated"},
	}
	tests := []struct {
		name         string
		want         []string
		request      searchRequest
		activityDays bool
	}{
		{name: "rolling 24 hours", request: searchRequest{Recency: "24h"}, want: []string{"updated", "update-only", "24h"}},
		{name: "UTC calendar week", request: searchRequest{Recency: "week"}, want: []string{"updated", "update-only", "24h", "before-24h", "monday"}},
		{name: "UTC calendar month", request: searchRequest{Recency: "month"}, want: []string{"updated", "update-only", "24h", "before-24h", "monday", "sunday", "month-start"}},
		{name: "public date bounds still use publication", request: searchRequest{Recency: "24h", PostedFrom: at("2026-04-01T00:00:00Z")}, want: []string{"24h"}},
		{name: "insights date bounds use activity", request: searchRequest{Recency: "24h", PostedFrom: at("2026-04-01T00:00:00Z")}, activityDays: true, want: []string{"updated", "update-only", "24h"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			matches := matchingJobs(jobs, test.request, now, test.activityDays)
			slices.SortFunc(matches, compareJobs)
			var ids []string
			for _, match := range matches {
				ids = append(ids, match.job.ID)
			}
			if !slices.Equal(ids, test.want) {
				t.Fatalf("matched %v, want %v", ids, test.want)
			}
		})
	}
}
