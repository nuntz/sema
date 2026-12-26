package main

import (
	"context"
	"net/http"
	"reflect"
	"slices"
	"testing"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/store"
)

// mergedClusters serves two Stories, "one" and "two", before and after they
// merge into "one", beside the untouched "whole". Item c keeps naming "two",
// as it does until the nightly rescore when naming the survivor failed.
func mergedClusters(t *testing.T) (s *server, merge func()) {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	repository, ctx := store.New(db, nil, table, "", ""), context.Background()
	seedClusters(t, repository,
		map[string]string{"a": "wire", "b": "paper", "c": "wire", "d": "blog", "e": "wire", "f": "blog", "other": "blog"},
		map[string][]string{"one": {"a", "b"}, "two": {"c", "d"}, "whole": {"e", "f"}})
	item := func(id string) domain.Item {
		t.Helper()
		items, err := repository.ResolveItemIDsConsistent(ctx, "user", []string{id}, nil)
		if err != nil || len(items) != 1 {
			t.Fatalf("resolve %s = %v, %v", id, items, err)
		}
		return items[0]
	}
	s = &server{store: repository, snapshotStore: repository, vectors: rankedVectors{keys: []string{"a", "b", "c", "d", "other"}}}
	return s, func() {
		t.Helper()
		if id, absorbed, err := repository.MergeMatches(ctx, "user", "two", []domain.Item{item("a")}); err != nil || id != "one" || absorbed != 1 {
			t.Fatalf("merge = %q, %d, %v", id, absorbed, err)
		}
		if _, err := repository.SetItemCluster(ctx, item("c"), "two"); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFrontPageShowsMergedStoriesOnce(t *testing.T) {
	s, merge := mergedClusters(t)
	// stories reads through a cold instance: a merge moves no cached version.
	stories := func() map[string][]string {
		t.Helper()
		got, _ := handleSignedIn(t, &server{store: s.store, snapshotStore: s.snapshotStore}, http.MethodGet, "/api/stories", nil)
		if got.StatusCode != http.StatusOK {
			t.Fatalf("stories = %d: %s", got.StatusCode, got.Body)
		}
		var body struct {
			Stories []struct {
				StoryID string        `json:"story_id"`
				Items   []domain.Item `json:"items"`
			} `json:"stories"`
		}
		decodeJSONBody(t, got.Body, &body)
		members := map[string][]string{}
		for _, story := range body.Stories {
			for _, item := range story.Items {
				members[story.StoryID] = append(members[story.StoryID], item.ItemID)
			}
			slices.Sort(members[story.StoryID])
		}
		return members
	}
	if got, want := stories(), map[string][]string{"one": {"a", "b"}, "two": {"c", "d"}, "whole": {"e", "f"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Stories before the merge = %v, want %v", got, want)
	}

	merge()

	if got, want := stories(), map[string][]string{"one": {"a", "b", "c", "d"}, "whole": {"e", "f"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Stories after the merge = %v, want %v", got, want)
	}
}

func TestSimilarLeavesOutAMergedStory(t *testing.T) {
	s, merge := mergedClusters(t)
	merge()

	ids, _ := similarIDs(t, s, "c", "12")

	if want := []string{"other"}; !slices.Equal(ids, want) {
		t.Fatalf("Similar = %v, want %v: c's Story now holds a, b and d", ids, want)
	}
}
