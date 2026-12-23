package ingest

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/media"
	"github.com/nuntz/sema/internal/store"
	storycluster "github.com/nuntz/sema/internal/story"
	"github.com/nuntz/sema/internal/vectorstore"
)

// clusterWorld processes arriving Items against DynamoDB Local, with the
// similarities each arrival finds set by the test.
type clusterWorld struct {
	t       *testing.T
	store   *store.Store
	now     time.Time
	judge   judgeQueue
	emitted map[string]float64
}

func newClusterWorld(t *testing.T) *clusterWorld {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	return &clusterWorld{t: t, store: store.New(db, nil, table, "", ""), now: time.Now().UTC()}
}

// has stores a live Item from its own Feed, outside any Cluster.
func (w *clusterWorld) has(ids ...string) {
	w.t.Helper()
	for _, id := range ids {
		w.feed(id)
		if ok, err := w.store.PutItem(context.Background(), domain.Item{
			PK: domain.UserPK("user"), SK: domain.ItemSK(w.now, id), FeedPK: domain.FeedSK(id), ItemID: id, FeedID: id,
			URL: "https://example.com/" + id, Title: id, PublishedTS: domain.Timestamp(w.now), FetchedTS: domain.Timestamp(w.now),
			TTL: w.now.Add(domain.Retention).Unix(),
		}); err != nil || !ok {
			w.t.Fatalf("put %s = %v, %v", id, ok, err)
		}
	}
}

func (w *clusterWorld) feed(id string) {
	w.t.Helper()
	if err := w.store.PutFeed(context.Background(), domain.Feed{
		PK: domain.UserPK("user"), SK: domain.FeedSK(id), FeedID: id, URL: "https://example.com/feeds/" + id, NextFetchAt: domain.Timestamp(w.now),
	}); err != nil {
		w.t.Fatal(err)
	}
}

// clustered stores Items already in a Cluster of the given age.
func (w *clusterWorld) clustered(clusterID string, age time.Duration, members ...string) {
	w.t.Helper()
	w.has(members...)
	created := domain.Timestamp(w.now.Add(-age))
	if ok, err := w.store.CreateCluster(context.Background(), domain.Cluster{
		PK: domain.UserPK("user"), SK: domain.ClusterSK(clusterID), StoryID: clusterID, MemberIDs: members,
		CreatedAt: created, UpdatedAt: created, TTL: w.now.Add(domain.Retention).Unix(),
	}); err != nil || !ok {
		w.t.Fatalf("create cluster %s = %v, %v", clusterID, ok, err)
	}
	for _, item := range w.items(members...) {
		if _, err := w.store.SetItemCluster(context.Background(), item, clusterID); err != nil {
			w.t.Fatal(err)
		}
	}
}

func (w *clusterWorld) items(ids ...string) []domain.Item {
	w.t.Helper()
	items, err := w.store.ResolveItemIDsConsistent(context.Background(), "user", ids, nil)
	if err != nil {
		w.t.Fatal(err)
	}
	return items
}

// arrives processes a new Item whose vector query returns matches.
func (w *clusterWorld) arrives(id string, matches map[string]int) {
	w.t.Helper()
	w.arrivesWith(w.store, id, "", matches)
}

// arrivesWith is arrives over items, for an Item that links to externalURL.
func (w *clusterWorld) arrivesWith(items itemStore, id, externalURL string, matches map[string]int) {
	w.t.Helper()
	w.feed(id)
	w.process(items, id, `"external_url":"`+externalURL+`"`, matches)
}

// process handles a message for id with the extra JSON fields.
func (w *clusterWorld) process(items itemStore, id, fields string, matches map[string]int) {
	w.t.Helper()
	w.run(items, matches, w.message(id, fields))
}

func (w *clusterWorld) message(id, fields string) Message {
	return Message{ID: id, Body: `{"user":"user","feed_id":"` + id + `","item_id":"` + id + `","title":"Title","summary_raw":"Useful summary",` + fields + `,"published_ts":"` + domain.Timestamp(w.now) + `"}`}
}

