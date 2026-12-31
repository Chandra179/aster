package aggregator

import "errors"

var (
	ErrSourceNotEnabled = errors.New("job source is not enabled")
	ErrFeedsUnavailable = errors.New("job feeds are temporarily unavailable")
)
