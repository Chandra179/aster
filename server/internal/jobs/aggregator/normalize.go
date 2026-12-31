package aggregator

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html"

	"github.com/Chandra179/aster/server/internal/jobs/jobanalysis"
)

func finishJob(source, board string, job Job) (Job, bool) {
	job.URL = publicURL(job.URL)
	job.ApplyURL = publicURL(job.ApplyURL)
	job.Title = strings.Join(strings.Fields(job.Title), " ")
	if job.URL == "" || job.Title == "" {
		return Job{}, false
	}
	if job.SourceID == "" {
		job.SourceID = job.URL
	}
	job.Source = source
	job.Board = board
	job.ID = source + ":" + job.SourceID
	if board != "" {
		job.ID = source + ":" + strings.ToLower(board) + ":" + job.SourceID
	}
	evidence := job.DescriptionSections
	if evidence == "" {
		evidence = job.Description
	}
	analysis := jobanalysis.Extract(evidence)
	job.Analysis = &analysis
	return job, true
}

func publicURL(value string) string {
	link, err := url.Parse(strings.TrimSpace(value))
	if err != nil || link.Hostname() == "" || link.User != nil || (link.Scheme != "http" && link.Scheme != "https") {
		return ""
	}
	return link.String()
}

func date(value string) *time.Time {
	if value == "" {
		return nil
	}
	if epoch, err := strconv.ParseInt(value, 10, 64); err == nil && epoch > 0 {
		var parsed time.Time
		if epoch >= 1_000_000_000_000 {
			parsed = time.UnixMilli(epoch)
		} else {
			parsed = time.Unix(epoch, 0)
		}
		parsed = parsed.UTC()
		if parsed.Year() < 10000 {
			return &parsed
		}
		return nil
	}
	for _, layout := range []string{
		time.RFC3339Nano, time.RFC1123Z, time.RFC1123, time.RFC822Z,
		"2006-01-02T15:04:05", "2006-01-02 15:04:05 MST", time.DateTime, time.DateOnly,
	} {
		if parsed, err := time.Parse(layout, value); err == nil {
			parsed = parsed.UTC()
			return &parsed
		}
	}
	return nil
}

func salary(r record, minKey, maxKey, currencyKey, periodKey, textKey string) *Salary {
	value := Salary{
		Min:      salaryAmount(r.text(minKey)),
		Max:      salaryAmount(r.text(maxKey)),
		Currency: r.text(currencyKey),
		Period:   r.text(periodKey),
		Text:     r.text(textKey),
	}
	if value.Min == nil && value.Max == nil && value.Text == "" {
		return nil
	}
	return &value
}

func salaryAmount(value string) *float64 {
	amount, err := strconv.ParseFloat(value, 64)
	if err != nil || !(amount > 0 && amount < 1e15) {
		return nil
	}
	return &amount
}

var extraDescriptionBreaks = regexp.MustCompile(`\n{3,}`)

func descriptions(parts ...string) (string, string) {
	var display, evidence []string
	for _, part := range parts {
		blocks := DescriptionBlocks(part)
		lines := strings.Split(strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(blocks), "\n")
		for i, line := range lines {
			lines[i] = strings.Join(strings.Fields(line), " ")
		}
		if text := strings.TrimSpace(extraDescriptionBreaks.ReplaceAllString(strings.Join(lines, "\n"), "\n\n")); text != "" {
			display = append(display, text)
			evidence = append(evidence, blocks)
		}
	}
	return strings.Join(display, "\n\n"), strings.Join(evidence, "\n")
}

// DescriptionBlocks removes markup while preserving section and list breaks.
func DescriptionBlocks(markup string) string {
	if markup == "" {
		return ""
	}
	// Greenhouse's Job Board API escapes the HTML description itself.
	if !strings.Contains(markup, "<") && strings.Contains(markup, "&lt;") {
		markup = html.UnescapeString(markup)
	}
	var text strings.Builder
	tokens := html.NewTokenizer(strings.NewReader(markup))
	for {
		switch kind := tokens.Next(); kind {
		case html.ErrorToken:
			return text.String()
		case html.TextToken:
			text.Write(tokens.Text())
		case html.StartTagToken, html.EndTagToken, html.SelfClosingTagToken:
			tagName, _ := tokens.TagName()
			tag := string(tagName)
			switch tag {
			case "script", "style", "template":
				if kind == html.StartTagToken {
					skipElement(tokens, tag)
				}
			case "br", "p", "div", "section", "article", "li", "td", "th", "tr",
				"h1", "h2", "h3", "h4", "h5", "h6":
				text.WriteByte('\n')
			}
		}
	}
}

func skipElement(tokens *html.Tokenizer, tag string) {
	depth := 1
	for depth > 0 {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			return
		}
		if kind == html.StartTagToken || kind == html.EndTagToken {
			name, _ := tokens.TagName()
			if string(name) == tag {
				if kind == html.StartTagToken {
					depth++
				} else {
					depth--
				}
			}
		}
	}
}
