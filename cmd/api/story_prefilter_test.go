package main

import (
	"context"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/nuntz/sema/cmd/api/internal/requestsnapshot"
	"github.com/nuntz/sema/internal/domain"
	storycluster "github.com/nuntz/sema/internal/story"
)

// A Story render resolves only the Clusters the live Item index says can
// render, and shows exactly what resolving every Cluster shows (#169).
func TestStoryRenderResolvesOnlyTheClustersThatRender(t *testing.T) {
	now := time.Now().UTC()
	today, yesterday := now.Add(-time.Hour), now.Add(-24*time.Hour)
	db := newClusteredStore(now)
	db.put("today", "today-news", "news", today)
	db.put("today", "today-wire", "wire", today)
	db.put("yesterday", "yesterday-news", "news", yesterday)
	db.put("yesterday", "yesterday-wire", "wire", yesterday)
	db.put("both-days", "both-days-news", "news", today)
	db.put("both-days", "both-days-wire", "wire", yesterday)
	db.put("one-source", "one-source-1", "news", today)
	db.put("one-source", "one-source-2", "news", today)
	db.put("expired", "expired-news", "news", today)
	db.put("expired", "expired-wire", "wire", today)
	db.expire("expired-news", "expired-wire")
	db.put("all-read", "all-read-news", "news", today)
	db.put("all-read", "all-read-wire", "wire", today)
	db.put("one-unread", "one-unread-news", "news", today)
	db.put("one-unread", "one-unread-wire", "wire", today)
	db.put("half-in-scope", "half-in-scope-news", "news", today)
	db.put("half-in-scope", "half-in-scope-blog", "blog", today)
	db.put("unread-off-scope", "unread-off-scope-news", "news", today)
	db.put("unread-off-scope", "unread-off-scope-wire", "wire", today)
	db.put("unread-off-scope", "unread-off-scope-blog", "blog", today)
	db.put("off-scope", "off-scope-blog", "blog", today)
	db.put("off-scope", "off-scope-zine", "zine", today)
	db.put("removed-feed", "removed-feed-news", "news", today)
	db.put("removed-feed", "removed-feed-gone", "gone", today)
	db.put("joined", "joined-news", "news", today)
	db.read("all-read-news", "all-read-wire", "one-unread-news", "unread-off-scope-news", "unread-off-scope-wire")

	s := &server{store: db.api(), snapshotStore: db.snapshots}
	db.loadIndex(t, s)
	// The second Source joins after this instance loaded its index.
	db.put("joined", "joined-wire", "wire", today)

	everyFeed := map[string]bool{"news": true, "wire": true, "blog": true, "zine": true}
	scoped := map[string]bool{"news": true, "wire": true}
	todayWindow := domain.FetchWindow{From: now.Add(-12 * time.Hour), Before: now.Add(time.Hour)}
	yesterdayWindow := domain.FetchWindow{From: now.Add(-36 * time.Hour), Before: now.Add(-12 * time.Hour)}
	for _, test := range []struct {
		name    string
		filters storyFilters
		want    []string
	}{
		{"unread only, Today", storyFilters{Allowed: everyFeed, UnreadOnly: true, Window: todayWindow},
			[]string{"half-in-scope", "joined", "off-scope", "one-unread", "today", "unread-off-scope"}},
		{"unread only, Yesterday", storyFilters{Allowed: everyFeed, UnreadOnly: true, Window: yesterdayWindow},
			[]string{"yesterday"}},
		{"unread only, All", storyFilters{Allowed: everyFeed, UnreadOnly: true},
			[]string{"both-days", "half-in-scope", "joined", "off-scope", "one-unread", "today", "unread-off-scope", "yesterday"}},
		{"Read included, Today", storyFilters{Allowed: everyFeed, Window: todayWindow},
			[]string{"all-read", "half-in-scope", "joined", "off-scope", "one-unread", "today", "unread-off-scope"}},
		{"Read included, Yesterday", storyFilters{Allowed: everyFeed, Window: yesterdayWindow},
			[]string{"yesterday"}},
		{"Read included, All", storyFilters{Allowed: everyFeed},
			[]string{"all-read", "both-days", "half-in-scope", "joined", "off-scope", "one-unread", "today", "unread-off-scope", "yesterday"}},
		{"unread only, All, in a Scope", storyFilters{Allowed: scoped, UnreadOnly: true},
			[]string{"both-days", "joined", "one-unread", "today", "yesterday"}},
		{"unread only, Today, in a Scope", storyFilters{Allowed: scoped, UnreadOnly: true, Window: todayWindow},
			[]string{"joined", "one-unread", "today"}},
		{"Read included, All, in a Scope", storyFilters{Allowed: scoped},
			[]string{"all-read", "both-days", "joined", "one-unread", "today", "unread-off-scope", "yesterday"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			resolved := db.wantSameAsFullResolve(t, s, test.filters, test.want)
			if want := db.members(test.want...); !slices.Equal(resolved, want) {
				t.Errorf("resolved %v, want only the rendered Clusters' Members %v", resolved, want)
			}
		})
	}
}

