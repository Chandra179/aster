// Package jobanalysis groups source quotes by their role in a job posting.
package jobanalysis

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

type Analysis struct {
	Duties                  []string `json:"duties"`
	RequiredQualifications  []string `json:"required_qualifications"`
	PreferredQualifications []string `json:"preferred_qualifications"`
	Version                 int      `json:"version"`
}

const (
	duties    = "duties"
	required  = "required_qualifications"
	preferred = "preferred_qualifications"
	other     = "other"
)

//go:embed rules.json
var ruleJSON []byte

var rules struct {
	Headings            map[string][]string
	Action              string
	Ignore              string
	Required            string
	Preferred           string
	PreferredEnding     string `json:"preferred_ending"`
	Imperative          string
	ExplicitRequirement string `json:"explicit_requirement"`
	Scoring             struct {
		Section, Action, Imperative, Requirement, Preference int
		ExplicitRequirement                                  int `json:"explicit_requirement"`
	}
	Version int
}

var (
	headings                                                                           map[string]string
	imperative, explicitRequirement                                                    *regexp.Regexp
	heading, actionPattern, requiredPattern, preferredPattern, preferredEnding, ignore *regexp.Regexp
	space                                                                              = regexp.MustCompile("[ \t]+")
	leader                                                                             = regexp.MustCompile(`^[ \t#*_•▪■●‧・–—+【\[\p{So}\p{Sk}\x{FE0F}\x{200D}-]*(?:(?:[0-9]+|[IVX]+)[.)、][ \t]*)?`)
	decoration                                                                         = regexp.MustCompile(`^[ \t*_\]】|｜]*(?:[（(][^)）\n]{1,70}[)）][ \t*_]*)?`)
	labelPunctuation                                                                   = regexp.MustCompile("^[:：?？]")
	clauseBoundary                                                                     = regexp.MustCompile(`[.!?;:。！？；：/]\s*$`)
	uppercase                                                                          = regexp.MustCompile(`^[\p{Lu}\p{Nd}]`)
	futureDuty                                                                         = regexp.MustCompile(`(?i)^(?:in this role,? +)?you(?:['’]ll| will)\b`)
	contact                                                                            = regexp.MustCompile(`(?i)^(?:https?://|mailto:|(?:contact|phone|email|zalo|whatsapp|apply)\s*:)`)
	separator                                                                          = regexp.MustCompile("[.!?;][ \t]+|[。！？；][ \t]*")
	fieldPrefix                                                                        = regexp.MustCompile("^[^:：]{1,36}[:：][ \t]*")
	letter                                                                             = regexp.MustCompile(`\p{L}`)
	comments                                                                           = regexp.MustCompile("(?s)<!--.*?-->")
)

func canonical(label string) string {
	return space.ReplaceAllString(strings.ReplaceAll(strings.ToLower(label), "’", "'"), " ")
}

// HeadingCategory returns the section type for a standalone source label.
func HeadingCategory(label string) string {
	return headings[canonical(strings.Trim(label, "#* \t–—-:：?？"))]
}

func init() {
	if err := json.Unmarshal(ruleJSON, &rules); err != nil {
		panic(err)
	}
	headings = make(map[string]string)
	var names []string
	for category, labels := range rules.Headings {
		for _, label := range labels {
			key := canonical(label)
			headings[key] = category
			names = append(names, key)
		}
	}
	slices.SortFunc(names, func(a, b string) int { return len(b) - len(a) })
	for i, name := range names {
		names[i] = strings.NewReplacer(" ", "[ \t]+", "'", "['’]").Replace(regexp.QuoteMeta(name))
	}
	heading = regexp.MustCompile("(?i)" + strings.Join(names, "|"))
	actionPattern = regexp.MustCompile("(?i)^(?:" + rules.Action + ")")
	requiredPattern = regexp.MustCompile("(?i)^(?:" + rules.Required + ")")
	preferredPattern = regexp.MustCompile("(?i)^(?:" + rules.Preferred + ")")
	preferredEnding = regexp.MustCompile("(?i)" + rules.PreferredEnding)
	imperative = regexp.MustCompile("(?i)" + rules.Imperative)
	explicitRequirement = regexp.MustCompile("(?i)" + rules.ExplicitRequirement)
	ignore = regexp.MustCompile("(?i)" + rules.Ignore)
}

