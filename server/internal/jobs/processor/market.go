package processor

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

//go:embed market.json
var marketJSON []byte

var market struct {
	Functions, Industries [][2]string
	Companies             [][]string
	Version               int
}

type company struct {
	ID, Name, Industry, Method string
	Priority                   int
}

var aliases = map[string]company{}
var functions, industries, descriptions []namedPattern
var companySeparator = regexp.MustCompile(`[^\p{L}\p{N}]+`)
var legalSuffix = regexp.MustCompile(`(?: (?:tbk|inc|ltd|llc|corp|corporation|limited))+$`)

func normalized(s string) string {
	return strings.TrimSpace(separators.ReplaceAllString(strings.ToLower(s), " "))
}
func companyKey(s string) string {
	return legalSuffix.ReplaceAllString(strings.TrimPrefix(strings.TrimSpace(companySeparator.ReplaceAllString(strings.ToLower(s), " ")), "pt "), "")
}

func init() {
	if err := json.Unmarshal(marketJSON, &market); err != nil {
		panic(err)
	}
	for _, pair := range market.Functions {
		functions = append(functions, namedPattern{name: pair[0], pattern: regexp.MustCompile(`\b(?:` + pair[1] + `)\b`)})
	}
	for _, pair := range market.Industries {
		industries = append(industries, namedPattern{name: pair[0], pattern: regexp.MustCompile(`^(?:` + pair[1] + `)$`)})
		descriptions = append(descriptions, namedPattern{name: pair[0], pattern: regexp.MustCompile(`\b(?:we are|kami adalah|kami merupakan) (?:an? )?(?:leading )?(?:` + pair[1] + `)(?: company| provider| platform| manufacturer| firm| business| group|$)`)})
	}
	for _, row := range market.Companies {
		c := company{companyKey(row[0]), row[0], row[1], "alias", 2}
		aliases[c.ID] = c
		for _, alias := range row[2:] {
			aliases[companyKey(alias)] = c
		}
	}
}

func functionMatch(title string) string {
	value := normalized(title)
	for _, rule := range functions {
		if rule.pattern.MatchString(value) {
			return rule.name
		}
	}
	return ""
}

func jobFunction(job *aggregator.Job) string {
	title, _, _ := strings.Cut(job.Title, " @ ")
	if name := functionMatch(title); name != "" {
		return name
	}
	if job.Source == "jobicy" || job.Source == "himalayas" {
		found := ""
		for _, tag := range job.Tags {
			if name := functionMatch(tag); name != "" {
				if found != "" && found != name {
					return "Unknown"
				}
				found = name
			}
		}
		if found != "" {
			return found
		}
	}
	return "Unknown"
}

func employer(job *aggregator.Job) company {
	name := strings.TrimSpace(job.Company)
	if name == "" && job.Source == "greenhouse" {
		name = job.Board
	}
	key := companyKey(name)
	switch key {
	case "", "unknown", "anonymous", "confidential", "undisclosed", "company confidential":
		return company{Industry: "Unknown"}
	}
	c, ok := aliases[key]
	if !ok {
		c = company{key, name, "Unknown", "unknown", 0}
	}
	metadata := normalized(job.CompanyIndustry)
	for _, rule := range industries {
		if rule.pattern.MatchString(metadata) {
			return company{c.ID, c.Name, rule.name, "metadata", 3}
		}
	}
	if ok {
		return c
	}
	description := normalized(job.CompanyDescription)
	for _, rule := range descriptions {
		if rule.pattern.MatchString(description) {
			if c.Priority == 1 {
				return company{key, name, "Unknown", "unknown", 0}
			}
			c = company{key, name, rule.name, "description", 1}
		}
	}
	return c
}

func (d *dailyPayload) addMarket(function, industry string) {
	if d.FunctionCounts == nil {
		d.FunctionCounts = make(map[string]int)
		d.IndustryCounts = make(map[string]int)
	}
	d.ClassifiedPosts++
	d.FunctionCounts[function]++
	d.IndustryCounts[industry]++
}
