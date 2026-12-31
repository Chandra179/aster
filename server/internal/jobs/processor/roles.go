package processor

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"slices"
	"strings"

	"github.com/Chandra179/aster/server/internal/jobs/jobanalysis"
)

//go:embed roles.json
var roleDefinitions []byte

//go:embed role-skills.json
var extraSkills []byte

type namedPattern struct {
	pattern *regexp.Regexp
	name    string
}

var roles, roleSkills []namedPattern
var recruitmentPattern *regexp.Regexp
var separators = regexp.MustCompile("[^a-z0-9]+")

func init() {
	var definitions [][2]string
	if err := json.Unmarshal(roleDefinitions, &definitions); err != nil {
		panic(err)
	}
	for _, pair := range definitions {
		roles = append(roles, namedPattern{name: pair[0], pattern: regexp.MustCompile(`\b(?:` + pair[1] + `)\b`)})
	}
	var extra map[string]string
	if err := json.Unmarshal(extraSkills, &extra); err != nil {
		panic(err)
	}
	recruitmentPattern = regexp.MustCompile(`(?i)\b(?:` + extra["Recruitment"] + `)\b`)
	delete(extra, "Recruitment")
	for name, pattern := range extra {
		flags := "(?i)"
		if name == "Excel" {
			flags = ""
		}
		roleSkills = append(roleSkills, namedPattern{name: name, pattern: regexp.MustCompile(flags + `\b(?:` + pattern + `)\b`)})
	}
}

func hasRecruitmentEvidence(analysis *jobanalysis.Analysis) bool {
	for _, group := range [][]string{analysis.Duties, analysis.RequiredQualifications, analysis.PreferredQualifications} {
		for _, quote := range group {
			if recruitmentPattern.MatchString(quote) {
				return true
			}
		}
	}
	return false
}

func RoleName(title string) string {
	title, _, _ = strings.Cut(title, " @ ")
	normalized := separators.ReplaceAllString(strings.ToLower(title), " ")
	for _, role := range roles {
		if role.pattern.MatchString(normalized) {
			return role.name
		}
	}
	return ""
}

type roleSummary struct {
	Skills   map[string]int `json:"skill_counts"`
	Posts    int            `json:"posts"`
	Analyzed int            `json:"analyzed"`
}

func RoleOptions() []string {
	options := make([]string, len(roles))
	for i, r := range roles {
		options[i] = r.name
	}
	slices.Sort(options)
	return options
}
