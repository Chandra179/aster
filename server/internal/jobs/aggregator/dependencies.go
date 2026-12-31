package aggregator

import (
	"context"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/Chandra179/aster/server/internal/jobs/client"
)

const defaultSources = "jobicy,himalayas,remotive,remote-ok,we-work-remotely,greenhouse:stripe," +
	"arbeitnow,python-jobs,hacker-news,lever:palantir,ashby:ashby,smartrecruiters:BoschGroup," +
	"recruitee:bunq,workable:epignosis,tokyodev,germantechjobs,swissdevjobs,working-nomads," +
	"awesome-jobs-vietnam,taiwan-frontend-jobs,fungsi-id"

var boardID = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

type DependenciesConfig struct {
	Client  client.Client
	Sources string // Comma-separated source IDs or source:board pairs.
}

type Collector struct {
	fetch func(context.Context, string, client.Options) ([]byte, error)

	Feeds []*Feed
}

type Feed struct {
	query  url.Values
	Board  string
	Source client.Source
}

func NewDependencies(config *DependenciesConfig) (*Collector, error) {
	sources := config.Sources
	hasJoobleKey := strings.TrimSpace(config.Client.JoobleAPIKey) != ""
	if strings.TrimSpace(sources) == "" {
		sources = defaultSources
		if config.Client.OpenWebNinjaKey != "" {
			sources += ",jsearch"
		}
		if hasJoobleKey {
			sources += ",jooble"
		}
	}
	available := make(map[string]client.Source)
	for _, source := range client.Sources() {
		available[source.ID] = source
	}

	deps := &Collector{fetch: config.Client.Fetch}
	seen := make(map[string]bool)
	for setting := range strings.SplitSeq(sources, ",") {
		setting = strings.TrimSpace(setting)
		id, board, hasBoard := strings.Cut(setting, ":")
		source, ok := available[id]
		if !ok {
			return nil, fmt.Errorf("unknown job source %q", id)
		}
		if id == "jsearch" && strings.TrimSpace(config.Client.OpenWebNinjaKey) == "" {
			return nil, fmt.Errorf("OPENWEBNINJA_API_KEY is required when jsearch is enabled")
		}
		if id == "jooble" && !hasJoobleKey {
			return nil, fmt.Errorf("JOOBLE_API_KEY is required when jooble is enabled")
		}
		if source.RequiresBoard != hasBoard || (hasBoard && !boardID.MatchString(board)) {
			return nil, fmt.Errorf("invalid board for job source %q", id)
		}
		key := id + ":" + strings.ToLower(board)
		if !seen[key] {
			deps.Feeds = append(deps.Feeds, &Feed{Source: source, Board: board, query: firstBatch(id)})
			seen[key] = true
		}
	}

	return deps, nil
}

func (d *Collector) Platforms() []Platform {
	seen := make(map[string]bool)
	platforms := make([]Platform, 0, len(d.Feeds))
	for _, feed := range d.Feeds {
		if !seen[feed.Source.ID] {
			seen[feed.Source.ID] = true
			platforms = append(platforms, Platform{ID: feed.Source.ID, Name: feed.Source.Name})
		}
	}
	return platforms
}

func firstBatch(source string) url.Values {
	switch source {
	case "jobicy":
		return url.Values{"count": {"100"}}
	case "lever":
		return url.Values{"limit": {"100"}}
	case "smartrecruiters":
		return url.Values{"limit": {"10"}}
	default:
		return nil
	}
}
