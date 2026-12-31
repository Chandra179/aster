package processor

import (
	"regexp"
	"strconv"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

var waivedDegree = regexp.MustCompile(`(?i)\b(?:no degree|degree (?:is )?not required)\b`)

func educationQuotes(clauses []string) map[string]string {
	var eligible []string
	for _, clause := range clauses {
		if !waivedDegree.MatchString(clause) {
			eligible = append(eligible, clause)
		}
	}
	quotes := themeQuotes(eligible, educationThemes)
	if len(quotes) > 1 {
		delete(quotes, "degree")
	}
	return quotes
}

func experienceQuotes(exp *aggregator.Experience) map[string]string {
	if exp == nil || exp.MinimumRequiredMonths == nil {
		return nil
	}
	months := *exp.MinimumRequiredMonths
	evidence := "Employer minimum of " + strconv.Itoa(months) + " months"
	for _, r := range exp.Requirements {
		if r.Level == "required" && r.Scope == "overall" && r.MinMonths == months {
			if r.Source == "description" {
				evidence = r.Evidence
			}
			break
		}
	}
	band := "eight"
	switch {
	case months == 0:
		band = "none"
	case months < 12:
		band = "under-one"
	case months < 36:
		band = "one"
	case months < 60:
		band = "three"
	case months < 96:
		band = "five"
	}
	return map[string]string{band: excerpt(evidence, 0)}
}
