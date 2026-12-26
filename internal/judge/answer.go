package judge

import "strings"

// Read returns the word that an answer to a kind of question comes down to, or
// "" when it can't be read. It reads answers as the replay does, odd cases
// included: case counts, and words needn't stand alone.
func Read(kind Kind, answer string) string {
	switch kind {
	case News:
		return first(answer, "NEWS", "OTHER")
	case OneEvent:
		// ONE_EVENT counts wherever it is, even after MIXED.
		if strings.Contains(answer, "ONE_EVENT") {
			return "ONE_EVENT"
		}
		return first(answer, "MIXED")
	case Grade:
		return first(answer, "SAME_REPORT", "FOLLOW_UP", "COMMENTARY", "DIFFERENT")
	}
	return ""
}

// first returns whichever of words comes first in answer.
func first(answer string, words ...string) string {
	found, at := "", len(answer)
	for _, word := range words {
		if index := strings.Index(answer, word); index >= 0 && index < at {
			found, at = word, index
		}
	}
	return found
}
