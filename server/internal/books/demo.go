package books

import (
	"context"
	"strings"

	"github.com/Chandra179/aster/server/internal/books/catalog"
)

// demoCatalog uses static public-domain reading suggestions, with no live stats.
type demoCatalog struct{}

func (demoCatalog) Capabilities() catalog.ProviderCapability {
	return catalog.ProviderCapability{ID: "demo", Name: "Sample library", Filters: []string{"topics", "genre", "year", "language"}}
}
func (demoCatalog) Search(ctx context.Context, r catalog.SearchRequest) ([]catalog.Book, error) {
	var results []catalog.Book
	for _, row := range []struct {
		id, title, author, summary, subjects string
		year                                 int
	}{
		{"3300", "The Wealth of Nations", "Adam Smith", "Why markets, trade and the division of labour shape our daily lives.", "Economics,Finance,Investing,Business", 1776},
		{"2680", "Meditations", "Marcus Aurelius", "A collection of reflections on discipline, attention and living well.", "Philosophy,Psychology", 180},
		{"1228", "On the Origin of Species", "Charles Darwin", "An account of natural selection and the diversity of life.", "Science,Environment,Biology", 1859},
		{"5001", "Relativity", "Albert Einstein", "Einstein's introduction to space, time and gravity for general readers.", "Science,Physics,Technology", 1916},
		{"1342", "Pride and Prejudice", "Jane Austen", "A comedy of manners set in the English countryside.", "Fiction,Romance", 1813},
		{"84", "Frankenstein", "Mary Shelley", "An inventor confronts the ethical consequences of his creation.", "Science fiction,Fiction,Technology", 1818},
		{"20203", "Autobiography of Benjamin Franklin", "Benjamin Franklin", "A printer, inventor and diplomat looks back at his working life.", "History,Biography,Careers", 1791},
	} {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if len(r.Topics) > 0 {
			matched := false
			for _, topic := range r.Topics {
				if strings.Contains(strings.ToLower(row.title+" "+row.author+" "+row.summary+" "+row.subjects), strings.ToLower(topic)) {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		link := "https://www.gutenberg.org/ebooks/" + row.id
		results = append(results, catalog.Book{ID: row.id, Title: row.title, Authors: []string{row.author}, Description: row.summary, Subjects: strings.Split(row.subjects, ","), Year: &row.year, Languages: []string{"en"}, URL: link, Source: catalog.BookSource{Provider: "demo", URL: link, ID: row.id}})
	}
	return results, nil
}
