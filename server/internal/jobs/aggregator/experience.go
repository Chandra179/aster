package aggregator

import (
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/Chandra179/aster/server/internal/jobs/jobanalysis"
)

const MaxExperienceMonths = 1200

const (
	overallExperience     = "overall"
	specializedExperience = "specialized"
	requiredExperience    = "required"
	preferredExperience   = "preferred"
	unspecifiedExperience = "unspecified"
)

const durationNumber = `(?:[0-9]{1,3}(?:\.[0-9]{1,2})?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`
const softwareDiscipline = `(?:full[- ]stack|front[- ]end|back[- ]end|mobile|platform)`
const broadExperience = `(?:(?:software|` + softwareDiscipline + `(?: software)?)[- ](?:engineering|development)|programming|web development|data engineering|data science|product management|project management|customer support|the industry)`

var (
	experienceClauses = regexp.MustCompile(`[.;!?][\t ]+|[\r\n•]+`)
	experienceTerms   = regexp.MustCompile(`(?i)\b(?:experience|years?|yrs?|months?|mos?)\b`)
	duration          = regexp.MustCompile(`\b(` + durationNumber + `)(?:\s*(?:[-–—]|\bto\b)\s*(` + durationNumber + `))?\s*\+?\s*(years?|yrs?|months?|mos?)\b(?:\s*\+)?`)
	experienceAfter   = regexp.MustCompile(`^['’]?\s+(?:or more\s+)?(?:of\s+)?((?:[\p{L}][\p{L}/-]*\s+){0,6}?)experience\b`)
	experienceBefore  = regexp.MustCompile(`\bexperience\s*(?:(?:required|of)\s*)?[:=]?\s*$`)
	generalExperience = regexp.MustCompile(`^(?:(?:professional|relevant|related|prior|previous|industry|commercial|work|working|full[- ]time|hands[- ]on|demonstrated)(?:\s+|$))*(?:` + broadExperience + `|software)?$`)
	scopedExperience  = regexp.MustCompile(`^\s+(?:(?:in|with|using|as|of)(?:,\s*|\s+)(?:(?:a|an)\s+)?|(?:working\s+(?:with|in|on)|building|developing|managing|designing|implementing|leading|writing|operating)(?:,\s*|\s+))`)
	broadScope        = regexp.MustCompile(`^(?:` + broadExperience + `|software (?:engineer|developer)|data (?:engineer|scientist)|product manager|project manager|related field|relevant roles?|similar (?:[\p{L}-]+\s+){0,4}roles?)\b`)
	implicitOverall   = regexp.MustCompile(`^\s+(?:in|of|working in|as (?:a|an))\s+(?:` + broadExperience + `|software (?:engineer|developer))\b`)
	preferredBefore   = regexp.MustCompile(`\b(?:preferred|ideally|desirable|bonus(?: points)?|nice[- ]to[- ]have)(?:\s+with)?\s*[:,(]?\s*$`)
	preferredAfter    = regexp.MustCompile(`(?:^|[\s,(])(?:preferred|desirable|a plus|nice[- ]to[- ]have|optional)\b(?:\s*[,(\-–—]?\s*(?:but\s+)?not\s+(?:required|mandatory|necessary))?[\s).,!]*$`)
	maximumBefore     = regexp.MustCompile(`\b(?:up to|at most|maximum(?: of)?|(?:no|not) more than|no greater than|less than)\s*$`)
	alternative       = regexp.MustCompile(`\bor\s+(?:equivalent\b|(?:a\s+)?(?:bachelor['’]s|master['’]s|college|university)\s+degree\b|(?:at least\s+)?` + durationNumber + `\s*\+?\s*(?:years?|yrs?|months?|mos?)\b)`)
	noExperience      = regexp.MustCompile(`\bno (?:(?:prior|previous|professional|work)\s+)*experience (?:is )?(?:required|needed|necessary)\b`)
	employerClaim     = regexp.MustCompile(`\b(?:we (?:have|bring)|our (?:team|staff|company|founders) (?:has|have|brings?))\b`)
	compensation      = regexp.MustCompile(`\b(?:compensation range|salary range|base salary)\b`)
)

func structuredExperience(row record) *int {
	const key = "experienceRequirements"
	if strings.EqualFold(row.text(key), "no requirements") {
		zero := 0
		return &zero
	}
	months, err := strconv.ParseFloat(row.text(key+".monthsOfExperience"), 64)
	if err != nil || !(months >= 0 && months <= MaxExperienceMonths) {
		return nil
	}
	value := int(math.Ceil(months))
	return &value
}

