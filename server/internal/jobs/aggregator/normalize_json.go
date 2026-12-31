package aggregator

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

type record map[string]any

type fields struct {
	collection, id, title, company, location, description, url, applyURL string
	published, updated, expires, employment, tags                        string
	descriptionHTML                                                      bool
}

// Paths describe vendor fields. Additional semantics, such as candidate
// eligibility and compensation, are handled explicitly below.
var jobFields = map[string]fields{
	"jsearch":   {collection: "jobs", id: "job_id", title: "job_title", company: "employer_name", employment: "job_employment_type", description: "job_description", location: "job_location", url: "job_apply_link", applyURL: "job_apply_link", published: "job_posted_at_datetime_utc"},
	"fungsi-id": {collection: "jobs", id: "slug", title: "title", company: "company", employment: "type", url: "url", published: "published", tags: "categories"},
	"jooble": {
		collection: "jobs", id: "id", title: "title", company: "company", location: "location",
		description: "snippet", descriptionHTML: true, url: "link", employment: "type", updated: "updated",
	},
	"jobicy": {
		collection: "jobs", id: "id", title: "jobTitle", company: "companyName",
		location: "jobGeo", employment: "jobType", description: "jobDescription", descriptionHTML: true,
		url: "url", published: "pubDate", expires: "expiryDate", tags: "jobIndustry",
	},
	"himalayas": {
		collection: "jobs", id: "guid", title: "title", company: "companyName",
		employment: "employmentType", description: "description", descriptionHTML: true,
		url: "applicationLink", applyURL: "applicationLink", published: "pubDate", expires: "expiryDate", tags: "categories",
	},
	"remotive": {
		collection: "jobs", id: "id", title: "title", company: "company_name",
		location: "candidate_required_location", employment: "job_type", description: "description", descriptionHTML: true,
		url: "url", published: "publication_date", tags: "tags",
	},
	"arbeitnow": {
		collection: "data", id: "slug", title: "title", company: "company_name",
		location: "location", employment: "job_types", description: "description", descriptionHTML: true,
		url: "url", published: "created_at", tags: "tags",
	},
	"remote-ok": {
		id: "id", title: "position", company: "company", location: "location",
		description: "description", descriptionHTML: true, url: "url", applyURL: "apply_url",
		published: "date", tags: "tags",
	},
	"greenhouse": {
		collection: "jobs", id: "id", title: "title", company: "company_name", location: "location.name",
		description: "content", descriptionHTML: true, url: "absolute_url",
		published: "first_published", updated: "updated_at", expires: "application_deadline",
	},
	"lever": {
		id: "id", title: "text", location: "categories.location",
		employment: "categories.commitment", description: "descriptionPlain",
		url: "hostedUrl", applyURL: "applyUrl", published: "createdAt",
	},
	"ashby": {
		collection: "jobs", id: "id", title: "title", location: "location",
		employment: "employmentType", description: "descriptionPlain",
		url: "jobUrl", applyURL: "applyUrl", published: "publishedAt",
	},
	"smartrecruiters": {
		id: "id", title: "name", company: "company.name", location: "location.fullLocation",
		employment: "typeOfEmployment.label", url: "postingUrl", applyURL: "applyUrl", published: "releasedDate",
	},
	"recruitee": {
		collection: "offers", id: "id", title: "title", company: "company_name", location: "location",
		employment: "employment_type_code", description: "description", descriptionHTML: true, tags: "tags",
		url: "careers_url", applyURL: "careers_apply_url", published: "published_at", expires: "close_at",
	},
	"workable": {
		collection: "jobs", id: "shortcode", title: "title", employment: "employment_type",
		description: "description", descriptionHTML: true, url: "url",
		applyURL: "application_url", published: "published_on",
	},
	"working-nomads": {
		title: "title", company: "company_name", location: "location", description: "description",
		descriptionHTML: true, url: "url", published: "pub_date", tags: "tags",
	},
	"awesome-jobs-vietnam": {
		id: "number", title: "title", description: "body", url: "html_url", published: "created_at",
	},
	"taiwan-frontend-jobs": {
		id: "number", title: "title", description: "body", url: "html_url", published: "created_at",
	},
	"hacker-news": {
		id: "id", title: "title", description: "text", descriptionHTML: true,
		applyURL: "url", published: "time",
	},
}

func jsonRecords(body []byte, collection string) ([]record, error) {
	if collection != "" {
		var envelope map[string]json.RawMessage
		if err := json.Unmarshal(body, &envelope); err != nil {
			return nil, fmt.Errorf("decode job response: %w", err)
		}
		body = envelope[collection]
	}
	var rows []record
	if err := decodeJSON(body, &rows); err != nil {
		return nil, fmt.Errorf("decode job records: %w", err)
	}
	if rows == nil {
		return nil, fmt.Errorf("job response did not contain an array")
	}
	return rows, nil
}

