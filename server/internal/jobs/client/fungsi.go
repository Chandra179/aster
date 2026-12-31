package client

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

type rpcResult struct {
	ProtocolVersion   string
	IsError           bool
	StructuredContent json.RawMessage
	Content           []struct{ Type, Text string }
}

func parseRPC(body []byte, id int) (*rpcResult, error) {
	messages := []string{string(body)}
	if !json.Valid(body) {
		messages = nil
		for event := range strings.SplitSeq(strings.ReplaceAll(string(body), "\r\n", "\n"), "\n\n") {
			var lines []string
			for line := range strings.SplitSeq(event, "\n") {
				if data, ok := strings.CutPrefix(line, "data:"); ok {
					lines = append(lines, data)
				}
			}
			messages = append(messages, strings.Join(lines, "\n"))
		}
	}
	for _, message := range messages {
		var response struct {
			ID     int
			Result *rpcResult
		}
		if json.Unmarshal([]byte(message), &response) == nil && response.ID == id && response.Result != nil && !response.Result.IsError {
			return response.Result, nil
		}
	}
	return nil, errors.New("missing Fungsi.id result")
}

func fungsi(ctx context.Context, url string) ([]byte, error) {
	headers := http.Header{}
	headers.Set("Accept", "application/json, text/event-stream")
	headers.Set("Content-Type", "application/json")
	transport := *defaultHTTPClient
	transport.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	post := func(id int, message string) (*rpcResult, error) {
		req, err := http.NewRequestWithContext(ctx, "POST", url, strings.NewReader(message))
		if err != nil {
			return nil, err
		}
		req.Header = headers.Clone()
		resp, err := transport.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			return nil, newResponseError(resp, time.Now())
		}
		if id == 0 {
			return nil, nil
		}
		if session := resp.Header.Get("MCP-Session-Id"); session != "" {
			headers.Set("MCP-Session-Id", session)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
		if err != nil {
			return nil, err
		}
		return parseRPC(body, id)
	}
	hello, err := post(1, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"Aster","version":"1.0"}}}`)
	if err != nil {
		return nil, err
	}
	if hello.ProtocolVersion == "" {
		return nil, errors.New("missing protocol version")
	}
	headers.Set("MCP-Protocol-Version", hello.ProtocolVersion)
	if _, err = post(0, `{"jsonrpc":"2.0","method":"notifications/initialized"}`); err != nil {
		return nil, err
	}
	listings, err := post(2, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_jobs","arguments":{"page":1}}}`)
	if err != nil {
		return nil, err
	}
	if len(listings.StructuredContent) > 0 {
		return listings.StructuredContent, nil
	}
	for _, part := range listings.Content {
		if part.Type == "text" {
			return []byte(part.Text), nil
		}
	}
	return nil, errors.New("missing Fungsi.id jobs")
}
