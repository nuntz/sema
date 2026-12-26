package judge

import (
	"cmp"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/nuntz/sema/internal/domain"
)

// Kind is what a question asks.
type Kind string

const (
	News     Kind = "news"      // Is this Item a report of a news event?
	OneEvent Kind = "one_event" // Are these Members all reports of one event?
	Grade    Kind = "grade"     // How does the Item relate to this Cluster?
)

// The prompts are frozen copies of the replay's. Editing one changes what is
// asked, so records made before and after can't be compared.
var (
	//go:embed prompts/news.txt
	newsPrompt string
	//go:embed prompts/one-event.txt
	oneEventPrompt string
	//go:embed prompts/grade.txt
	gradePrompt string
)

// PromptHashes identifies the prompt behind each kind of question.
func PromptHashes() map[Kind]string {
	return map[Kind]string{News: hash(newsPrompt), OneEvent: hash(oneEventPrompt), Grade: hash(gradePrompt)}
}

func hash(prompt string) string {
	sum := sha256.Sum256([]byte(prompt))
	return hex.EncodeToString(sum[:])[:12]
}

// Question is one question for the model. Its text must be exactly what the
// replay sends for the same Items; testdata/replay/text-rules.md has the rules.
type Question struct {
	Kind Kind   `json:"kind"`
	Text string `json:"text"`
}

func ask(kind Kind, prompt, body string) Question {
	return Question{Kind: kind, Text: strings.Replace(prompt, "{body}", body, 1)}
}

// NewsQuestion asks whether item is news.
func NewsQuestion(item domain.Item) Question {
	return ask(News, newsPrompt, fmt.Sprintf("<item>\nSource: %s\nTitle: %s\nSummary: %s\n</item>", source(item), title(item), summary(item)))
}

// OneEventQuestion asks whether a Cluster's Members all report one event.
func OneEventQuestion(members []domain.Item) Question {
	return ask(OneEvent, oneEventPrompt, "<group>\n"+entries(members)+"\n</group>")
}

// GradeQuestion asks how item relates to a Cluster. It describes all of the
// Cluster's Members, though it lists only the shown ones.
func GradeQuestion(item domain.Item, members []domain.Item) Question {
	ordered := byPublication(members)
	sources := make([]string, 0, len(ordered))
	for _, member := range ordered {
		sources = append(sources, source(member))
	}
	slices.Sort(sources)
	return ask(Grade, gradePrompt, fmt.Sprintf(
		"<new_item>\nSource: %s\nPublished: %s\nTitle: %s\nSummary: %s\n</new_item>\n\n<group>\nItems: %d. Sources: %s. Published from %s to %s.\n%s\n</group>",
		source(item), minute(item), title(item), summary(item),
		len(ordered), strings.Join(slices.Compact(sources), ", "), minute(ordered[0]), minute(ordered[len(ordered)-1]), entries(ordered),
	))
}

// Shown returns the Members a question lists, oldest first: all of them up to
// 5, and otherwise the oldest and the 4 newest.
func Shown(members []domain.Item) []domain.Item {
	ordered := byPublication(members)
	if len(ordered) <= 5 {
		return ordered
	}
	return append(ordered[:1:1], ordered[len(ordered)-4:]...)
}

// byPublication returns members oldest first. The replay's times have no more
// than microseconds, so finer digits don't count.
func byPublication(members []domain.Item) []domain.Item {
	return slices.SortedFunc(slices.Values(members), func(a, b domain.Item) int {
		return cmp.Or(published(a).Compare(published(b)), cmp.Compare(a.ItemID, b.ItemID))
	})
}

func published(item domain.Item) time.Time {
	at, _ := time.Parse(time.RFC3339Nano, item.PublishedTS)
	return at.Truncate(time.Microsecond)
}

// entries lists the shown Members, two lines each.
func entries(members []domain.Item) string {
	lines := []string{}
	for _, member := range Shown(members) {
		lines = append(lines, fmt.Sprintf("- [%s] %s\n  %s", source(member), title(member), summary(member)))
	}
	return strings.Join(lines, "\n")
}

func source(item domain.Item) string  { return clean(item.FeedTitle, 60) }
func title(item domain.Item) string   { return clean(item.Title, 300) }
func summary(item domain.Item) string { return clean(item.Summary, 400) }

// minute is when item was published, such as "2026-03-02 06:00".
func minute(item domain.Item) string {
	return strings.Replace(item.PublishedTS[:min(len(item.PublishedTS), 16)], "T", " ", 1)
}

// clean turns every run of whitespace and angle brackets into one space, and
// then cuts text to limit characters. The cut can leave a space at the end.
func clean(text string, limit int) string {
	words := strings.FieldsFunc(text, func(r rune) bool {
		// Python's whitespace, which the replay splits on, also has U+001C to U+001F.
		return r == '<' || r == '>' || unicode.IsSpace(r) || r >= 0x1c && r <= 0x1f
	})
	characters := []rune(strings.Join(words, " "))
	return string(characters[:min(len(characters), limit)])
}
