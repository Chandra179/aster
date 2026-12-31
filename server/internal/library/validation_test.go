package library

import (
	"strings"
	"testing"
)

func TestValidState(t *testing.T) {
	state := `{"profile":{"goals":[],"interests":[],"muted":[]},"read":[],"feeds":[],"saved":[{"id":"a","kind":"jobs"}],"dismissed":[],"searches":[]}`
	if !validState([]byte(state)) {
		t.Fatal("valid state rejected")
	}
	for _, bad := range []string{"{}", strings.Replace(state, "jobs", "unknown", 1), strings.Replace(state, "[]", "null", 1)} {
		if validState([]byte(bad)) {
			t.Fatal("accepted", bad)
		}
	}
}
