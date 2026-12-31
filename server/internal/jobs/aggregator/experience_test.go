package aggregator

import (
	"reflect"
	"testing"

	"github.com/Chandra179/aster/server/internal/jobs/client"
)

func TestExtractExperience(t *testing.T) {
	for _, test := range []struct {
		name         string
		description  string
		scope        string
		level        string
		minimum      int
		first        int
		maximum      int
		requirements int
	}{
		{name: "plus before unit", description: "3+ years of professional software development experience", minimum: 36, first: 36, requirements: 1, scope: "overall", level: "required"},
		{name: "plus after unit", description: "3 years+ of experience", minimum: 36, first: 36, requirements: 1, scope: "overall", level: "required"},
		{name: "range", description: "Minimum requirements\n2 – 6 years of industry software engineering experience (does not include internships or co-ops)", minimum: 24, first: 24, maximum: 72, requirements: 1, scope: "overall", level: "required"},
		{name: "months", description: "At least 36 months of experience as a software engineer.", minimum: 36, first: 36, requirements: 1, scope: "overall", level: "required"},
		{name: "word and abbreviated unit", description: "Three yrs of experience in software engineering", minimum: 36, first: 36, requirements: 1, scope: "overall", level: "required"},
		{name: "fractional years", description: "1.5 years of work experience", minimum: 18, first: 18, requirements: 1, scope: "overall", level: "required"},
		{name: "reverse order", description: "Professional experience required: 4 years", minimum: 48, first: 48, requirements: 1, scope: "overall", level: "required"},
		{name: "explicit zero", description: "No prior experience required.", minimum: 0, requirements: 1, scope: "overall", level: "required"},
		{name: "preferred section", description: "Preferred Qualifications:\n5+ years of experience", minimum: -1, first: 60, requirements: 1, scope: "overall", level: "preferred"},
		{name: "preferred inline", description: "3 years of experience preferred", minimum: -1, first: 36, requirements: 1, scope: "overall", level: "preferred"},
		{name: "preferred but not required", description: "5 years of experience preferred but not required", minimum: -1, first: 60, requirements: 1, scope: "overall", level: "preferred"},
		{name: "preferred parenthetical after a real minimum", description: "5 years of experience preferred (but not required).\n3 years of experience required.", minimum: 36, first: 60, requirements: 2, scope: "overall", level: "preferred"},
		{name: "skill specific", description: "3 years of experience with Go", minimum: -1, first: 36, requirements: 1, scope: "specialized", level: "required"},
		{name: "alternative", description: "3 years of experience or equivalent education", minimum: -1, first: 36, requirements: 1, scope: "overall", level: "unspecified"},
		{name: "degree alternative", description: "5 years of development experience or a bachelor’s degree", minimum: -1, first: 60, requirements: 1, scope: "specialized", level: "unspecified"},
		{name: "independent requirements", description: "5 years of software engineering experience and 2 years of Python experience", minimum: 60, first: 60, requirements: 2, scope: "overall", level: "required"},
		{name: "implied overall plus specialized", description: "8+ years in software development, 3+ years experience of development with Ruby on Rails", minimum: 96, first: 96, requirements: 2, scope: "overall", level: "required"},
		{name: "salary conditions", description: "Compensation: For this senior role, with 8+ years of experience, the compensation range is $5,000 - $9,500 USD per month.\nWhat We Look For: At least 7 years of full-stack software engineering experience", minimum: 84, first: 96, requirements: 2, scope: "overall", level: "unspecified"},
		{name: "strictest overall", description: "3 years of experience required.\n5 years of industry experience required.", minimum: 60, first: 36, requirements: 2, scope: "overall", level: "required"},
		{name: "unrelated number", description: "We are 3 years old and value your experience. We work 3 days a week.", minimum: -1},
		{name: "employer experience", description: "Our team has over 10 years of software development experience.", minimum: -1},
		{name: "experience in a specific skill only explicitly optional", description: "No experience required with Go.", minimum: -1},
		{name: "upper limit", description: "Up to 3 years of experience", minimum: -1},
		{name: "live new grad upper limit", description: "New grad candidates should have no more than 18 months of professional experience (excluding internship experience).", minimum: -1},
		{name: "full stack role experience", description: "5+ years of full stack engineering experience", minimum: 60, first: 60, requirements: 1, scope: "overall", level: "required"},
		{name: "hyphenated role experience", description: "3+ years of professional software-development experience", minimum: 36, first: 36, requirements: 1, scope: "overall", level: "required"},
		{name: "specialized after punctuation", description: "1+ years of experience working with, at, or selling to AI companies", minimum: -1, first: 12, requirements: 1, scope: "specialized", level: "required"},
		{name: "backward range", description: "6–2 years of experience", minimum: -1},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := extractExperience("Software Engineer", test.description, nil)
			if test.requirements == 0 {
				if got != nil {
					t.Fatalf("unexpected experience: %+v", got)
				}
				return
			}
			if got == nil || len(got.Requirements) != test.requirements {
				t.Fatalf("expected %d requirements, got %+v", test.requirements, got)
			}
			var want *int
			if test.minimum >= 0 {
				want = &test.minimum
			}
			if !reflect.DeepEqual(got.MinimumRequiredMonths, want) {
				t.Fatalf("expected minimum %d, got %+v", test.minimum, got.Requirements)
			}
			first := got.Requirements[0]
			if first.MinMonths != test.first || first.Scope != test.scope || first.Level != test.level || first.Evidence == "" ||
				(test.maximum == 0 && first.MaxMonths != nil) ||
				(test.maximum != 0 && (first.MaxMonths == nil || *first.MaxMonths != test.maximum)) {
				t.Fatalf("unexpected requirement: %+v", first)
			}
		})
	}
}

