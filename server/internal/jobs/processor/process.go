// Package processor extracts and stores hiring signals from normalized postings.
package processor

import (
	"regexp"
	"strings"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/jobanalysis"
)

const SoftwareEngineer = "software-engineer"
const AllJobs = "all"

var softwareEngineerTitle = regexp.MustCompile(`(?i)\b(?:software engineers?|swe)\b`)

var skillPatterns = []struct {
	pattern *regexp.Regexp
	name    string
}{
	{regexp.MustCompile(`(?i)\b(?:aws|amazon web services)\b`), "AWS"},
	{regexp.MustCompile(`(?i)\b(?:microsoft )?azure\b`), "Azure"},
	{regexp.MustCompile(`(?i)\bc#(?:$|[^\p{L}\p{N}_])`), "C#"},
	{regexp.MustCompile(`(?i)\bc\+\+(?:$|[^\p{L}\p{N}_])`), "C++"},
	{regexp.MustCompile(`(?i)\bdocker\b`), "Docker"},
	{regexp.MustCompile(`(?i)\b(?:gcp|google cloud(?: platform)?)\b`), "Google Cloud"},
	{regexp.MustCompile(`(?i)\b(?:golang|go (?:programming|language)|(?:written in|experience (?:with|in)) go)\b`), "Go"},
	{regexp.MustCompile(`(?i)\bjava\b`), "Java"},
	{regexp.MustCompile(`(?i)\b(?:javascript|ecmascript)\b`), "JavaScript"},
	{regexp.MustCompile(`(?i)\bkafka\b`), "Kafka"},
	{regexp.MustCompile(`(?i)\b(?:kubernetes|k8s)\b`), "Kubernetes"},
	{regexp.MustCompile(`(?i)\bmysql\b`), "MySQL"},
	{regexp.MustCompile(`(?i)\b(?:postgres(?:ql)?|pgsql)\b`), "PostgreSQL"},
	{regexp.MustCompile(`(?i)\bpython\b`), "Python"},
	{regexp.MustCompile(`\b(?:React|(?i:react[. ]?js))\b`), "React"},
	{regexp.MustCompile(`(?i)\bredis\b`), "Redis"},
	{regexp.MustCompile(`(?i)\bsql\b`), "SQL"},
	{regexp.MustCompile(`(?i)\bterraform\b`), "Terraform"},
	{regexp.MustCompile(`(?i)\b(?:typescript|type script)\b`), "TypeScript"},
}

type PostingSignals struct {
	Responsibilities            map[string]string `json:"responsibilities,omitempty"`
	Experience                  map[string]string `json:"experience,omitempty"`
	RequiredEducation           map[string]string `json:"required_education,omitempty"`
	PreferredEducation          map[string]string `json:"preferred_education,omitempty"`
	RequiredQualifications      map[string]string `json:"required_qualifications,omitempty"`
	PreferredQualifications     map[string]string `json:"preferred_qualifications,omitempty"`
	Skills                      []string          `json:"skills,omitempty"`
	HasDescription              bool              `json:"has_description"`
	HasResponsibilityCandidates bool              `json:"has_responsibility_candidates"`
	RecruitmentChecked          bool              `json:"recruitment_checked,omitempty"`
}

// Process extracts skill mentions and source excerpts for duties and qualifications.
func Process(job aggregator.Job) PostingSignals {
	return extract(job, false)
}

func extract(job aggregator.Job, byRole bool) PostingSignals {
	text := job.DescriptionSections
	if text == "" {
		text = job.Description
	}
	if strings.Contains(text, "<") || strings.Contains(text, "&lt;") {
		text = aggregator.DescriptionBlocks(text)
	}
	result := PostingSignals{HasDescription: strings.TrimSpace(text) != ""}
	if !result.HasDescription {
		return result
	}
	for _, skill := range skillPatterns {
		if skill.pattern.MatchString(text) {
			result.Skills = append(result.Skills, strings.ReplaceAll(strings.ToLower(skill.name), " ", "-"))
		}
	}
	analysis := job.Analysis
	if analysis == nil {
		extracted := jobanalysis.Extract(text)
		analysis = &extracted
	}
	if byRole {
		for _, skill := range roleSkills {
			if skill.pattern.MatchString(text) {
				result.Skills = append(result.Skills, skill.name)
			}
		}
		result.RecruitmentChecked = true
		if hasRecruitmentEvidence(analysis) {
			result.Skills = append(result.Skills, "Recruitment")
		}
		return result
	}
	result.HasResponsibilityCandidates = len(analysis.Duties) > 0
	result.Responsibilities = themeQuotes(analysis.Duties, responsibilityThemes)
	result.RequiredEducation = educationQuotes(analysis.RequiredQualifications)
	result.PreferredEducation = educationQuotes(analysis.PreferredQualifications)
	result.Experience = experienceQuotes(job.Experience)
	result.RequiredQualifications = themeQuotes(analysis.RequiredQualifications, qualificationThemes)
	result.PreferredQualifications = themeQuotes(analysis.PreferredQualifications, qualificationThemes)
	return result
}

func RoleSkills(job aggregator.Job) []string { return extract(job, true).Skills }
