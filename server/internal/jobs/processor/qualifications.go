package processor

import (
	_ "embed"
	"strings"
)

//go:embed qualification-themes.json
var qualificationRules []byte

var qualificationThemes = loadQualificationThemes()

func loadQualificationThemes() []themePattern {
	themes := make([]themePattern, 0, len(skillPatterns))
	for _, skill := range skillPatterns {
		themes = append(themes, themePattern{key: strings.ReplaceAll(strings.ToLower(skill.name), " ", "-"), pattern: skill.pattern})
	}
	return append(themes, loadThemes(qualificationRules)...)
}
