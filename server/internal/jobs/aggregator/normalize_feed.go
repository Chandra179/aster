package aggregator

import (
	"encoding/xml"
	"fmt"
	"strings"

	"github.com/Chandra179/aster/server/internal/jobs/client"
)

func normalizeFeed(source string, format client.Format, body []byte) ([]Job, error) {
	if format == client.Atom {
		var document struct {
			Entries []struct {
				ID        string `xml:"id"`
				Title     string `xml:"title"`
				Summary   string `xml:"summary"`
				Author    string `xml:"author>name"`
				Published string `xml:"published"`
				Updated   string `xml:"updated"`
				Links     []struct {
					Rel  string `xml:"rel,attr"`
					Href string `xml:"href,attr"`
				} `xml:"link"`
			} `xml:"entry"`
		}
		if err := xml.Unmarshal(body, &document); err != nil {
			return nil, fmt.Errorf("decode Atom jobs: %w", err)
		}
		jobs := make([]Job, 0, len(document.Entries))
		for _, entry := range document.Entries {
			job := Job{
				SourceID:    strings.TrimSpace(entry.ID),
				Title:       entry.Title,
				Company:     strings.TrimSpace(entry.Author),
				PublishedAt: date(strings.TrimSpace(entry.Published)),
				UpdatedAt:   date(strings.TrimSpace(entry.Updated)),
			}
			var experienceText string
			job.Description, experienceText = descriptions(entry.Summary)
			job.DescriptionSections = experienceText
			job.Experience = extractExperience(job.Title, experienceText, nil)
			for _, link := range entry.Links {
				if link.Rel == "" || link.Rel == "alternate" {
					job.URL = link.Href
					break
				}
			}
			if normalized, ok := finishJob(source, "", job); ok {
				jobs = append(jobs, normalized)
			}
		}
		return jobs, nil
	}

	var document struct {
		Items []struct {
			ID          string `xml:"guid"`
			Title       string `xml:"title"`
			Link        string `xml:"link"`
			Description string `xml:"description"`
			Encoded     string `xml:"encoded"`
			Region      string `xml:"region"`
			Type        string `xml:"type"`
			Published   string `xml:"pubDate"`
			Expires     string `xml:"expires_at"`
		} `xml:"channel>item"`
	}
	if err := xml.Unmarshal(body, &document); err != nil {
		return nil, fmt.Errorf("decode RSS jobs: %w", err)
	}
	jobs := make([]Job, 0, len(document.Items))
	for _, item := range document.Items {
		job := Job{
			SourceID:       strings.TrimSpace(item.ID),
			Title:          item.Title,
			Location:       strings.TrimSpace(item.Region),
			EmploymentType: strings.TrimSpace(item.Type),
			PublishedAt:    date(strings.TrimSpace(item.Published)),
			ExpiresAt:      date(strings.TrimSpace(item.Expires)),
			URL:            item.Link,
		}
		description := item.Encoded
		if strings.TrimSpace(description) == "" {
			description = item.Description
		}
		var experienceText string
		job.Description, experienceText = descriptions(description)
		job.DescriptionSections = experienceText
		if source == "we-work-remotely" {
			job.WorkplaceType = "remote"
			if company, title, ok := strings.Cut(item.Title, ": "); ok {
				job.Company, job.Title = strings.TrimSpace(company), title
			}
		}
		job.Experience = extractExperience(job.Title, experienceText, nil)
		if normalized, ok := finishJob(source, "", job); ok {
			jobs = append(jobs, normalized)
		}
	}
	return jobs, nil
}
