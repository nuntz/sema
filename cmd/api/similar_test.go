package main

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/store"
	"github.com/nuntz/sema/internal/vectorstore"
)

// rankedVectors finds the same Items close to anything, in order, and returns
// at most the requested number of them.
type rankedVectors struct {
	vectorstore.Store
	keys []string
}

func (rankedVectors) Get(context.Context, string) ([]float32, error) { return []float32{1}, nil }

func (r rankedVectors) Query(_ context.Context, _ string, _ []float32, limit int, _ int64) ([]vectorstore.Match, error) {
	matches := []vectorstore.Match{}
	for index, key := range r.keys {
		if len(matches) == limit {
			break
		}
		matches = append(matches, vectorstore.Match{Key: key, Similarity: 90 - index})
	}
	return matches, nil
}

// seedClusters writes one live Item per id, in the Feed named by feeds, and a
// Cluster per entry of clusters holding its Member IDs.
func seedClusters(t *testing.T, repository *store.Store, feeds map[string]string, clusters map[string][]string) {
	t.Helper()
	ctx, now := context.Background(), time.Now().UTC()
	written := map[string]domain.Item{}
	for id, feed := range feeds {
		if err := repository.PutFeed(ctx, domain.Feed{
			PK: domain.UserPK("user"), SK: domain.FeedSK(feed), FeedID: feed, URL: "https://example.com/" + feed, NextFetchAt: domain.Timestamp(now),
		}); err != nil {
			t.Fatalf("put feed: %v", err)
		}
		item := domain.Item{
			PK: domain.UserPK("user"), SK: domain.ItemSK(now, id), FeedPK: "F#" + feed, ItemID: id, FeedID: feed,
			URL: "https://example.com/" + id, Title: id, PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now),
			Score: 1, Size: "M", TTL: now.Add(domain.Retention).Unix(),
		}
		if ok, err := repository.PutItem(ctx, item); err != nil || !ok {
			t.Fatalf("put %s = %v, %v", id, ok, err)
		}
		written[id] = item
	}
	for clusterID, members := range clusters {
		if _, err := repository.CreateCluster(ctx, domain.Cluster{
			PK: domain.UserPK("user"), SK: domain.ClusterSK(clusterID), StoryID: clusterID, MemberIDs: members,
			CreatedAt: domain.Timestamp(now), UpdatedAt: domain.Timestamp(now), TTL: now.Add(domain.Retention).Unix(),
		}); err != nil {
			t.Fatalf("put cluster: %v", err)
		}
		for _, id := range members {
			if _, err := repository.SetItemCluster(ctx, written[id], clusterID); err != nil {
				t.Fatalf("set %s cluster: %v", id, err)
			}
		}
	}
}

func similarIDs(t *testing.T, s *server, itemID, limit string) ([]string, map[string]bool) {
	t.Helper()
	got, _ := handleSignedIn(t, s, http.MethodGet, "/api/items/"+itemID+"/similar", map[string]string{"limit": limit})
	if got.StatusCode != http.StatusOK {
		t.Fatalf("similar = %d: %s", got.StatusCode, got.Body)
	}
	var body struct {
		Items []domain.Item `json:"items"`
	}
	decodeJSONBody(t, got.Body, &body)
	ids, read := []string{}, map[string]bool{}
	for _, item := range body.Items {
		ids = append(ids, item.ItemID)
		read[item.ItemID] = item.Read
	}
	return ids, read
}

// Similar leaves out the source Item's own Story, whose Members the reader
// lists as "Also covered by", and still fills its limit; Read Items stay
// (#149, D7).
func TestSimilarLeavesOutTheSourcesStory(t *testing.T) {
	db, table := dynamotest.NewTable(t)
	repository := store.New(db, nil, table, "", "")
	seedClusters(t, repository,
		map[string]string{"source": "wire", "covered": "paper", "also": "blog", "read": "blog", "other": "blog"},
		map[string][]string{"story": {"source", "covered", "also"}})
	s := &server{store: repository, snapshotStore: repository, vectors: rankedVectors{keys: []string{"source", "covered", "also", "read", "other"}}}
	mustOK(t, s, http.MethodPost, "/api/items/read-batch", nil, `{"ids":["read"]}`)

	ids, read := similarIDs(t, s, "source", "2")

	if want := []string{"read", "other"}; !slices.Equal(ids, want) {
		t.Fatalf("Similar = %v, want %v", ids, want)
	}
	if !read["read"] {
		t.Error("a Read Item in Similar is not marked Read")
	}
}

// A Cluster of one Source is no Story: the reader lists none of its Members,
// so Similar keeps them.
func TestSimilarKeepsASameSourceClustersMembers(t *testing.T) {
	db, table := dynamotest.NewTable(t)
	repository := store.New(db, nil, table, "", "")
	seedClusters(t, repository,
		map[string]string{"source": "wire", "sibling": "wire", "other": "blog"},
		map[string][]string{"cluster": {"source", "sibling"}})
	s := &server{store: repository, snapshotStore: repository, vectors: rankedVectors{keys: []string{"source", "sibling", "other"}}}

	ids, _ := similarIDs(t, s, "source", "12")

	if want := []string{"sibling", "other"}; !slices.Equal(ids, want) {
		t.Fatalf("Similar = %v, want %v", ids, want)
	}
}