// The live Item index can miss an Item that was Read on another instance
// before this one saw it, for up to 10 minutes. A Story keeps such a Member,
// and a Story it is the second Source of still renders.
func TestStoryRenderKeepsAMemberReadBeforeTheIndexSawIt(t *testing.T) {
	now := time.Now().UTC()
	fetched := now.Add(-time.Hour)
	db := newClusteredStore(now)
	db.put("story", "seen", "news", fetched)
	s := &server{store: db.api(), snapshotStore: db.snapshots}
	db.loadIndex(t, s)
	db.put("story", "read-elsewhere", "wire", fetched)
	db.read("read-elsewhere")

	for _, test := range []struct {
		name    string
		filters storyFilters
		want    []string
	}{
		{"unread only", storyFilters{Allowed: map[string]bool{"news": true, "wire": true}, UnreadOnly: true}, []string{"story"}},
		{"Read included", storyFilters{Allowed: map[string]bool{"news": true, "wire": true}}, []string{"story"}},
		{"in a Scope without its Feed", storyFilters{Allowed: map[string]bool{"news": true}}, []string{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			db.wantSameAsFullResolve(t, s, test.filters, test.want)
		})
	}
}

// clusteredStore is a user's Clusters and Items, served to a server through
// fakes: a resolver that records the IDs it receives, and the live Item index.
type clusteredStore struct {
	now       time.Time
	clusters  []domain.Cluster
	items     map[string]domain.Item
	snapshots *fakeSnapshotStore
	resolved  []string
}

func newClusteredStore(now time.Time) *clusteredStore {
	snapshots := withFeeds([]domain.Feed{{FeedID: "news", Title: "News"}, {FeedID: "wire", Title: "Wire"}, {FeedID: "blog", Title: "Blog"}, {FeedID: "zine", Title: "Zine"}})
	snapshots.markers = map[string]bool{}
	return &clusteredStore{now: now, items: map[string]domain.Item{}, snapshots: snapshots}
}

// put ingests an unread Item from feedID, fetched when given, and joins it to
// clusterID. It enters the unread index at once, and the full live Item index
// on the next loadIndex.
func (c *clusteredStore) put(clusterID, id, feedID string, fetched time.Time) {
	c.items[id] = domain.Item{
		SK: domain.ItemSK(fetched, id), ItemID: id, FeedID: feedID, Title: id, Score: float64(len(c.items)),
		PublishedTS: domain.Timestamp(fetched), FetchedTS: domain.Timestamp(fetched), TTL: c.now.Add(time.Hour).Unix(),
	}
	c.snapshots.unread = append(c.snapshots.unread, liveEntriesOf(c.items[id])...)
	index := slices.IndexFunc(c.clusters, func(row domain.Cluster) bool { return row.StoryID == clusterID })
	if index < 0 {
		index = len(c.clusters)
		c.clusters = append(c.clusters, domain.Cluster{StoryID: clusterID})
	}
	c.clusters[index].MemberIDs = append(c.clusters[index].MemberIDs, id)
}

// read marks ids Read, which drops them from the unread index.
func (c *clusteredStore) read(ids ...string) {
	for _, id := range ids {
		c.snapshots.markers[id] = true
	}
	c.snapshots.unread = slices.DeleteFunc(c.snapshots.unread, func(row domain.LiveItemEntry) bool { return slices.Contains(ids, row.ItemID) })
}

// expire ends the Live Window of ids.
func (c *clusteredStore) expire(ids ...string) {
	for _, id := range ids {
		item := c.items[id]
		item.TTL = c.now.Add(-time.Minute).Unix()
		c.items[id] = item
	}
	c.snapshots.unread = slices.DeleteFunc(c.snapshots.unread, func(row domain.LiveItemEntry) bool { return slices.Contains(ids, row.ItemID) })
}