// Keep weights and conflict resolution aligned with job-analysis-extractor.ts.
func classify(section, quote, content string) string {
	w := rules.Scoring
	task := section != "required_skills" && (actionPattern.MatchString(quote) || actionPattern.MatchString(content))
	if section == required && task && futureDuty.MatchString(quote) {
		return ""
	}
	var duty, need, bonus int
	switch section {
	case duties:
		duty = w.Section
	case required, "required_skills":
		need = w.Section
	case preferred:
		bonus = w.Section
	}
	if task {
		duty += w.Action
	}
	if task && imperative.MatchString(content) {
		duty += w.Imperative
	}
	if requiredPattern.MatchString(quote) || requiredPattern.MatchString(content) {
		need += w.Requirement
	}
	explicit := explicitRequirement.MatchString(quote)
	if explicit {
		need += w.ExplicitRequirement
	}
	if preferredPattern.MatchString(quote) || preferredEnding.MatchString(quote) {
		bonus += w.Preference
	}
	switch {
	case bonus > 0 && !explicit && (section == preferred || bonus > duty):
		return preferred
	case need > duty:
		return required
	case duty > need:
		return duties
	}
	return ""
}

// Extract keeps source wording and ignores text that cannot be assigned to a category.
func Extract(text string) Analysis {
	result := Analysis{Version: rules.Version, Duties: []string{}, RequiredQualifications: []string{}, PreferredQualifications: []string{}}
	explicitDuties := []string{}
	seen := make(map[string]bool)
	section := ""
	read := func(raw string) {
		quote := strings.TrimSpace(strings.TrimRight(leader.ReplaceAllString(strings.TrimSpace(raw), ""), "*_"))
		if section == other || contact.MatchString(quote) || ignore.MatchString(quote) || !letter.MatchString(quote) {
			return
		}
		content := fieldPrefix.ReplaceAllString(quote, "")
		category := classify(section, quote, content)
		var quotes *[]string
		switch category {
		case preferred:
			quotes = &result.PreferredQualifications
		case required:
			quotes = &result.RequiredQualifications
		case duties:
			quotes = &result.Duties
			if section == duties {
				quotes = &explicitDuties
			}
		default:
			return
		}
		if runes := []rune(quote); len(runes) > 400 {
			quote = strings.TrimSpace(string(runes[:400]))
		}
		key := category + ":" + strings.TrimRight(canonical(quote), ".!。！")
		if len(*quotes) < 20 && !seen[key] {
			seen[key] = true
			*quotes = append(*quotes, quote)
		}
	}
	readClauses := func(content string) {
		start := 0
		for _, sep := range separator.FindAllStringIndex(content, -1) {
			_, size := utf8.DecodeRuneInString(content[sep[0]:])
			read(content[start : sep[0]+size])
			start = sep[1]
		}
		read(content[start:])
	}

	text = strings.NewReplacer("\r\n", "\n", "\r", "\n", "•", "\n", "▪", "\n", "■", "\n", "●", "\n").Replace(comments.ReplaceAllString(text, ""))
	for raw := range strings.SplitSeq(text, "\n") {
		line := leader.ReplaceAllString(raw, "")
		start := 0
		for _, match := range heading.FindAllStringIndex(line, -1) {
			if match[0] < start {
				continue
			}
			before := line[start:match[0]]
			if strings.TrimSpace(before) != "" && !clauseBoundary.MatchString(before) {
				continue
			}
			suffix := decoration.FindString(line[match[1]:])
			after := line[match[1]+len(suffix):]
			label := labelPunctuation.FindString(after)
			name := canonical(line[match[0]:match[1]])
			if label == "" && after != "" && !strings.HasPrefix(after, "/") && !strings.HasPrefix(after, "／") &&
				((suffix == "" && !strings.HasSuffix(name, "achieve")) || !uppercase.MatchString(after)) {
				continue
			}
			readClauses(before)
			next := headings[name]
			if next != "skills" {
				section = next
			} else if section == required || section == "required_skills" {
				section = "required_skills"
			} else if section != preferred {
				section = other
			}
			start = match[1] + len(suffix) + len(label)
			if name == "your journey as a" && label == "" {
				start = len(line)
			}
		}
		readClauses(line[start:])
	}
	combined := append(explicitDuties, result.Duties...)
	result.Duties = combined[:min(len(combined), 20)]
	return result
}
