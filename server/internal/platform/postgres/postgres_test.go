package postgres

import "testing"

func TestDemoIsIsolated(t *testing.T) {
	t.Setenv("ASTER_DEMO", "1")
	t.Setenv("DATABASE_URL", "invalid")
	db, err := Open(t.Context(), "DATABASE_URL")
	if err != nil || db != nil {
		t.Fatal("demo should ignore database settings")
	}
	if _, err = Open(t.Context(), "DATABASE_DIRECT_URL"); err == nil {
		t.Fatal("migration permitted in demo")
	}
}
