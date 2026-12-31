package books

import (
	"context"
	"github.com/Chandra179/aster/server/internal/books/catalog"
	"testing"
)

func TestDemoIdentityMatchesCatalog(t *testing.T) {
	provider := New(nil).(*module)
	for _, q := range []string{"Finance", "Austen", "Psychology"} {
		items, err := provider.Candidates(context.Background(), q)
		if err != nil || len(items) != 1 || items[0].Score != 0 {
			t.Fatalf("demo %q: %v %v", q, items, err)
		}
		r, err := catalog.NewDependencies(&provider.config).Search(context.Background(), catalog.SearchRequest{Topics: []string{q}})
		if err != nil || len(r.Results) != 1 || r.Results[0].Key != items[0].ID {
			t.Fatalf("unstable edition for %q: %v %v", q, r.Results, err)
		}
	}
}
