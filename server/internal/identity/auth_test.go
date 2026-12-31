package identity

import "testing"

func TestAccountChangeInAnotherTab(t *testing.T) {
	active := User{ID: 7}
	if !matches(active, "7") || matches(active, "8") || matches(active, "") || matches(User{}, "0") {
		t.Fatal("unexpected account match")
	}
}
