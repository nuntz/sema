package store

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
)

// scopedUnreadItem is one row of a scoped unread fixture: published minutes
// after the fixture's start, so a higher minute is newer.
type scopedUnreadItem struct {
	id, feed string
	minute   int
	score    float64
	fetched  time.Time
	text     string
}

func putScopedUnreadItems(t *testing.T, ctx context.Context, repository *Store, items []scopedUnreadItem) {
	t.Helper()
	start := time.Now().UTC().Truncate(time.Hour).Add(-24 * time.Hour)
	feeds := map[string]bool{}
	for _, item := range items {
		if !feeds[item.feed] {
			putIntegrationFeed(t, ctx, repository, "user", item.feed)
			feeds[item.feed] = true
		}
		published := start.Add(time.Duration(item.minute) * time.Minute)
		fetched := item.fetched
		if fetched.IsZero() {
			fetched = published
		}
		written, err := repository.PutItem(ctx, domain.Item{
			PK: domain.UserPK("user"), SK: domain.ItemSK(published, item.id), FeedPK: "F#" + item.feed, ItemID: item.id, FeedID: item.feed,
			URL: "https://example.com/" + item.id, Title: item.id, PublishedTS: domain.Timestamp(published), FetchedTS: domain.Timestamp(fetched),
			Score: item.score, Size: "M", SearchText: item.text, TTL: time.Now().Add(domain.Retention).Unix(),
		})
		if err != nil || !written {
			t.Fatalf("put %s = %v, %v", item.id, written, err)
		}
	}
}

// scopedUnreadPages follows the cursor to the end of a scoped Chrono unread
// list and returns each page's Item IDs.
func scopedUnreadPages(t *testing.T, ctx context.Context, repository *Store, limit int, allowed, excluded map[string]bool, window domain.FetchWindow) [][]string {
	t.Helper()
	pages := [][]string{}
	cursor := ""
	for range 20 {
		items, next, anchor, err := repository.ItemsForFeeds(ctx, "user", domain.OrderChrono, cursor, limit, false, true, allowed, excluded, window, nil)
		if err != nil {
			t.Fatalf("scoped unread page: %v", err)
		}
		if anchor != nil {
			t.Fatalf("read anchor = %q, want none", anchor.ItemID)
		}
		ids := make([]string, 0, len(items))
		for _, item := range items {
			ids = append(ids, item.ItemID)
		}
		pages = append(pages, ids)
		if next == "" {
			return pages
		}
		cursor = next
	}
	t.Fatalf("cursor never ended: %v", pages)
	return nil
}

func assertPages(t *testing.T, got [][]string, want ...[]string) {
	t.Helper()
	if !slices.EqualFunc(got, want, slices.Equal) {
		t.Fatalf("pages = %v, want %v", got, want)
	}
}

// The scores run against publish order, and e1 and e2 share a publish time,
// which leaves their order to the item ID.
var scopedUnreadFixture = []scopedUnreadItem{
	{id: "a", feed: "dev", minute: 1, score: 0.9},
	{id: "b", feed: "dev", minute: 2, score: 0.1},
	{id: "c-read", feed: "dev", minute: 3, score: 0.8},
	{id: "d", feed: "tools", minute: 4, score: 0.5},
	{id: "e1", feed: "dev", minute: 5, score: 0.3},
	{id: "e2", feed: "dev", minute: 5, score: 0.2},
	{id: "f-other", feed: "news", minute: 6, score: 0.7},
	{id: "g", feed: "dev", minute: 7, score: 0.4},
	{id: "h-read", feed: "tools", minute: 8, score: 0.6},
}

func TestScopedChronoUnreadListPagesNewestFirst(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	putScopedUnreadItems(t, ctx, repository, scopedUnreadFixture)
	if _, err := repository.SetRead(ctx, "user", []string{"c-read", "h-read"}, true); err != nil {
		t.Fatal(err)
	}

	pages := scopedUnreadPages(t, ctx, repository, 2, map[string]bool{"dev": true, "tools": true}, nil, domain.FetchWindow{})
	assertPages(t, pages, []string{"g", "e2"}, []string{"e1", "d"}, []string{"b", "a"})

	if pages := scopedUnreadPages(t, ctx, repository, 2, map[string]bool{}, nil, domain.FetchWindow{}); len(pages) != 1 || len(pages[0]) != 0 {
		t.Fatalf("empty Scope pages = %v, want one empty page", pages)
	}
}

func TestScopedChronoUnreadListQueriesDoNotGrowWithReadItems(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	putScopedUnreadItems(t, ctx, repository, scopedUnreadFixture)
	page := func() QueryStats {
		statsCtx, stats := WithQueryStats(ctx)
		items, _, _, err := repository.ItemsForFeeds(statsCtx, "user", domain.OrderChrono, "", 20, false, true, map[string]bool{"tools": true}, nil, domain.FetchWindow{}, nil)
		if err != nil || len(items) != 2 {
			t.Fatalf("page = %v, %v", items, err)
		}
		return *stats
	}
	before := page()

	read := make([]scopedUnreadItem, 0, 150)
	ids := make([]string, 0, 150)
	for index := range 150 {
		id := fmt.Sprintf("read-%03d", index)
		read = append(read, scopedUnreadItem{id: id, feed: "tools", minute: 10 + index, score: 0.5})
		ids = append(ids, id)
	}
	putScopedUnreadItems(t, ctx, repository, read)
	if _, err := repository.SetRead(ctx, "user", ids, true); err != nil {
		t.Fatal(err)
	}

	if after := page(); after != before || after.Queries != 1 || after.Scanned != len(scopedUnreadFixture) {
		t.Fatalf("stats after 150 Read Items = %+v, before = %+v, want 1 query scanning %d rows", after, before, len(scopedUnreadFixture))
	}
}

