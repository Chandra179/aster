package content

import (
	"context"
	"time"

	"github.com/gin-gonic/gin"
)

type Item struct {
	ID          string         `json:"id"`
	Kind        string         `json:"kind"`
	Title       string         `json:"title"`
	Source      string         `json:"source"`
	URL         string         `json:"url"`
	Description string         `json:"description"`
	Topics      []string       `json:"topics"`
	Location    string         `json:"location,omitempty"`
	Published   time.Time      `json:"published"`
	Score       float64        `json:"score,omitempty"`
	Reason      string         `json:"reason,omitempty"`
	Details     map[string]any `json:"details,omitempty"`
}
type Provider interface {
	Kind() string
	Register(*gin.RouterGroup)
	Candidates(context.Context, string) ([]Item, error)
	Refresh(context.Context) error
}