// run handles one batch of messages, all of which must succeed.
func (w *clusterWorld) run(items itemStore, matches map[string]int, messages ...Message) {
	w.t.Helper()
	found := []vectorstore.Match{}
	for key, similarity := range matches {
		found = append(found, vectorstore.Match{Key: key, Similarity: similarity})
	}
	w.emitted = map[string]float64{}
	h := &Processor{
		Store: items, Media: media.New(nil), Embedder: stubEmbedder{}, ScoringVersion: "1",
		Vectors:     &stubVectorBatchStore{matches: found},
		StoryConfig: storycluster.Config{Threshold: 80, Window: 72 * time.Hour},
		JudgeQueue:  w.judge,
		Emit: func(metrics map[string]float64, _ map[string]string) {
			for name, value := range metrics {
				w.emitted[name] += value
			}
		},
	}
	response, err := h.Run(context.Background(), Batch{Records: messages})
	if err != nil || len(response.Failures) != 0 {
		w.t.Fatalf("batch %v = %#v, %v", messages, response, err)
	}
}

// wantClusters checks the Members of every Cluster that has any, and that
// each Member names the Cluster it is in.
func (w *clusterWorld) wantClusters(want map[string][]string) {
	w.t.Helper()
	rows, err := w.store.Clusters(context.Background(), "user")
	if err != nil {
		w.t.Fatal(err)
	}
	got := map[string][]string{}
	for _, row := range rows {
		if len(row.MemberIDs) == 0 {
			continue
		}
		slices.Sort(row.MemberIDs)
		got[row.StoryID] = row.MemberIDs
		for _, item := range w.items(row.MemberIDs...) {
			if item.StoryID != row.StoryID {
				w.t.Errorf("%s names Cluster %q, want %q", item.ItemID, item.StoryID, row.StoryID)
			}
		}
	}
	if len(got) != len(want) {
		w.t.Fatalf("Clusters = %v, want %v", got, want)
	}
	for id, members := range want {
		if !slices.Equal(got[id], members) {
			w.t.Fatalf("Clusters = %v, want %v", got, want)
		}
	}
}

func TestArrivingItemBringsInEveryLooseMatch(t *testing.T) {
	t.Run("into a new Cluster", func(t *testing.T) {
		w := newClusterWorld(t)
		w.has("best", "good", "unlike")
		w.arrives("new", map[string]int{"best": 90, "good": 83, "unlike": 79})
		w.wantClusters(map[string][]string{"best": {"best", "good", "new"}})
		if w.emitted["StoryCreated"] != 1 || w.emitted["ClustersMerged"] != 0 {
			t.Errorf("metrics = %v, want one Cluster created and none merged", w.emitted)
		}
	})
	t.Run("into the Cluster it joins", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("story", time.Hour, "a", "b")
		w.has("loose")
		w.arrives("new", map[string]int{"loose": 90, "a": 85})
		w.wantClusters(map[string][]string{"story": {"a", "b", "loose", "new"}})
	})
}

func TestArrivingItemMergesTheClustersItMatches(t *testing.T) {
	t.Run("into the oldest, though a newer one matches best", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("newest", time.Hour, "a", "b", "c")
		w.clustered("oldest", 3*time.Hour, "d", "e")
		w.clustered("middle", 2*time.Hour, "f", "g")
		w.clustered("unlike", 4*time.Hour, "h", "i")
		w.arrives("new", map[string]int{"a": 95, "b": 90, "d": 82, "f": 81, "h": 79})
		w.wantClusters(map[string][]string{"oldest": {"a", "b", "c", "d", "e", "f", "g", "new"}, "unlike": {"h", "i"}})
		if w.emitted["ClustersMerged"] != 2 || w.emitted["StoryJoined"] != 1 {
			t.Errorf("metrics = %v, want 2 Clusters merged and one joined", w.emitted)
		}
	})
	t.Run("by ID when they are the same age", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("bravo", time.Hour, "a", "b")
		w.clustered("alpha", time.Hour, "c", "d")
		w.arrives("new", map[string]int{"a": 90, "c": 85})
		w.wantClusters(map[string][]string{"alpha": {"a", "b", "c", "d", "new"}})
	})
	t.Run("through a shared URL below the threshold", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("older", 2*time.Hour, "a", "b")
		w.clustered("newer", time.Hour, "c", "d")
		w.arrivesWith(w.store, "new", "https://example.com/a", map[string]int{"c": 90, "a": 40})
		w.wantClusters(map[string][]string{"older": {"a", "b", "c", "d", "new"}})
	})
}