// loadIndex loads s's live Item index in full, so what arrives later reaches
// it only through the unread top-up.
func (c *clusteredStore) loadIndex(t *testing.T, s *server) {
	t.Helper()
	c.snapshots.live = nil
	for _, item := range c.items {
		c.snapshots.live = append(c.snapshots.live, liveEntriesOf(item)...)
	}
	if _, err := s.requestSnapshot("user").LiveItems(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func (c *clusteredStore) api() *fakeAPIStore {
	return &fakeAPIStore{
		clusters: func(context.Context, string) ([]domain.Cluster, error) { return slices.Clone(c.clusters), nil },
		resolve: func(context.Context, string, []string, map[string]bool) ([]domain.Item, error) {
			panic("Story Members were resolved eventually consistent")
		},
		resolveConsistent: func(_ context.Context, _ string, ids []string, read map[string]bool) ([]domain.Item, error) {
			c.resolved = append(c.resolved, ids...)
			items := []domain.Item{}
			for _, id := range ids {
				if item, ok := c.items[id]; ok && item.TTL > c.now.Unix() {
					item.Read = read[id]
					items = append(items, item)
				}
			}
			return items, nil
		},
		signalValuesConsistent: func(_ context.Context, _ string, ids []string) (map[string]int, error) {
			values := map[string]int{}
			for _, id := range ids {
				values[id] = 1
			}
			return values, nil
		},
	}
}

// members returns the sorted Member IDs of the given Clusters.
func (c *clusteredStore) members(clusterIDs ...string) []string {
	var ids []string
	for _, row := range c.clusters {
		if slices.Contains(clusterIDs, row.StoryID) {
			ids = append(ids, row.MemberIDs...)
		}
	}
	slices.Sort(ids)
	return ids
}

// wantSameAsFullResolve asserts that s renders the Stories want for filters,
// with the same Stories and hidden Member IDs as resolving every Cluster
// gives, and returns the sorted IDs s resolved.
func (c *clusteredStore) wantSameAsFullResolve(t *testing.T, s *server, filters storyFilters, want []string) []string {
	t.Helper()
	ctx := context.Background()
	wantStories, wantHidden := renderEveryCluster(t, s, s.requestSnapshot("user"), filters)
	c.resolved = nil
	stories, hidden, err := s.loadAndRenderStories(ctx, s.requestSnapshot("user"), filters)
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, 0, len(stories))
	for _, story := range stories {
		ids = append(ids, story.StoryID)
	}
	slices.Sort(ids)
	if !slices.Equal(ids, want) {
		t.Errorf("rendered %v, want %v", ids, want)
	}
	if !reflect.DeepEqual(stories, wantStories) {
		t.Errorf("Stories = %+v, want those of the full resolve %+v", stories, wantStories)
	}
	if !reflect.DeepEqual(hidden, wantHidden) {
		t.Errorf("hidden Members = %v, want those of the full resolve %v", hidden, wantHidden)
	}
	slices.Sort(c.resolved)
	return c.resolved
}

// renderEveryCluster is the Story render as it was before the live Item index
// chose which Clusters to resolve: the oracle for what a Story list shows.
func renderEveryCluster(t *testing.T, s *server, user *requestsnapshot.Snapshot, filters storyFilters) ([]storycluster.Rendered, map[string]bool) {
	t.Helper()
	ctx := context.Background()
	read, _, err := user.ReadMarkers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := s.store.Clusters(ctx, user.UserID())
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, row := range rows {
		ids = append(ids, row.MemberIDs...)
	}
	resolved, err := s.store.ResolveItemIDsConsistent(ctx, user.UserID(), ids, read)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	items := slices.DeleteFunc(resolved, func(item domain.Item) bool {
		return !domain.Live(item, now) || !filters.Window.Contains(item.FetchedTS)
	})
	if err := s.applyFeedPresentation(ctx, user, items); err != nil {
		t.Fatal(err)
	}
	if err := s.prepareItemsWith(ctx, user.UserID(), items, s.store.SignalValuesConsistent); err != nil {
		t.Fatal(err)
	}
	byID := make(map[string]domain.Item, len(items))
	for _, item := range items {
		byID[item.ItemID] = item
	}
	members := make(map[string][]domain.Item, len(rows))
	for _, row := range rows {
		members[row.StoryID] = storycluster.LiveMembers(row, byID, now)
	}
	return storycluster.Render(rows, members, filters.Allowed, filters.UnreadOnly, filters.Model, filters.Tag)
}

// liveEntriesOf returns the live Item index's entries for items.
func liveEntriesOf(items ...domain.Item) []domain.LiveItemEntry {
	entries := make([]domain.LiveItemEntry, 0, len(items))
	for _, item := range items {
		entries = append(entries, domain.LiveItemEntry{ItemID: item.ItemID, FeedID: item.FeedID, FetchedTS: item.FetchedTS, TTL: item.TTL})
	}
	return entries
}
