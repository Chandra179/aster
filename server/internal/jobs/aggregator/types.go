package aggregator

import (
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/jobanalysis"
)

// Job describes an individual vendor listing in the shared search format.
// URL is the source listing. ApplyURL is supplied when the vendor provides one.
type Job struct {
	CompanyIndustry     string                `json:"company_industry,omitempty"`
	CompanyDescription  string                `json:"company_description,omitempty"`
	PublishedAt         *time.Time            `json:"published_at,omitempty"`
	UpdatedAt           *time.Time            `json:"updated_at,omitempty"`
	ExpiresAt           *time.Time            `json:"expires_at,omitempty"`
	Salary              *Salary               `json:"salary,omitempty"`
	Experience          *Experience           `json:"experience,omitempty"`
	Analysis            *jobanalysis.Analysis `json:"analysis,omitempty"`
	ID                  string                `json:"id"`
	Source              string                `json:"source"`
	SourceID            string                `json:"source_id"`
	Board               string                `json:"board,omitempty"`
	Title               string                `json:"title"`
	Company             string                `json:"company,omitempty"`
	Location            string                `json:"location,omitempty"`
	WorkplaceType       string                `json:"workplace_type,omitempty"`
	EmploymentType      string                `json:"employment_type,omitempty"`
	Description         string                `json:"description,omitempty"`
	DescriptionSections string                `json:"-"`
	URL                 string                `json:"url"`
	ApplyURL            string                `json:"apply_url,omitempty"`
	EligibleCountries   []string              `json:"eligible_countries,omitempty"`
	Tags                []string              `json:"tags,omitempty"`
}

// ActivityAt is the most recent publication or update reported by the source.
func (job *Job) ActivityAt() *time.Time {
	if job.UpdatedAt != nil && (job.PublishedAt == nil || job.UpdatedAt.After(*job.PublishedAt)) {
		return job.UpdatedAt
	}
	return job.PublishedAt
}

type Experience struct {
	MinimumRequiredMonths *int                    `json:"minimum_required_months,omitempty"`
	Requirements          []ExperienceRequirement `json:"requirements"`
}

type ExperienceRequirement struct {
	MaxMonths *int   `json:"max_months,omitempty"`
	Scope     string `json:"scope"`
	Level     string `json:"level"`
	Evidence  string `json:"evidence"`
	Source    string `json:"source"`
	MinMonths int    `json:"min_months"`
}

type Salary struct {
	Min      *float64 `json:"min,omitempty"`
	Max      *float64 `json:"max,omitempty"`
	Currency string   `json:"currency,omitempty"`
	Period   string   `json:"period,omitempty"`
	Text     string   `json:"text,omitempty"`
}

type SourceStatus struct {
	Source string `json:"source"`
	Board  string `json:"board,omitempty"`
	Status string `json:"status"`
}

type Platform struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Snapshot struct {
	Jobs    []Job
	Sources []SourceStatus
}
