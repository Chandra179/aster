package news

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

//go:embed environment.json
var environment []byte

type rule struct {
	Name     string
	Words    []string
	patterns []*regexp.Regexp
}

var rules []rule

func init() {
	if err := json.Unmarshal(environment, &rules); err != nil {
		panic(err)
	}
	for i, r := range rules {
		for _, word := range r.Words {
			suffix := `s?\b`
			switch word {
			case "negotiat", "decarbonis", "decarboniz", "cop1", "cop2", "cop3":
				suffix = ""
			}
			rules[i].patterns = append(rules[i].patterns, regexp.MustCompile(`\b`+regexp.QuoteMeta(word)+suffix))
		}
	}
}

func envTopics(title, description string) []string {
	type result struct {
		name  string
		score int
	}
	title, description = strings.ToLower(title), strings.ToLower(description)
	var scores []result
	for _, r := range rules {
		headline, summary := 0, 0
		for _, pattern := range r.patterns {
			headline += len(pattern.FindAllStringIndex(title, -1))
			if summary < 3 {
				summary += len(pattern.FindAllStringIndex(description, 3))
			}
		}
		if score := 3*headline + min(3, summary); score > 0 {
			scores = append(scores, result{r.Name, score})
		}
	}
	if len(scores) == 0 {
		return []string{"Other"}
	}
	slices.SortStableFunc(scores, func(a, b result) int { return b.score - a.score })
	out := []string{scores[0].name}
	if len(scores) > 1 && scores[1].score >= 3 && scores[1].score*2 >= scores[0].score {
		out = append(out, scores[1].name)
	}
	return out
}