func extractExperience(title, description string, structured *int) *Experience {
	result := Experience{MinimumRequiredMonths: structured}
	if structured != nil {
		result.Requirements = append(result.Requirements, ExperienceRequirement{
			MinMonths: *structured, Scope: overallExperience, Level: requiredExperience,
			Source: "structured", Evidence: "experienceRequirements",
		})
	}
	if !experienceTerms.MatchString(description) {
		if structured == nil {
			return nil
		}
		return &result
	}
	title = strings.ToLower(title)
	section := ""
	for _, text := range experienceClauses.Split(description, -1) {
		clause := strings.Join(strings.Fields(text), " ")
		label, detail, _ := strings.Cut(clause, ":")
		if level, ok := experienceSection(label); ok {
			section = level
			clause = strings.TrimSpace(detail)
		}
		if !experienceTerms.MatchString(clause) {
			continue
		}
		for _, requirement := range clauseExperience(title, clause, section) {
			result.Requirements = append(result.Requirements, requirement)
			if structured == nil && requirement.Scope == overallExperience && requirement.Level == requiredExperience &&
				(result.MinimumRequiredMonths == nil || requirement.MinMonths > *result.MinimumRequiredMonths) {
				minimum := requirement.MinMonths
				result.MinimumRequiredMonths = &minimum
			}
		}
	}
	if len(result.Requirements) == 0 {
		return nil
	}
	return &result
}

func experienceSection(label string) (string, bool) {
	if strings.EqualFold(strings.Trim(label, "#* \t–—-"), "required") {
		return requiredExperience, true
	}
	switch jobanalysis.HeadingCategory(label) {
	case "preferred_qualifications":
		return preferredExperience, true
	case "required_qualifications":
		return requiredExperience, true
	case "other":
		return unspecifiedExperience, true
	case "duties", "overview":
		return "", true
	}
	return "", false
}

func clauseExperience(title, evidence, section string) []ExperienceRequirement {
	clause := strings.ToLower(evidence)
	if employerClaim.MatchString(clause) {
		return nil
	}
	var result []ExperienceRequirement
	if match := noExperience.FindStringIndex(clause); match != nil && section != unspecifiedExperience && !scopedExperience.MatchString(clause[match[1]:]) {
		result = append(result, ExperienceRequirement{
			Scope: overallExperience, Level: requiredExperience, Evidence: evidence, Source: "description",
		})
	}
	matches := duration.FindAllStringSubmatchIndex(clause, -1)
	hasAlternative := alternative.MatchString(clause)
	for i, match := range matches {
		start, end := 0, len(clause)
		if i > 0 {
			start = matches[i-1][1]
		}
		if i+1 < len(matches) {
			end = matches[i+1][0]
		}
		before, after := clause[start:match[0]], clause[match[1]:end]
		scope, ok := experienceScope(title, before, after)
		if !ok || maximumBefore.MatchString(before) {
			continue
		}
		unit := clause[match[6]:match[7]]
		minimum, ok := experienceMonths(clause[match[2]:match[3]], unit)
		if !ok {
			continue
		}
		var maximum *int
		if match[4] >= 0 {
			value, valid := experienceMonths(clause[match[4]:match[5]], unit)
			if !valid || value < minimum {
				continue
			}
			maximum = &value
		}
		level := requiredExperience
		switch {
		case section == preferredExperience || preferredBefore.MatchString(before) || preferredAfter.MatchString(after):
			level = preferredExperience
		case hasAlternative || section == unspecifiedExperience || compensation.MatchString(clause):
			level = unspecifiedExperience
		}
		result = append(result, ExperienceRequirement{
			MinMonths: minimum, MaxMonths: maximum, Scope: scope, Level: level, Evidence: evidence, Source: "description",
		})
	}
	return result
}

func experienceScope(title, before, after string) (string, bool) {
	if match := experienceAfter.FindStringSubmatch(after); match != nil {
		qualifier := strings.TrimSpace(match[1])
		if strings.Contains(" "+qualifier+" ", " and ") || strings.Contains(" "+qualifier+" ", " or ") {
			return "", false
		}
		if !generalExperience.MatchString(qualifier) {
			return specializedExperience, true
		}
		if scope := scopedExperience.FindStringIndex(after[len(match[0]):]); scope != nil {
			context := after[len(match[0])+scope[1]:]
			if !broadScope.MatchString(context) && !strings.HasPrefix(context, title+" ") && context != title {
				return specializedExperience, true
			}
		}
		return overallExperience, true
	}
	if experienceBefore.MatchString(before) {
		if prefix, _, ok := strings.Cut(before, "experience"); ok && generalExperience.MatchString(strings.TrimSpace(prefix)) {
			return overallExperience, true
		}
		return specializedExperience, true
	}
	if implicitOverall.MatchString(after) {
		return overallExperience, true
	}
	return "", false
}

func experienceMonths(number, unit string) (int, bool) {
	value, err := strconv.ParseFloat(number, 64)
	if err != nil {
		for i, word := range []string{"zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"} {
			if number == word {
				value = float64(i)
				break
			}
		}
	}
	if strings.HasPrefix(unit, "y") {
		value *= 12
	}
	return int(math.Round(value)), value <= MaxExperienceMonths
}
