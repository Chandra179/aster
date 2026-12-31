package jobs

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/processor"
)

func TestCandidateSnapshot(t *testing.T) {
	p := New(nil)
	items, err := p.Candidates(t.Context(), "golang Jakarta")
	if err != nil || len(items) != 1 {
		t.Fatalf("matches %d: %v", len(items), err)
	}
	item := items[0]
	job := item.Details["job"].(aggregator.Job)
	if item.ID != "jobs:demo:platform" || job.Salary == nil || job.Experience == nil || job.URL == "" || len(item.Description) == 0 {
		t.Fatalf("incomplete snapshot: %+v", item)
	}
}

func TestJobFilters(t *testing.T) {
	snapshot := demo()
	for _, tc := range []struct {
		request searchRequest
		count   int
	}{
		{searchRequest{Query: "Go", WorkplaceType: "remote"}, 1},
		{searchRequest{JobExperience: "internship", Location: "indonesia"}, 1},
		{searchRequest{Query: "4 years", Role: "engineer", Location: "asia"}, 1},
		{searchRequest{Company: "Research", Location: "asia"}, 1},
		{searchRequest{Query: "3+ years", Company: "Orchard"}, 1},
		{searchRequest{Query: "5 years", WorkplaceType: "onsite", Location: "worldwide"}, 0},
	} {
		r := tc.request
		if err := r.parseExperienceQuery(); err != nil {
			t.Fatal(err)
		}
		got := matchingJobs(snapshot.Jobs, r, time.Now(), false)
		if len(got) != tc.count {
			t.Errorf("%+v matched %d jobs, want %d", tc.request, len(got), tc.count)
		}
	}
}

func TestRoleGrowth(t *testing.T) {
	days := make([]processor.DatedDailyRow, 14)
	for i := range days {
		days[i].Payload = json.RawMessage(`{"roles":{"Backend Developer":{"posts":1}}}`)
		if i < 7 {
			days[i].Payload = json.RawMessage(`{"roles":{"Backend Developer":{"posts":2}}}`)
		}
	}
	if trends(days[:13]) != nil {
		t.Fatal("incomplete period marked as trend")
	}
	role := processor.RoleName("Go Backend Engineer")
	score, reason := trends(days)[role].signal(role)
	if score != 100 || !strings.Contains(reason, "14 vs 7") {
		t.Fatalf("%s %f", reason, score)
	}
	for _, test := range []trend{{4, 5}, {5, 5}, {8, 3}} {
		if n, _ := test.signal(role); n != 0 {
			t.Errorf("unexpected growth %+v", test)
		}
	}
}

func TestSummary(t *testing.T) {
	jobs := demo().Jobs
	var pointers []*aggregator.Job
	for i := range jobs {
		pointers = append(pointers, &jobs[i])
	}
	for key, want := range map[string]int{"all": len(jobs), "software-engineer": 2} {
		days, err := processor.Summarize(pointers, key, false)
		if err != nil {
			t.Fatal(err)
		}
		count := 0
		for _, day := range days {
			var data struct {
				Total int `json:"total_posts"`
			}
			if err := json.Unmarshal(day.Payload, &data); err != nil {
				t.Fatal(err)
			}
			count += data.Total
		}
		if count != want {
			t.Errorf("got %d %s, want %d", count, key, want)
		}
	}
}

func TestRoleEvidence(t *testing.T) {
	sample := demo().Jobs[3]
	record := observe(sample)
	if record == nil || record.Role != "Software Engineer" || !record.Observation.Description || len(record.Skills) == 0 {
		t.Fatalf("missing role evidence: %+v", record)
	}
	sample.PublishedAt = nil
	if observe(sample) != nil {
		t.Fatal("undated role created a trend")
	}
}

func TestUnavailableSource(t *testing.T) {
	states := []aggregator.SourceStatus{{Source: "one", Status: "unavailable"}, {Source: "two", Status: "stale"}}
	if allUnavailable(states) || !allUnavailable(states[:1]) {
		t.Fatal("source availability should reflect selected feeds only")
	}
}
