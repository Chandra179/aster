package jobs

import (
	_ "embed"
	"encoding/json"
	"slices"
	"strings"
	"unicode"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

//go:embed locations.json
var locationData []byte

type locationFilter struct {
	Codes []string
	Terms []string
	words []string
	Exact bool
}

var locationFilters = func() map[string]locationFilter {
	var filters map[string]locationFilter
	if err := json.Unmarshal(locationData, &filters); err != nil {
		panic(err)
	}
	for name, filter := range filters {
		for _, term := range filter.Terms {
			filter.words = append(filter.words, locationWords(term))
		}
		filters[name] = filter
	}
	return filters
}()

func locationWords(value string) string {
	words := strings.FieldsFunc(strings.ToLower(value), func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune(",.;/-()[]|–—", r)
	})
	return " " + strings.Join(words, " ") + " "
}

func (filter locationFilter) matches(job *aggregator.Job) bool {
	if slices.Contains(filter.Codes, strings.ToUpper(strings.TrimSpace(job.Location))) {
		return true
	}
	for _, country := range job.EligibleCountries {
		country = strings.TrimSpace(country)
		if slices.Contains(filter.Codes, strings.ToUpper(country)) || slices.Contains(filter.Terms, strings.ToLower(country)) {
			return true
		}
	}
	location := locationWords(job.Location)
	if filter.Exact {
		return slices.Contains(filter.words, location)
	}
	return slices.ContainsFunc(filter.words, func(term string) bool { return strings.Contains(location, term) })
}