func TestScopedChronoUnreadListAppliesWindowAndExcludedItems(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	from := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -1)
	window := domain.FetchWindow{From: from, Before: from.AddDate(0, 0, 1)}
	inside, outside := from.Add(time.Hour), from.Add(-time.Second)
	putScopedUnreadItems(t, ctx, repository, []scopedUnreadItem{
		{id: "a", feed: "dev", minute: 1, score: 0.9, fetched: inside},
		{id: "b-early", feed: "dev", minute: 2, score: 0.8, fetched: outside},
		{id: "c", feed: "dev", minute: 3, score: 0.1, fetched: from},
		{id: "d-hidden", feed: "dev", minute: 4, score: 0.7, fetched: inside},
		{id: "e-read", feed: "dev", minute: 5, score: 0.6, fetched: inside},
		{id: "f-other", feed: "news", minute: 6, score: 0.5, fetched: inside},
		{id: "g", feed: "dev", minute: 7, score: 0.2, fetched: inside},
		{id: "h-late", feed: "dev", minute: 8, score: 0.4, fetched: window.Before},
	})
	if _, err := repository.SetRead(ctx, "user", []string{"e-read"}, true); err != nil {
		t.Fatal(err)
	}
	scope, hidden := map[string]bool{"dev": true}, map[string]bool{"d-hidden": true}

	assertPages(t, scopedUnreadPages(t, ctx, repository, 2, scope, nil, window), []string{"g", "d-hidden"}, []string{"c", "a"})
	assertPages(t, scopedUnreadPages(t, ctx, repository, 2, scope, hidden, domain.FetchWindow{}), []string{"h-late", "g"}, []string{"c", "b-early"}, []string{"a"})
	assertPages(t, scopedUnreadPages(t, ctx, repository, 2, scope, hidden, window), []string{"g", "c"}, []string{"a"})
}

// DynamoDB ends a query page at 1 MB, and the index carries search_text, so a
// few large rows spread the unread set over several index pages.
func TestScopedChronoUnreadListSortsAcrossIndexPages(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	text := strings.Repeat("x", 300_000)
	putScopedUnreadItems(t, ctx, repository, []scopedUnreadItem{
		{id: "a", feed: "dev", minute: 1, score: 0.9, text: text},
		{id: "b", feed: "dev", minute: 2, score: 0.4, text: text},
		{id: "c", feed: "dev", minute: 3, score: 0.8, text: text},
		{id: "d", feed: "dev", minute: 4, score: 0.3, text: text},
		{id: "e", feed: "dev", minute: 5, score: 0.7, text: text},
		{id: "f", feed: "dev", minute: 6, score: 0.2, text: text},
		{id: "g", feed: "dev", minute: 7, score: 0.6, text: text},
		{id: "h", feed: "dev", minute: 8, score: 0.1, text: text},
	})
	ctx, stats := WithQueryStats(ctx)

	pages := scopedUnreadPages(t, ctx, repository, 3, map[string]bool{"dev": true}, nil, domain.FetchWindow{})
	assertPages(t, pages, []string{"h", "g", "f"}, []string{"e", "d", "c"}, []string{"b", "a"})
	if stats.Queries < 2*len(pages) || stats.Scanned != 8*len(pages) {
		t.Fatalf("stats = %+v over %d pages, want several queries and 8 rows for each", *stats, len(pages))
	}
}

func TestScopedChronoUnreadListCursors(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	putScopedUnreadItems(t, ctx, repository, scopedUnreadFixture)
	scope := map[string]bool{"dev": true}
	list := func(cursor string) ([]domain.Item, error) {
		items, _, _, err := repository.ItemsForFeeds(ctx, "user", domain.OrderChrono, cursor, 20, false, true, scope, nil, domain.FetchWindow{}, nil)
		return items, err
	}
	// The walk of live Items issues cursors on rows outside the Scope too.
	unscoped, walked, _, err := repository.ItemsForFeeds(ctx, "user", domain.OrderChrono, "", 4, false, false, nil, nil, domain.FetchWindow{}, nil)
	if err != nil || len(unscoped) != 4 || unscoped[2].ItemID != "f-other" || walked == "" {
		t.Fatalf("unscoped page = %v, cursor %q, %v", unscoped, walked, err)
	}
	outOfScope, err := encodeCursor(key(unscoped[2].PK, unscoped[2].SK))
	if err != nil {
		t.Fatal(err)
	}
	for cursor, want := range map[string][]string{walked: {"e1", "c-read", "b", "a"}, outOfScope: {"e2", "e1", "c-read", "b", "a"}} {
		items, err := list(cursor)
		ids := make([]string, 0, len(items))
		for _, item := range items {
			ids = append(ids, item.ItemID)
		}
		if err != nil || !slices.Equal(ids, want) {
			t.Fatalf("after %s = %v, %v, want %v", cursor, ids, err, want)
		}
	}

	_, scored, _, err := repository.ItemsForFeeds(ctx, "user", domain.OrderInterest, "", 1, false, true, scope, nil, domain.FetchWindow{}, nil)
	if err != nil || scored == "" {
		t.Fatalf("interest cursor = %q, %v", scored, err)
	}
	otherUser, err := encodeCursor(key(domain.UserPK("other"), unscoped[0].SK))
	if err != nil {
		t.Fatal(err)
	}
	for name, cursor := range map[string]string{"scored": scored, "other user": otherUser} {
		if _, err := list(cursor); !errors.Is(err, ErrInvalidCursor) {
			t.Fatalf("%s cursor error = %v, want ErrInvalidCursor", name, err)
		}
	}
}
