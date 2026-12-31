package news

import (
	"regexp"
	"strings"
	"time"

	"github.com/Chandra179/aster/server/internal/content"
)

var tokens = regexp.MustCompile(`[\p{L}\p{N}]+`)
var disruption = regexp.MustCompile(`(?i)\b(evacuation order|mandatory evacuation|public health emergency|boil water advisory|tsunami warning|perintah evakuasi|peringatan tsunami)\b`)

func terms(title string) map[string]bool {
	set := map[string]bool{}
	for _, word := range tokens.FindAllString(strings.ToLower(title), -1) {
		if len(word) >= 3 && !strings.Contains(" the for with from after and amid new yang dari dan says ", " "+word+" ") {
			set[word] = true
		}
	}
	return set
}
func related(a, b map[string]bool) bool {
	hits := 0
	for t := range a {
		if b[t] {
			hits++
		}
	}
	return hits >= 3 && hits*10 >= 6*max(len(a), len(b))
}

// Inputs are newest first. Collapse repeated coverage only in the 48h story lane.
// Keep original article links and discount identical syndicated headlines.
func stories(items []content.Item, now time.Time) []content.Item {
	out := []content.Item{}
	words := make([]map[string]bool, len(items))
	used := make([]bool, len(items))
	for i, it := range items {
		words[i] = terms(it.Title)
	}
	for i, it := range items {
		if used[i] {
			continue
		}
		if now.Sub(it.Published) > 48*time.Hour || it.Details["lane"] == "blogs" {
			out = append(out, it)
			continue
		}
		links := map[string]string{it.Source: it.URL}
		titles := map[string]bool{strings.ToLower(it.Title): true}
		independent := 0
		if it.Details["trust"] != "state" && it.Details["trust"] != "promotional" {
			independent++
		}
		for j := i + 1; j < len(items); j++ {
			other := items[j]
			if now.Sub(other.Published) > 48*time.Hour {
				break
			}
			if used[j] || other.Details["lane"] != it.Details["lane"] || !related(words[i], words[j]) {
				continue
			}
			used[j] = true
			title := strings.ToLower(other.Title)
			if _, exists := links[other.Source]; exists || titles[title] {
				continue
			}
			links[other.Source] = other.URL
			titles[title] = true
			if other.Details["trust"] != "state" && other.Details["trust"] != "promotional" && now.Sub(other.Published) <= 24*time.Hour {
				independent++
			}
		}
		it.Details["coverage"] = links
		it.Details["credible"] = independent >= 2 && it.Details["trust"] != "state" && it.Details["trust"] != "promotional"
		it.Details["impact"] = disruption.MatchString(it.Title) && now.Sub(it.Published) < 24*time.Hour
		if len(links) > 1 {
			it.Score = float64(len(links)) / (1 + max(0, now.Sub(it.Published).Hours())/12)
		}
		out = append(out, it)
	}
	return out
}
