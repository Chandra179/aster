package client

import (
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// ResponseError reports a non-successful HTTP response and any retry deadline
// advertised by the vendor.
type ResponseError struct {
	RetryAt    time.Time
	StatusCode int
}

func (e *ResponseError) Error() string {
	return fmt.Sprintf("vendor returned HTTP %d", e.StatusCode)
}

func newResponseError(resp *http.Response, now time.Time) *ResponseError {
	result := &ResponseError{StatusCode: resp.StatusCode}
	retryAfter := resp.Header.Get("Retry-After")
	if seconds, err := strconv.ParseUint(retryAfter, 10, 64); err == nil && seconds <= uint64((1<<63-1)/time.Second) {
		result.RetryAt = now.Add(time.Duration(seconds) * time.Second)
	} else if date, err := http.ParseTime(retryAfter); err == nil {
		result.RetryAt = date
	}
	if resp.Header.Get("X-RateLimit-Remaining") == "0" {
		if seconds, err := strconv.ParseInt(resp.Header.Get("X-RateLimit-Reset"), 10, 64); err == nil {
			reset := time.Unix(seconds, 0)
			if reset.After(result.RetryAt) {
				result.RetryAt = reset
			}
		}
	}
	return result
}
