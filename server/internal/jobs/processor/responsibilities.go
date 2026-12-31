package processor

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"
)

type themePattern struct {
	pattern *regexp.Regexp
	key     string
	label   string
}

//go:embed responsibility-themes.json
var responsibilityRules []byte

//go:embed education-themes.json
var educationRules []byte

var responsibilityThemes = loadThemes(responsibilityRules)
var educationThemes = loadThemes(educationRules)

func loadThemes(data []byte) []themePattern {
	var rules [][3]string
	if err := json.Unmarshal(data, &rules); err != nil {
		panic(err)
	}
	themes := make([]themePattern, 0, len(rules))
	for _, rule := range rules {
		themes = append(themes, themePattern{key: rule[0], label: rule[1], pattern: regexp.MustCompile("(?i)" + rule[2])})
	}
	return themes
}

func themeQuotes(clauses []string, themes []themePattern) map[string]string {
	var quotes map[string]string
	for _, clause := range clauses {
		for _, theme := range themes {
			if _, matched := quotes[theme.key]; matched {
				continue
			}
			if span := theme.pattern.FindStringIndex(clause); span != nil {
				if quotes == nil {
					quotes = make(map[string]string)
				}
				quotes[theme.key] = excerpt(clause, span[0])
			}
		}
	}
	return quotes
}

func excerpt(clause string, matchStart int) string {
	const maxRunes = 280
	if utf8.RuneCountInString(clause) <= maxRunes {
		return clause
	}
	// A long flattened bullet list may contain a match well past its start.
	runes := []rune(clause[matchStart:])
	return strings.TrimSpace(string(runes[:min(maxRunes, len(runes))]))
}

func ResponsibilityLabels() map[string]string {
	labels := map[string]string{}
	for _, rule := range responsibilityThemes {
		labels[rule.key] = rule.label
	}
	return labels
}