// racedStore lets another worker act between this one reading its matches
// and writing its Cluster.
type racedStore struct {
	*store.Store
	other func()
}

func (s *racedStore) ResolveItemIDsConsistent(ctx context.Context, userID string, ids []string, read map[string]bool) ([]domain.Item, error) {
	items, err := s.Store.ResolveItemIDsConsistent(ctx, userID, ids, read)
	if other := s.other; other != nil {
		s.other = nil
		other()
	}
	return items, err
}

func TestArrivingItemFollowsWhatAnotherWorkerDid(t *testing.T) {
	t.Run("merged the Cluster it joins", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("older", 2*time.Hour, "a", "b")
		w.clustered("newer", time.Hour, "c", "d")
		w.arrivesWith(&racedStore{w.store, func() { w.arrives("other", map[string]int{"a": 90, "c": 90}) }}, "new", "", map[string]int{"c": 90})
		w.wantClusters(map[string][]string{"older": {"a", "b", "c", "d", "new", "other"}})
	})
	t.Run("merged the other Cluster it matches", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("oldest", 3*time.Hour, "a", "b")
		w.clustered("middle", 2*time.Hour, "c", "d")
		w.clustered("newest", time.Hour, "e", "f")
		w.arrivesWith(&racedStore{w.store, func() { w.arrives("other", map[string]int{"a": 90, "c": 90}) }}, "new", "", map[string]int{"e": 90, "c": 85})
		w.wantClusters(map[string][]string{"oldest": {"a", "b", "c", "d", "e", "f", "new", "other"}})
	})
	t.Run("clustered its loose best match", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("story", time.Hour, "a", "b")
		w.has("loose")
		w.arrivesWith(&racedStore{w.store, func() { w.arrives("other", map[string]int{"a": 90, "loose": 85}) }}, "new", "", map[string]int{"loose": 90})
		w.wantClusters(map[string][]string{"story": {"a", "b", "loose", "new", "other"}})
	})
	t.Run("clustered another loose match", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("older", 2*time.Hour, "a", "b")
		w.clustered("newer", time.Hour, "c", "d")
		w.has("loose")
		w.arrivesWith(&racedStore{w.store, func() { w.arrives("other", map[string]int{"a": 90, "loose": 85}) }}, "new", "", map[string]int{"c": 90, "loose": 85})
		w.wantClusters(map[string][]string{"older": {"a", "b", "c", "d", "loose", "new", "other"}})
	})
}

type failingMergeStore struct{ *store.Store }

func (failingMergeStore) MergeMatches(_ context.Context, _, clusterID string, _ []domain.Item) (string, int, error) {
	return clusterID, 0, errors.New("merge unavailable")
}

func TestArrivingItemStaysInItsBestClusterWhenAMergeFails(t *testing.T) {
	w := newClusterWorld(t)
	w.clustered("older", 2*time.Hour, "a", "b")
	w.clustered("newer", time.Hour, "c", "d")
	w.arrivesWith(failingMergeStore{w.store}, "new", "", map[string]int{"c": 90, "a": 85})
	w.wantClusters(map[string][]string{"older": {"a", "b"}, "newer": {"c", "d", "new"}})
	if w.emitted["ClusterMergeFailed"] != 1 || w.emitted["StoryJoined"] != 1 || w.emitted["StoryAssignmentFailed"] != 0 {
		t.Errorf("metrics = %v, want a failed merge on an Item that joined", w.emitted)
	}
}

