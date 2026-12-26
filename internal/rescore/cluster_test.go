package rescore

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/store"
)

// racedRepository lets an item worker act between the rescore reading the
// Clusters and writing them.
type racedRepository struct {
	*store.Store
	worker func()
}

func (r racedRepository) Clusters(ctx context.Context, userID string) ([]domain.Cluster, error) {
	rows, err := r.Store.Clusters(ctx, userID)
	r.worker()
	return rows, err
}

// clusterStore holds a two-hour-old Cluster "older" of a and b, a one-hour-old
// "newer" of c and d, and a loose Item e.
func clusterStore(t *testing.T) *store.Store {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	repository, ctx, now := store.New(db, nil, table, "", ""), context.Background(), time.Now().UTC()
	for _, id := range []string{"a", "b", "c", "d", "e"} {
		if err := repository.PutFeed(ctx, domain.Feed{
			PK: domain.UserPK("user"), SK: domain.FeedSK(id), FeedID: id, URL: "https://example.com/feeds/" + id, NextFetchAt: domain.Timestamp(now),
		}); err != nil {
			t.Fatal(err)
		}
		if ok, err := repository.PutItem(ctx, domain.Item{
			PK: domain.UserPK("user"), SK: domain.ItemSK(now, id), FeedPK: domain.FeedSK(id), ItemID: id, FeedID: id, URL: "https://example.com/" + id,
			Title: id, PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), TTL: now.Add(domain.Retention).Unix(),
		}); err != nil || !ok {
			t.Fatalf("put %s = %v, %v", id, ok, err)
		}
	}
	for _, cluster := range []struct {
		id      string
		age     time.Duration
		members []string
	}{{"older", 2 * time.Hour, []string{"a", "b"}}, {"newer", time.Hour, []string{"c", "d"}}} {
		created := domain.Timestamp(now.Add(-cluster.age))
		if _, err := repository.CreateCluster(ctx, domain.Cluster{
			PK: domain.UserPK("user"), SK: domain.ClusterSK(cluster.id), StoryID: cluster.id, MemberIDs: cluster.members,
			CreatedAt: created, UpdatedAt: created, TTL: now.Add(domain.Retention).Unix(),
		}); err != nil {
			t.Fatal(err)
		}
		for _, item := range resolve(t, repository, cluster.members...) {
			if _, err := repository.SetItemCluster(ctx, item, cluster.id); err != nil {
				t.Fatal(err)
			}
		}
	}
	return repository
}

func resolve(t *testing.T, repository *store.Store, ids ...string) []domain.Item {
	t.Helper()
	items, err := repository.ResolveItemIDsConsistent(context.Background(), "user", ids, nil)
	if err != nil {
		t.Fatal(err)
	}
	return items
}

func mergeClusters(t *testing.T, repository *store.Store) {
	t.Helper()
	if id, absorbed, err := repository.MergeMatches(context.Background(), "user", "newer", resolve(t, repository, "a")); err != nil || id != "older" || absorbed != 1 {
		t.Fatalf("merge = %q, %d, %v", id, absorbed, err)
	}
}

func rescoreClusters(t *testing.T, repository Repository) Result {
	t.Helper()
	// Ten minutes on, so the test's own writes are no longer recent.
	later := func() time.Time { return time.Now().Add(10 * time.Minute) }
	return rescoreAt(t, repository, later)
}

func rescoreAt(t *testing.T, repository Repository, now func() time.Time) Result {
	t.Helper()
	result, err := (&Engine{Repository: repository, Version: "v", Now: now}).RunUser(context.Background(), "user", true)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

// wantRows checks every Cluster row, pointers included, and what Members name.
func wantRows(t *testing.T, repository *store.Store, want map[string][]string) {
	t.Helper()
	rows, err := repository.Clusters(context.Background(), "user")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string][]string{}
	for _, row := range rows {
		slices.Sort(row.MemberIDs)
		got[row.StoryID] = row.MemberIDs
	}
	if len(got) != len(want) {
		t.Fatalf("Clusters = %v, want %v", got, want)
	}
	for id, members := range want {
		if !slices.Equal(got[id], members) {
			t.Fatalf("Clusters = %v, want %v", got, want)
		}
	}
}

func wantNamed(t *testing.T, repository *store.Store, clusterID string, ids ...string) {
	t.Helper()
	for _, item := range resolve(t, repository, ids...) {
		if item.StoryID != clusterID {
			t.Errorf("%s names Cluster %q, want %q", item.ItemID, item.StoryID, clusterID)
		}
	}
}