func TestNormalizeLeverQualifications(t *testing.T) {
	var row record
	err := decodeJSON([]byte(`{
		"id": "test", "text": "Software Engineer", "hostedUrl": "https://jobs.lever.co/example/test",
		"descriptionPlain": "Build dependable systems.\nWork with a small team.",
		"lists": [
			{"text": "Preferred qualifications", "content": "<ul><li>5 years of experience</li></ul>"},
			{"text": "What We Require", "content": "<ul><li>3 years of software engineering experience</li><li>Go &amp; SQLite</li></ul><script>ignored</script>"}
		]
	}`), &row)
	if err != nil {
		t.Fatal(err)
	}
	job, ok := normalizeRecord("lever", "example", row, nil)
	const wantDescription = "Build dependable systems.\nWork with a small team.\n\nPreferred qualifications\n5 years of experience\n\nWhat We Require\n3 years of software engineering experience\n\nGo & SQLite"
	if !ok || job.Description != wantDescription {
		t.Fatalf("unexpected Lever description: %q", job.Description)
	}
	if job.Experience == nil || job.Experience.MinimumRequiredMonths == nil || *job.Experience.MinimumRequiredMonths != 36 {
		t.Fatalf("expected a 36-month required minimum, got %+v", job.Experience)
	}
}

func TestNormalizeExperience(t *testing.T) {
	var row record
	err := decodeJSON([]byte(`{
		"id": 42, "title": "Software Engineer", "absolute_url": "https://example.com/jobs/42",
		"experienceRequirements": {"monthsOfExperience": 36},
		"content": "&lt;h2&gt;Minimum requirements&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;5 years of software engineering experience&lt;/li&gt;&lt;/ul&gt;&lt;h2&gt;Preferred qualifications&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;8 years of experience&lt;/li&gt;&lt;/ul&gt;"
	}`), &row)
	if err != nil {
		t.Fatal(err)
	}
	job, ok := normalizeRecord("greenhouse", "example", row, nil)
	if !ok || job.Experience == nil || job.Experience.MinimumRequiredMonths == nil || *job.Experience.MinimumRequiredMonths != 36 {
		t.Fatalf("unexpected job: %+v", job)
	}
	requirements := job.Experience.Requirements
	if len(requirements) != 3 || requirements[0].Source != "structured" || requirements[1].MinMonths != 60 || requirements[2].Level != "preferred" {
		t.Fatalf("unexpected experience: %+v", requirements)
	}

	jobs, err := normalizeFeed("we-work-remotely", client.RSS, []byte(`<rss><channel><item><title>Example: Engineer</title><link>https://example.com/job</link><description><![CDATA[<p>3 years of experience</p>]]></description></item></channel></rss>`))
	if err != nil || len(jobs) != 1 || jobs[0].Experience == nil || jobs[0].Experience.MinimumRequiredMonths == nil || *jobs[0].Experience.MinimumRequiredMonths != 36 {
		t.Fatalf("unexpected RSS jobs: %+v, %v", jobs, err)
	}
}
