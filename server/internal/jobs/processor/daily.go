package processor

import (
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

const examplesPerTheme = 2

type DatedDailyRow struct {
	PostDate string          `json:"post_date"`
	Payload  json.RawMessage `json:"payload"`
}

func Summarize(jobs []*aggregator.Job, key string, activityDays bool) ([]DatedDailyRow, error) {
	days := map[string]*dailyPayload{}
	for _, job := range jobs {
		title, _, _ := strings.Cut(job.Title, " @ ")
		if key == SoftwareEngineer && !softwareEngineerTitle.MatchString(title) {
			continue
		}
		date := job.PublishedAt
		if activityDays {
			date = job.ActivityAt()
		}
		if date == nil {
			continue
		}
		day := date.UTC().Format(time.DateOnly)
		if days[day] == nil {
			days[day] = &dailyPayload{SkillCounts: make(map[string]int), Responsibilities: make(map[string]responsibility)}
		}
		item := observation{SourceURL: job.URL}
		if key == AllJobs {
			item.Role = RoleName(job.Title)
		}
		item.PostingSignals = extract(*job, key == AllJobs)
		days[day].add(job.ID, item)
		days[day].addMarket(jobFunction(job), employer(job).Industry)
	}
	dates := make([]string, 0, len(days))
	for day := range days {
		dates = append(dates, day)
	}
	slices.Sort(dates)
	slices.Reverse(dates)
	result := make([]DatedDailyRow, 0, len(dates))
	for _, day := range dates {
		payload, err := json.Marshal(days[day])
		if err != nil {
			return nil, err
		}
		result = append(result, DatedDailyRow{PostDate: day, Payload: payload})
	}
	return result, nil
}

type dailyPayload struct {
	FunctionCounts                    map[string]int            `json:"function_counts,omitempty"`
	IndustryCounts                    map[string]int            `json:"industry_counts,omitempty"`
	Roles                             map[string]*roleSummary   `json:"roles,omitempty"`
	SkillCounts                       map[string]int            `json:"skill_counts"`
	Responsibilities                  map[string]responsibility `json:"responsibilities"`
	Experience                        map[string]responsibility `json:"experience,omitempty"`
	RequiredEducation                 map[string]responsibility `json:"required_education,omitempty"`
	PreferredEducation                map[string]responsibility `json:"preferred_education,omitempty"`
	RequiredQualifications            map[string]responsibility `json:"required_qualifications,omitempty"`
	PreferredQualifications           map[string]responsibility `json:"preferred_qualifications,omitempty"`
	ClassifiedPosts                   int                       `json:"classified_posts,omitempty"`
	TotalPosts                        int                       `json:"total_posts"`
	PostsWithDescription              int                       `json:"posts_with_description"`
	PostsWithResponsibilityCandidates int                       `json:"posts_with_responsibility_candidates"`
	PostsMatchingTrackedThemes        int                       `json:"posts_matching_tracked_themes"`
}

type responsibility struct {
	Examples []example `json:"examples"`
	Posts    int       `json:"posts"`
}

type example struct {
	PostingID string `json:"posting_id"`
	Excerpt   string `json:"excerpt"`
	SourceURL string `json:"source_url"`
}

type observation struct {
	Role      string `json:"role,omitempty"`
	SourceURL string `json:"source_url"`
	PostingSignals
}

func (data *dailyPayload) add(id string, item observation) {
	data.TotalPosts++
	if item.Role != "" {
		if data.Roles == nil {
			data.Roles = make(map[string]*roleSummary)
		}
		stat := data.Roles[item.Role]
		if stat == nil {
			stat = &roleSummary{Skills: make(map[string]int)}
			data.Roles[item.Role] = stat
		}
		stat.Posts++
		if item.HasDescription {
			stat.Analyzed++
		}
		for _, skill := range item.Skills {
			if skill == "Recruitment" && !item.RecruitmentChecked {
				continue
			}
			stat.Skills[skill]++
		}
	}
	if item.HasDescription {
		data.PostsWithDescription++
	}
	if item.HasResponsibilityCandidates {
		data.PostsWithResponsibilityCandidates++
	}
	if len(item.Responsibilities) != 0 {
		data.PostsMatchingTrackedThemes++
	}
	for _, skill := range item.Skills {
		data.SkillCounts[skill]++
	}
	data.Responsibilities = addThemes(data.Responsibilities, item.Responsibilities, id, item.SourceURL)
	data.Experience = addThemes(data.Experience, item.Experience, id, item.SourceURL)
	data.RequiredEducation = addThemes(data.RequiredEducation, item.RequiredEducation, id, item.SourceURL)
	data.PreferredEducation = addThemes(data.PreferredEducation, item.PreferredEducation, id, item.SourceURL)
	data.RequiredQualifications = addThemes(data.RequiredQualifications, item.RequiredQualifications, id, item.SourceURL)
	data.PreferredQualifications = addThemes(data.PreferredQualifications, item.PreferredQualifications, id, item.SourceURL)
}

func addThemes(themes map[string]responsibility, quotes map[string]string, id, sourceURL string) map[string]responsibility {
	if themes == nil && len(quotes) > 0 {
		themes = make(map[string]responsibility)
	}
	for theme, excerpt := range quotes {
		stat := themes[theme]
		stat.Posts++
		if len(stat.Examples) < examplesPerTheme {
			stat.Examples = append(stat.Examples, example{PostingID: id, Excerpt: excerpt, SourceURL: sourceURL})
		}
		themes[theme] = stat
	}
	return themes
}
