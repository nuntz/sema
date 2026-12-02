package main

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// excerptMaxRunes bounds a Match's excerpt, before its ellipses.
const excerptMaxRunes = 160

// excerptLeadRunes is how much of the summary an excerpt shows before the
// matched word, before it snaps to a word.
const excerptLeadRunes = 40

// matchExcerpt returns a window of summary around the first of terms that the
// title lacks, or "" when the title holds every term. terms are lower-case, as
// getSearch splits them, and match as Search does: by substring of the
// lower-cased text. The window is cut at spaces where it can be, and marked
// with an ellipsis at each cut end (#149).
func matchExcerpt(title, summary string, terms []string) string {
	text := strings.Join(strings.Fields(summary), " ")
	if text == "" {
		return ""
	}
	// Lower-case rune by rune, as strings.ToLower does, so rune indexes in
	// lower are rune indexes in text.
	runes := []rune(text)
	lowerRunes := make([]rune, len(runes))
	for index, r := range runes {
		lowerRunes[index] = unicode.ToLower(r)
	}
	lower, lowerTitle := string(lowerRunes), strings.ToLower(title)
	first, firstEnd := -1, -1
	for _, term := range terms {
		if term == "" || strings.Contains(lowerTitle, term) {
			continue
		}
		at := strings.Index(lower, term)
		if at < 0 {
			continue
		}
		start := utf8.RuneCountInString(lower[:at])
		if first < 0 || start < first {
			first, firstEnd = start, start+utf8.RuneCountInString(term)
		}
	}
	if first < 0 {
		return ""
	}
	if len(runes) <= excerptMaxRunes {
		return text
	}
	start := max(0, first-excerptLeadRunes)
	end := min(len(runes), start+excerptMaxRunes)
	start = max(0, end-excerptMaxRunes)
	if start > 0 && runes[start-1] != ' ' {
		for index := start; index < first; index++ {
			if runes[index] == ' ' {
				start = index + 1
				break
			}
		}
	}
	if end < len(runes) && runes[end] != ' ' {
		for index := end - 1; index >= firstEnd; index-- {
			if runes[index] == ' ' {
				end = index
				break
			}
		}
	}
	excerpt := strings.TrimSpace(string(runes[start:end]))
	if start > 0 {
		excerpt = "…" + excerpt
	}
	if end < len(runes) {
		excerpt += "…"
	}
	return excerpt
}