func decodeJSON(body []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	return decoder.Decode(target)
}

func (r record) value(path string) any {
	if path == "" {
		return nil
	}
	var value any = map[string]any(r)
	for part := range strings.SplitSeq(path, ".") {
		object, _ := value.(map[string]any)
		value = object[part]
	}
	return value
}

func (r record) text(path string) string {
	switch value := r.value(path).(type) {
	case string:
		return strings.TrimSpace(value)
	case json.Number:
		return value.String()
	case []any:
		return strings.Join(stringList(value), ", ")
	default:
		return ""
	}
}

func (r record) list(path string) []string {
	switch value := r.value(path).(type) {
	case []any:
		return stringList(value)
	case string:
		var items []string
		for part := range strings.SplitSeq(value, ",") {
			if part = strings.TrimSpace(part); part != "" {
				items = append(items, part)
			}
		}
		return items
	default:
		return nil
	}
}

func (r record) flag(path string) bool {
	value, _ := r.value(path).(bool)
	return value
}

func stringList(values []any) []string {
	var items []string
	for _, value := range values {
		if text, ok := value.(string); ok && strings.TrimSpace(text) != "" {
			items = append(items, strings.TrimSpace(text))
		}
	}
	return items
}

func normalizeRecord(source, board string, r record, defaults record) (Job, bool) {
	f := jobFields[source]
	job := Job{
		SourceID:       r.text(f.id),
		Title:          r.text(f.title),
		Company:        r.text(f.company),
		Location:       r.text(f.location),
		EmploymentType: r.text(f.employment),
		Description:    r.text(f.description),
		URL:            r.text(f.url),
		ApplyURL:       r.text(f.applyURL),
		PublishedAt:    date(r.text(f.published)),
		UpdatedAt:      date(r.text(f.updated)),
		ExpiresAt:      date(r.text(f.expires)),
		Tags:           r.list(f.tags),
	}
	for _, key := range []string{"company_industry", "employer_industry", "company.industry"} {
		if job.CompanyIndustry = r.text(key); job.CompanyIndustry != "" {
			break
		}
	}
	for _, key := range []string{"company_description", "employer_description", "jobAd.sections.companyDescription.text"} {
		if job.CompanyDescription = r.text(key); job.CompanyDescription != "" {
			break
		}
	}
	experienceText := job.Description
	var htmlParts []string
	if f.descriptionHTML {
		htmlParts = []string{job.Description}
	}

	switch source {
	case "fungsi-id":
		job.Location = indonesia(r.text("city"), r.text("province"))
		job.WorkplaceType = workplace("", r.flag("remote"), false)
		job.Salary = salary(r, "", "", "", "", "salary")
	case "jsearch":
		if country := r.text("job_country"); country != "" && !strings.EqualFold(country, "ID") {
			return Job{}, false
		}
		if job.Location == "" {
			job.Location = indonesia(r.text("job_city"), r.text("job_state"))
		}
		if publicURL(job.URL) == "" {
			job.URL = r.text("job_google_link")
		}
		job.WorkplaceType = workplace("", r.flag("job_is_remote"), false)
		field := "job_salary_string"
		if r.text(field) == "" {
			field = "job_salary"
		}
		job.Salary = salary(r, "job_min_salary", "job_max_salary", "job_salary_currency", "job_salary_period", field)
		for _, label := range []string{"Responsibilities", "Qualifications", "Benefits"} {
			if lines := r.list("job_highlights." + label); len(lines) > 0 {
				job.Description += "\n" + label + "\n" + strings.Join(lines, "\n")
			}
		}
		experienceText = job.Description
	case "jooble":
		job.Salary = salary(r, "", "", "", "", "salary")
	case "jobicy":
		job.WorkplaceType = "remote"
		job.Salary = salary(r, "salaryMin", "salaryMax", "salaryCurrency", "salaryPeriod", "")
	case "himalayas":
		job.WorkplaceType = "remote"
		job.EligibleCountries = r.list("locationRestrictions")
		job.Location = strings.Join(job.EligibleCountries, ", ")
		if job.Location == "" {
			job.Location = "Worldwide"
		}
		job.Salary = salary(r, "minSalary", "maxSalary", "currency", "salaryPeriod", "")
	case "remotive":
		job.WorkplaceType = "remote"
		job.Salary = salary(r, "", "", "", "", "salary")
	case "remote-ok":
		job.WorkplaceType = "remote"
		job.Salary = salary(r, "salary_min", "salary_max", "", "", "")
	case "arbeitnow":
		job.WorkplaceType = workplace("", r.flag("remote"), false)
	case "lever":
		job.Company = board
		job.WorkplaceType = workplace(r.text("workplaceType"), false, false)
		job.Salary = salary(r, "salaryRange.min", "salaryRange.max", "salaryRange.currency", "salaryRange.interval", "")
		sections, _ := r.value("lists").([]any)
		job.Description, experienceText = leverDescriptions(job.Description, sections)
	case "ashby":
		job.Company = board
		job.WorkplaceType = workplace(r.text("workplaceType"), r.flag("isRemote"), false)
		if r.flag("shouldDisplayCompensationOnJobPostings") {
			job.Salary = salary(r, "", "", "", "", "compensation.compensationTierSummary")
		}
	case "smartrecruiters":
		job.WorkplaceType = workplace("", r.flag("location.remote"), r.flag("location.hybrid"))
		htmlParts = []string{r.text("jobAd.sections.jobDescription.text")}
		if text := r.text("jobAd.sections.qualifications.text"); text != "" {
			htmlParts = append(htmlParts, "<h2>Qualifications</h2>"+text)
		}
		if text := r.text("jobAd.sections.additionalInformation.text"); text != "" {
			htmlParts = append(htmlParts, "<h2>Additional information</h2>"+text)
		}
	case "recruitee":
		job.WorkplaceType = workplace("", r.flag("remote"), r.flag("hybrid"))
		if job.WorkplaceType == "" && r.flag("on_site") {
			job.WorkplaceType = "onsite"
		}
		htmlParts = []string{r.text("description")}
		if text := r.text("requirements"); text != "" {
			htmlParts = append(htmlParts, "<h2>Requirements</h2>"+text)
		}
		job.Salary = salary(r, "salary.min", "salary.max", "salary.currency", "salary.period", "")
	case "workable":
		job.Company = defaults.text("name")
		job.WorkplaceType = workplace("", r.flag("telecommuting"), false)
		var locations []string
		for _, key := range []string{"city", "state", "country"} {
			if value := r.text(key); value != "" {
				locations = append(locations, value)
			}
		}
		job.Location = strings.Join(locations, ", ")
	case "working-nomads":
		job.WorkplaceType = "remote"
	case "hacker-news":
		job.URL = "https://news.ycombinator.com/item?id=" + job.SourceID
	case "awesome-jobs-vietnam", "taiwan-frontend-jobs":
		var labels []string
		values, _ := r.value("labels").([]any)
		for _, value := range values {
			label, _ := value.(map[string]any)
			if name := record(label).text("name"); name != "" {
				labels = append(labels, name)
			}
		}
		job.Tags = labels
		if r.value("pull_request") != nil || r.text("state") == "closed" {
			return Job{}, false
		}
		if source == "taiwan-frontend-jobs" {
			if strings.Contains(job.Title, "求職") {
				return Job{}, false
			}
			for _, label := range labels {
				if label == "求職" {
					return Job{}, false
				}
			}
		}
	}
	if len(htmlParts) > 0 {
		job.Description, experienceText = descriptions(htmlParts...)
	}
	job.DescriptionSections = experienceText
	job.Experience = extractExperience(job.Title, experienceText, structuredExperience(r))
	return finishJob(source, board, job)
}

func leverDescriptions(intro string, sections []any) (string, string) {
	var display, evidence []string
	if intro != "" {
		display = append(display, intro)
		evidence = append(evidence, intro)
	}
	for _, item := range sections {
		section, _ := item.(map[string]any)
		title := record(section).text("text")
		text, blocks := descriptions(record(section).text("content"))
		if text == "" {
			continue
		}
		if title != "" {
			text = title + "\n" + text
			blocks = title + "\n" + blocks
		}
		display = append(display, text)
		evidence = append(evidence, blocks)
	}
	return strings.Join(display, "\n\n"), strings.Join(evidence, "\n")
}

func workplace(value string, remote, hybrid bool) string {
	switch strings.ToLower(value) {
	case "on-site", "onsite", "on_site":
		return "onsite"
	case "hybrid":
		return "hybrid"
	case "remote":
		return "remote"
	}
	if hybrid {
		return "hybrid"
	}
	if remote {
		return "remote"
	}
	return ""
}

func indonesia(city, province string) string {
	var fields []string
	if city != "" {
		fields = append(fields, city)
	}
	if province != "" && province != city {
		fields = append(fields, province)
	}
	return strings.Join(append(fields, "Indonesia"), ", ")
}