func TestRescoreLeavesAClusterThatChangedSinceItWasRead(t *testing.T) {
	t.Run("merged", func(t *testing.T) {
		repository := clusterStore(t)
		result := rescoreClusters(t, racedRepository{repository, func() { mergeClusters(t, repository) }})
		wantRows(t, repository, map[string][]string{"older": {"a", "b", "c", "d"}, "newer": nil})
		wantNamed(t, repository, "older", "a", "b", "c", "d")
		if result.StoriesConsolidated != 0 || result.StoriesDeleted != 0 {
			t.Errorf("result = %+v, want nothing written", result)
		}
	})
	t.Run("joined before it could be dissolved", func(t *testing.T) {
		repository := clusterStore(t)
		// "lone" has one live Member when it is read, and two when it is written.
		if _, err := repository.CreateCluster(context.Background(), domain.Cluster{
			PK: domain.UserPK("user"), SK: domain.ClusterSK("lone"), StoryID: "lone", MemberIDs: []string{"e"},
			CreatedAt: "2026", UpdatedAt: "2026", TTL: time.Now().Add(time.Hour).Unix(),
		}); err != nil {
			t.Fatal(err)
		}
		rescoreClusters(t, racedRepository{repository, func() {
			if _, err := repository.AddClusterMember(context.Background(), "user", "lone", "new", time.Now().Add(time.Hour).Unix()); err != nil {
				t.Fatal(err)
			}
		}})
		wantRows(t, repository, map[string][]string{"older": {"a", "b"}, "newer": {"c", "d"}, "lone": {"e", "new"}})
	})
}

func TestRescoreRemovesPointersOnceNoItemNamesThem(t *testing.T) {
	// c still names the absorbed Cluster, as when naming the survivor failed.
	misnamed := func(t *testing.T) *store.Store {
		repository := clusterStore(t)
		mergeClusters(t, repository)
		if _, err := repository.SetItemCluster(context.Background(), resolve(t, repository, "c")[0], "newer"); err != nil {
			t.Fatal(err)
		}
		return repository
	}
	t.Run("after correcting its Items", func(t *testing.T) {
		repository := misnamed(t)
		rescoreClusters(t, repository)
		wantRows(t, repository, map[string][]string{"older": {"a", "b", "c", "d"}})
		wantNamed(t, repository, "older", "a", "b", "c", "d")
	})
	t.Run("not while an Item it couldn't correct needs one", func(t *testing.T) {
		repository := misnamed(t)
		rescoreClusters(t, racedRepository{repository, func() {
			if _, err := repository.AddClusterMember(context.Background(), "user", "older", "e", time.Now().Add(domain.Retention).Unix()); err != nil {
				t.Fatal(err)
			}
		}})
		wantRows(t, repository, map[string][]string{"older": {"a", "b", "c", "d", "e"}, "newer": nil})
	})
	t.Run("nor the pointers one leads through", func(t *testing.T) {
		repository := misnamed(t)
		// "oldest" absorbs "older", so c's "newer" now leads through it.
		if _, err := repository.CreateCluster(context.Background(), domain.Cluster{
			PK: domain.UserPK("user"), SK: domain.ClusterSK("oldest"), StoryID: "oldest", MemberIDs: []string{"e"},
			CreatedAt: "2026", UpdatedAt: "2026", TTL: time.Now().Add(domain.Retention).Unix(),
		}); err != nil {
			t.Fatal(err)
		}
		if id, _, err := repository.MergeMatches(context.Background(), "user", "oldest", resolve(t, repository, "a")); err != nil || id != "oldest" {
			t.Fatalf("merge = %q, %v", id, err)
		}
		if _, err := repository.SetItemCluster(context.Background(), resolve(t, repository, "c")[0], "newer"); err != nil {
			t.Fatal(err)
		}
		rescoreClusters(t, racedRepository{repository, func() {
			if _, err := repository.AddClusterMember(context.Background(), "user", "oldest", "new", time.Now().Add(domain.Retention).Unix()); err != nil {
				t.Fatal(err)
			}
		}})
		wantRows(t, repository, map[string][]string{"oldest": {"a", "b", "c", "d", "e", "new"}, "older": nil, "newer": nil})
	})
}

func TestRescoreClearsAMemberThatNamesItsClusterThroughAPointer(t *testing.T) {
	repository := clusterStore(t)
	mergeClusters(t, repository)
	ctx := context.Background()
	if _, err := repository.SetItemCluster(ctx, resolve(t, repository, "c")[0], "newer"); err != nil {
		t.Fatal(err)
	}
	// Only c is left of the merged Cluster, as once the others Expire.
	rows, err := repository.Clusters(ctx, "user")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.StoryID == "older" {
			left := row
			left.MemberIDs = []string{"c"}
			if ok, err := repository.ReplaceCluster(ctx, row, left); err != nil || !ok {
				t.Fatalf("replace = %v, %v", ok, err)
			}
		}
	}

	rescoreClusters(t, repository)

	wantRows(t, repository, map[string][]string{})
	wantNamed(t, repository, "", "c")
}

// An Item joins its Cluster before it is stored, and after the rescore has
// listed the live Items, so a recent change says the list can be behind.
func TestRescoreLeavesARecentlyChangedCluster(t *testing.T) {
	repository := clusterStore(t)
	mergeClusters(t, repository)
	if _, err := repository.AddClusterMember(context.Background(), "user", "older", "arriving", time.Now().Add(domain.Retention).Unix()); err != nil {
		t.Fatal(err)
	}
	rescoreAt(t, repository, time.Now)
	wantRows(t, repository, map[string][]string{"older": {"a", "arriving", "b", "c", "d"}, "newer": nil})
}
