package main

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/vectorstore"
)

// searchMatches runs GET /api/search for q over rows, which every term
// matches, and returns the Matches by Item ID.
func searchMatches(t *testing.T, q string, rows []domain.Item) map[string]domain.Item {
	t.Helper()
	db := &fakeAPIStore{searchItems: func(_ context.Context, _ string, prefix string, _ []string, _ int, _ map[string]bool) ([]domain.Item, error) {
		if prefix != "I#" {
			return nil, nil
		}
		return rows, nil
	}}
	s := &server{store: db, snapshotStore: withFeeds([]domain.Feed{{FeedID: "news"}})}
	got := s.getSearch(context.Background(), s.requestSnapshot("user"), map[string]string{"q": q})
	if got.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	var body struct {
		Matches searchGroup `json:"matches"`
	}
	if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
		t.Fatal(err)
	}
	byID := map[string]domain.Item{}
	for _, item := range body.Matches.Window {
		byID[item.ItemID] = item
	}
	return byID
}

func liveSearchRow(id, title, summary string) domain.Item {
	return domain.Item{
		ItemID: id, FeedID: "news", SK: "I#" + id, Title: title, Summary: summary,
		TTL: time.Now().Add(time.Hour).Unix(), SearchText: domain.DeriveSearchText(title, summary),
	}
}

// A Match whose query words are in the summary rather than the title says
// where, with a short excerpt of the summary (#149, D5).
func TestSearchMatchCarriesAnExcerptWhenItsWordsAreInTheSummary(t *testing.T) {
	matches := searchMatches(t, "pulumi stacks", []domain.Item{
		liveSearchRow("in-title", "Pulumi stacks explained", "A tour of the tool."),
		liveSearchRow("in-summary", "Infrastructure notes", "This week we moved our Pulumi stacks to one account."),
		liveSearchRow("split", "Pulumi in practice", "Our stacks now deploy from CI."),
	})
	if excerpt := matches["in-title"].Excerpt; excerpt != "" {
		t.Errorf("title Match excerpt = %q, want none", excerpt)
	}
	if got, want := matches["in-summary"].Excerpt, "This week we moved our Pulumi stacks to one account."; got != want {
		t.Errorf("summary Match excerpt = %q, want %q", got, want)
	}
	if got, want := matches["split"].Excerpt, "Our stacks now deploy from CI."; got != want {
		t.Errorf("split Match excerpt = %q, want %q", got, want)
	}
}

// The excerpt is a window of the summary around the first matched word, cut at
// words, with an ellipsis where it cuts.
func TestSearchExcerptIsAWindowAroundTheFirstMatchedWord(t *testing.T) {
	for name, words := range map[string][2]string{
		"ascii": {"alpha beta gamma delta ", " epsilon zeta eta theta"},
		// Multi-byte runes before the word would shift a byte-indexed window.
		"accented": {"Ärger Übel Öde Straße ", " Été Ça Œuvre Ñandú"},
	} {
		t.Run(name, func(t *testing.T) {
			summary := strings.Repeat(words[0], 12) + "Kubernetes" + strings.Repeat(words[1], 12)
			matches := searchMatches(t, "kubernetes", []domain.Item{liveSearchRow("long", "Cluster notes", summary)})
			excerpt := matches["long"].Excerpt
			if !strings.HasPrefix(excerpt, "…") || !strings.HasSuffix(excerpt, "…") {
				t.Fatalf("excerpt = %q, want an ellipsis at each cut end", excerpt)
			}
			inner := strings.TrimSuffix(strings.TrimPrefix(excerpt, "…"), "…")
			if !strings.Contains(summary, inner) {
				t.Fatalf("excerpt %q is not a window of the summary", excerpt)
			}
			fields := strings.Fields(inner)
			if !strings.Contains(" "+summary+" ", " "+fields[0]+" ") || !strings.Contains(" "+summary+" ", " "+fields[len(fields)-1]+" ") {
				t.Fatalf("excerpt %q cuts inside a word", excerpt)
			}
			at := strings.Index(inner, "Kubernetes")
			if at < 0 {
				t.Fatalf("excerpt %q lacks the matched word", excerpt)
			}
			if lead := len([]rune(inner[:at])); lead < 20 {
				t.Fatalf("excerpt %q gives the matched word %d runes of lead-in", excerpt, lead)
			}
			if length := len([]rune(excerpt)); length > excerptMaxRunes+2 {
				t.Fatalf("excerpt is %d runes, want at most %d: %q", length, excerptMaxRunes+2, excerpt)
			}
		})
	}
}

type searchImageEmbedder struct{}

func (searchImageEmbedder) EmbedImage(context.Context, []byte) ([]float32, error) {
	return []float32{1}, nil
}
func (searchImageEmbedder) EmbedText(context.Context, string) ([]float32, error) {
	return []float32{1}, nil
}

// fixedMatches answers every query with its matches.
type fixedMatches struct {
	vectorstore.Store
	matches []vectorstore.Match
}

func (f fixedMatches) Query(context.Context, string, []float32, int, int64) ([]vectorstore.Match, error) {
	return f.matches, nil
}

// Near Matches keep Similar's text floor of 40; the image floor stays 25
// (#149, D6).
func TestNearMatchesUseSimilarsTextFloor(t *testing.T) {
	rows := map[string]domain.Item{}
	for _, id := range []string{"text-39", "text-40", "image-24", "image-25"} {
		rows[id] = liveSearchRow(id, id, "")
	}
	db := &fakeAPIStore{resolve: func(_ context.Context, _ string, ids []string, _ map[string]bool) ([]domain.Item, error) {
		items := []domain.Item{}
		for _, id := range ids {
			items = append(items, rows[id])
		}
		return items, nil
	}}
	s := &server{
		store: db, snapshotStore: withFeeds([]domain.Feed{{FeedID: "news"}}),
		embedder: searchEmbedder{}, vectors: fixedMatches{matches: []vectorstore.Match{{Key: "text-40", Similarity: 40}, {Key: "text-39", Similarity: 39}}},
		imageEmbedder: searchImageEmbedder{}, imageVectors: fixedMatches{matches: []vectorstore.Match{{Key: "image-25", Similarity: 25}, {Key: "image-24", Similarity: 24}}},
		imageSearchFloor: DefaultImageSearchFloor, emit: func(map[string]float64, map[string]string) {},
	}
	got := s.getSearch(context.Background(), s.requestSnapshot("user"), map[string]string{"q": "topic"})
	if got.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	var body struct {
		Related searchGroup `json:"related"`
	}
	if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, item := range body.Related.Window {
		ids = append(ids, item.ItemID)
	}
	slices.Sort(ids)
	if want := []string{"image-25", "text-40"}; !slices.Equal(ids, want) {
		t.Fatalf("Near Matches = %v, want %v", ids, want)
	}
}
