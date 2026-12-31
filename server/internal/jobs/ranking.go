package jobs

import (
	"cmp"
	"iter"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

func searchTokens(text string) []string {
	return slices.Collect(searchTerms(text))
}

// Yield terms without building a token list for long descriptions.
func searchTerms(text string) iter.Seq[string] {
	return func(yield func(string) bool) {
		text = strings.ToLower(text)
		for term, rest := nextSearchWord(text); term != ""; term, rest = nextSearchWord(rest) {
			switch term {
			case "swe":
				if !yield("software") {
					return
				}
				term = "engineer"
			case "golang":
				term = "go"
			case "dotnet":
				term = ".net"
			case "full":
				if next, after := nextSearchWord(rest); next == "stack" {
					term, rest = "fullstack", after
				}
			case "go":
				// Keep a common marketing term separate from the Go language.
				if next, after := nextSearchWord(rest); next == "to" {
					if last, remaining := nextSearchWord(after); last == "market" {
						term, rest = "go-to-market", remaining
					}
				}
			}
			if !yield(term) {
				return
			}
		}
	}
}

func nextSearchWord(text string) (string, string) {
	for i, r := range text {
		if r == '.' && strings.HasPrefix(text[i:], ".net") {
			rest := text[i+len(".net"):]
			next, _ := utf8.DecodeRuneInString(rest)
			if !isSearchWordRune(next) {
				return ".net", rest
			}
		}
		if !unicode.IsLetter(r) && !unicode.IsNumber(r) {
			continue
		}

		word := text[i:]
		for end, candidate := range word {
			if isSearchWordRune(candidate) {
				continue
			}
			// Keep language suffixes intact so C, C++ and C# stay distinct.
			switch {
			case candidate == '#':
				end++
			case strings.HasPrefix(word[end:], "++"):
				end += 2
			}
			return word[:end], word[end:]
		}
		return word, ""
	}
	return "", ""
}

func isSearchWordRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r)
}

func containsTerms(tokens, terms []string) bool {
	for _, term := range terms {
		if !slices.Contains(tokens, term) {
			return false
		}
	}
	return true
}

type keywordRank struct {
	titleTerms    int
	metadataTerms int
	titlePhrase   bool
}

func rankKeywords(job *aggregator.Job, title, terms []string) (keywordRank, bool) {
	var rank keywordRank
	var missing []string
	for _, term := range terms {
		if slices.Contains(title, term) {
			rank.titleTerms++
		} else if !slices.Contains(missing, term) {
			missing = append(missing, term)
		}
	}
	if len(missing) == 0 {
		for i := 0; i+len(terms) <= len(title); i++ {
			if slices.Equal(title[i:i+len(terms)], terms) {
				rank.titlePhrase = true
				break
			}
		}
		return rank, true
	}

	metadata := searchTokens(strings.Join([]string{
		job.Company, job.Location, job.WorkplaceType, job.EmploymentType, strings.Join(job.Tags, " "),
	}, " "))
	unmatched := missing[:0]
	for _, term := range missing {
		if slices.Contains(metadata, term) {
			rank.metadataTerms++
		} else {
			unmatched = append(unmatched, term)
		}
	}
	if len(unmatched) == 0 {
		return rank, true
	}
	for term := range searchTerms(job.Description) {
		if i := slices.Index(unmatched, term); i >= 0 {
			unmatched[i] = unmatched[len(unmatched)-1]
			unmatched = unmatched[:len(unmatched)-1]
			if len(unmatched) == 0 {
				return rank, true
			}
		}
	}
	return keywordRank{}, false
}

func compareRelevance(a, b keywordRank) int {
	if a.titlePhrase != b.titlePhrase {
		if a.titlePhrase {
			return -1
		}
		return 1
	}
	if order := cmp.Compare(b.titleTerms, a.titleTerms); order != 0 {
		return order
	}
	return cmp.Compare(b.metadataTerms, a.metadataTerms)
}
