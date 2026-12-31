package library

import (
	"encoding/json"
	"strings"

	"github.com/Chandra179/aster/server/internal/content"
	"github.com/Chandra179/aster/server/internal/discovery"
)

// A reader's state is one versioned snapshot. Reject incomplete writes so a
// stale client cannot accidentally erase a section that it doesn't understand.
func validState(raw json.RawMessage) bool {
	var v struct {
		Profile                          discovery.Profile
		Saved                            []content.Item
		Read, Feeds, Searches, Dismissed []string
		AutoRead                         bool
	}
	if json.Unmarshal(raw, &v) != nil || v.Profile.Interests == nil || v.Profile.Goals == nil || v.Profile.Muted == nil || v.Saved == nil || v.Read == nil || v.Feeds == nil || v.Searches == nil || v.Dismissed == nil {
		return false
	}
	if len(v.Profile.Interests) > 100 || len(v.Profile.Goals) > 20 || len(v.Profile.Muted) > 500 || len(v.Profile.Location) > 160 {
		return false
	}
	seen := map[string]bool{}
	for _, i := range v.Saved {
		switch i.Kind {
		case "jobs", "books", "news", "social":
		default:
			return false
		}
		if i.ID == "" || seen[i.ID] {
			return false
		}
		seen[i.ID] = true
	}
	for _, url := range v.Feeds {
		if !strings.HasPrefix(url, "https://") || len(url) > 2048 {
			return false
		}
	}
	return true
}