// Item workers run side by side, so several Items matching the same Clusters
// can merge them at once.
func TestItemsArrivingTogetherLeaveEachItemInOneCluster(t *testing.T) {
	w := newClusterWorld(t)
	w.clustered("oldest", 3*time.Hour, "a", "b")
	w.clustered("middle", 2*time.Hour, "c", "d")
	w.clustered("newest", time.Hour, "e", "f")
	w.has("loose")
	arrivals := []map[string]int{
		{"a": 90, "c": 85, "loose": 81}, {"c": 90, "e": 85, "loose": 81}, {"e": 90, "a": 85, "loose": 81}, {"loose": 90, "e": 85, "a": 81},
	}
	var workers sync.WaitGroup
	for index, matches := range arrivals {
		workers.Add(1)
		go func() {
			defer workers.Done()
			id := "new-" + strconv.Itoa(index)
			item := domain.Item{ItemID: id, FeedID: id, PublishedTS: domain.Timestamp(w.now), TTL: w.now.Add(domain.Retention).Unix()}
			found := []vectorstore.Match{}
			for key, similarity := range matches {
				found = append(found, vectorstore.Match{Key: key, Similarity: similarity})
			}
			h := &Processor{Store: w.store, Vectors: &stubVectorBatchStore{matches: found}, StoryConfig: storycluster.Config{Threshold: 80, Window: 72 * time.Hour}}
			metrics, err := h.assignCluster(context.Background(), "user", []float32{1, 0}, &item, false)
			if err != nil || metrics["ClusterMergeFailed"] != 0 {
				t.Errorf("%s arriving = %v, %v", id, metrics, err)
			}
		}()
	}
	workers.Wait()
	w.wantClusters(map[string][]string{"oldest": {"a", "b", "c", "d", "e", "f", "loose", "new-0", "new-1", "new-2", "new-3"}})
}

func TestReplayedItemStaysInOneCluster(t *testing.T) {
	for name, matches := range map[string]map[string]int{
		"when it matches another Cluster": {"c": 90},
		"when it matches nothing":         {},
	} {
		t.Run(name, func(t *testing.T) {
			w := newClusterWorld(t)
			w.clustered("older", 2*time.Hour, "a", "b")
			w.clustered("newer", time.Hour, "c", "d")
			w.has("replayed")
			// An arrival claims the Item while its replay still reads it as loose.
			w.process(&racedStore{w.store, func() { w.arrives("other", map[string]int{"a": 90, "replayed": 85}) }}, "replayed", `"reprocess":true`, matches)
			if len(matches) == 0 {
				w.wantClusters(map[string][]string{"older": {"a", "b", "other", "replayed"}, "newer": {"c", "d"}})
				return
			}
			w.wantClusters(map[string][]string{"older": {"a", "b", "c", "d", "other", "replayed"}})
		})
	}
}

func TestArrivingItemJoinsPastAMatchWhoseClusterIsGone(t *testing.T) {
	names := func(w *clusterWorld, id, clusterID string) {
		w.t.Helper()
		if _, err := w.store.SetItemCluster(context.Background(), w.items(id)[0], clusterID); err != nil {
			w.t.Fatal(err)
		}
	}
	t.Run("to its next match's Cluster", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("story", time.Hour, "a", "b")
		w.has("stale")
		names(w, "stale", "gone")
		w.arrives("new", map[string]int{"stale": 95, "a": 85})
		w.wantClusters(map[string][]string{"story": {"a", "b", "new", "stale"}})
	})
	t.Run("to a new Cluster", func(t *testing.T) {
		w := newClusterWorld(t)
		w.has("stale")
		names(w, "stale", "gone")
		w.arrives("new", map[string]int{"stale": 95})
		w.wantClusters(map[string][]string{"stale": {"new", "stale"}})
	})
	t.Run("and restores a match its Cluster no longer lists", func(t *testing.T) {
		w := newClusterWorld(t)
		w.clustered("story", time.Hour, "a", "b")
		w.has("dropped")
		names(w, "dropped", "story")
		w.arrives("new", map[string]int{"dropped": 95, "a": 85})
		w.wantClusters(map[string][]string{"story": {"a", "b", "dropped", "new"}})
	})
}
