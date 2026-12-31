package aggregator

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/Chandra179/aster/server/internal/jobs/client"
)

const maxJobDetails = 10

func (d *Collector) FetchJobs(ctx context.Context, feed *Feed) ([]Job, error) {
	options := client.Options{Board: feed.Board, Query: feed.query}
	body, err := d.fetch(ctx, feed.Source.ID, options)
	if err != nil {
		return nil, err
	}

	source := feed.Source.ID
	switch feed.Source.Format {
	case client.RSS, client.Atom:
		return normalizeFeed(source, feed.Source.Format, body)
	}

	var rows []record
	switch source {
	case "jsearch":
		var result struct {
			Status string
			Data   json.RawMessage
		}
		if err := json.Unmarshal(body, &result); err != nil || result.Status != "OK" {
			return nil, errors.New("invalid JSearch response")
		}
		rows, err = jsonRecords(result.Data, "jobs")
	case "hacker-news":
		var ids []json.Number
		if decodeErr := decodeJSON(body, &ids); decodeErr != nil {
			return nil, fmt.Errorf("decode Hacker News job IDs: %w", decodeErr)
		}
		if ids == nil {
			return nil, fmt.Errorf("expected a list of Hacker News job IDs")
		}
		rows, err = d.fetchDetails(ctx, feed, ids[:min(len(ids), maxJobDetails)])
	case "smartrecruiters":
		var listings []record
		listings, err = jsonRecords(body, "content")
		if err == nil {
			ids := make([]json.Number, 0, maxJobDetails)
			for _, item := range listings[:min(len(listings), maxJobDetails)] {
				if id := item.text("id"); id != "" {
					ids = append(ids, json.Number(id))
				}
			}
			rows, err = d.fetchDetails(ctx, feed, ids)
		}
	default:
		rows, err = jsonRecords(body, jobFields[source].collection)
	}
	if err != nil {
		return nil, err
	}

	var defaults record
	if source == "workable" {
		if err := decodeJSON(body, &defaults); err != nil {
			return nil, fmt.Errorf("decode Workable account: %w", err)
		}
	}
	jobs := make([]Job, 0, len(rows))
	for _, row := range rows {
		if source == "ashby" && row.value("isListed") == false {
			continue
		}
		if job, ok := normalizeRecord(source, feed.Board, row, defaults); ok {
			jobs = append(jobs, job)
		}
	}
	return jobs, nil
}

func (d *Collector) fetchDetails(ctx context.Context, feed *Feed, ids []json.Number) ([]record, error) {
	rows := make([]record, 0, len(ids))
	for _, id := range ids {
		body, err := d.fetch(ctx, feed.Source.ID, client.Options{Board: feed.Board, JobID: id.String()})
		if err != nil {
			var responseError *client.ResponseError
			if errors.As(err, &responseError) &&
				(responseError.StatusCode == http.StatusNotFound || responseError.StatusCode == http.StatusGone) {
				continue
			}
			return nil, err
		}
		var row record
		if err := decodeJSON(body, &row); err != nil {
			return nil, fmt.Errorf("decode job detail: %w", err)
		}
		if row == nil {
			continue
		}
		if feed.Source.ID == "hacker-news" && (row.text("type") != "job" || row.flag("dead") || row.flag("deleted")) {
			continue
		}
		if feed.Source.ID == "smartrecruiters" && (row.text("visibility") != "PUBLIC" || row.value("active") == false) {
			continue
		}
		rows = append(rows, row)
	}
	return rows, nil
}
