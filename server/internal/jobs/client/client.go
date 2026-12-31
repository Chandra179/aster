// Package client fetches job postings and feeds from supported vendors.
package client

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// The GermanTechJobs feed exceeded 14 MiB during research.
const maxResponseBytes = 32 << 20

var identifier = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

var defaultHTTPClient = &http.Client{Timeout: 30 * time.Second}

// Client reads vendor responses. Its zero value supports credential-free sources.
type Client struct {
	httpClient      *http.Client
	JoobleAPIKey    string
	OpenWebNinjaKey string
}

// Options select an employer board, a posting detail, or vendor query parameters.
// Omit JobID for the source's listing endpoint.
type Options struct {
	Query url.Values
	Board string
	JobID string
}

// Fetch returns the vendor's raw JSON, RSS, or Atom response.
// For sources with multiple pages, pass the vendor's pagination parameters in Query.
func (client Client) Fetch(ctx context.Context, sourceID string, options Options) ([]byte, error) {
	for _, endpoint := range endpoints {
		if endpoint.source.ID == sourceID {
			body, err := client.fetch(ctx, endpoint, options)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", sourceID, err)
			}
			return body, nil
		}
	}
	return nil, fmt.Errorf("unknown job source %q", sourceID)
}

func (endpoint endpoint) requestURL(options Options) (string, error) {
	if endpoint.source.RequiresBoard && !identifier.MatchString(options.Board) {
		return "", fmt.Errorf("board is required and must contain only letters, digits, hyphens, or underscores")
	}
	if !endpoint.source.RequiresBoard && options.Board != "" {
		return "", fmt.Errorf("source does not accept a board")
	}
	template := endpoint.listURL
	if options.JobID != "" {
		if !endpoint.source.SupportsDetail {
			return "", fmt.Errorf("source has no supported detail endpoint")
		}
		if !identifier.MatchString(options.JobID) {
			return "", fmt.Errorf("job ID must contain only letters, digits, hyphens, or underscores")
		}
		template = endpoint.detailURL
	}
	urlString := strings.NewReplacer("{board}", options.Board, "{job}", options.JobID).Replace(template)
	target, err := url.Parse(urlString)
	if err != nil {
		return "", fmt.Errorf("parse vendor URL: %w", err)
	}
	query := target.Query()
	for key, values := range options.Query {
		query[key] = values
	}
	target.RawQuery = query.Encode()
	return target.String(), nil
}

func (endpoint endpoint) getRequest(ctx context.Context, options Options) (*http.Request, error) {
	target, err := endpoint.requestURL(options)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}
	return req, nil
}

func (client Client) joobleRequest(ctx context.Context, endpoint endpoint, options Options) (*http.Request, error) {
	key := strings.TrimSpace(client.JoobleAPIKey)
	if key == "" {
		return nil, fmt.Errorf("JOOBLE_API_KEY is required")
	}
	if options.Board != "" || options.JobID != "" {
		return nil, fmt.Errorf("search is the only supported Jooble operation")
	}
	query := struct {
		Keywords string `json:"keywords"`
		Location string `json:"location"`
	}{Keywords: "software engineer", Location: "Indonesia"}
	if keywords := strings.TrimSpace(options.Query.Get("keywords")); keywords != "" {
		query.Keywords = keywords
	}
	if location := strings.TrimSpace(options.Query.Get("location")); location != "" {
		query.Location = location
	}
	var body bytes.Buffer
	if err := json.NewEncoder(&body).Encode(query); err != nil {
		return nil, fmt.Errorf("encode Jooble search: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.listURL+url.PathEscape(key), &body)
	if err != nil {
		return nil, fmt.Errorf("create Jooble request")
	}
	req.Header.Set("Content-Type", "application/json")
	return req, nil
}

func (client Client) fetch(ctx context.Context, endpoint endpoint, options Options) ([]byte, error) {
	httpClient := client.httpClient
	if httpClient == nil {
		httpClient = defaultHTTPClient
	}
	if endpoint.source.ID == "fungsi-id" {
		return fungsi(ctx, endpoint.listURL)
	}
	var req *http.Request
	var err error
	isJooble := endpoint.source.ID == "jooble"
	if isJooble {
		req, err = client.joobleRequest(ctx, endpoint, options)
		// Jooble puts the key in the path. Never forward it on a redirect.
		noRedirect := *httpClient
		noRedirect.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		httpClient = &noRedirect
	} else {
		req, err = endpoint.getRequest(ctx, options)
	}
	if err != nil {
		return nil, err
	}
	if endpoint.source.ID == "jsearch" {
		if client.OpenWebNinjaKey == "" {
			return nil, fmt.Errorf("missing JSearch key")
		}
		req.Header.Set("X-API-Key", client.OpenWebNinjaKey)
		restricted := *httpClient
		restricted.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		httpClient = &restricted
	}
	req.Header.Set("User-Agent", "Jobs-Job-Client/1.0")
	if endpoint.source.Format == JSON {
		req.Header.Set("Accept", "application/json")
	} else {
		req.Header.Set("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml")
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		if isJooble {
			// http.Client errors can contain the full request URL.
			return nil, fmt.Errorf("send Jooble request failed")
		}
		return nil, fmt.Errorf("send request: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return nil, newResponseError(resp, time.Now())
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}
	if len(body) > maxResponseBytes {
		return nil, fmt.Errorf("vendor response exceeds %d bytes", maxResponseBytes)
	}
	if !validResponse(body, endpoint.source.Format) {
		return nil, fmt.Errorf("vendor response is not valid %s", endpoint.source.Format)
	}
	return body, nil
}

func validResponse(body []byte, format Format) bool {
	if format == JSON {
		return json.Valid(body)
	}

	var document struct{ XMLName xml.Name }
	if err := xml.Unmarshal(body, &document); err != nil {
		return false
	}
	return (format == RSS && document.XMLName.Local == "rss") ||
		(format == Atom && document.XMLName.Local == "feed")
}
