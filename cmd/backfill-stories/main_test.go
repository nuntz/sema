package main

import (
	"bytes"
	"context"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/score"
	"github.com/nuntz/sema/internal/store"
	storycluster "github.com/nuntz/sema/internal/story"
)

var config = storycluster.Config{Threshold: 80, Window: 72 * time.Hour}

func TestBackfillRepairsSplitClusters(t *testing.T) {
	db, table := dynamotest.NewTable(t)
	ctx, repository, now := context.Background(), store.New(db, nil, table, "", ""), time.Now().UTC()
	// trailer and bridge are unlike each other; an Item's age is in hours.
	trailer, bridge := []float32{1, 0}, []float32{0, 1}
	for _, item := range []struct {
		id     string
		vector []float32
		age    int
	}{
		{"a", trailer, 9}, {"b", trailer, 8}, // Cluster "older"
		{"c", trailer, 7}, {"d", trailer, 6}, // Cluster "newer"
		{"loose", trailer, 5},
		{"e", bridge, 9}, {"f", bridge, 8}, // Cluster "whole", which nothing else matches
		{"early", []float32{-1, 0}, 80}, {"late", []float32{-1, 0}, 7}, // 73 hours apart
		{"first", []float32{0, -1}, 4}, {"second", []float32{0, -1}, 3}, // in no Cluster yet
	} {
		published := now.Add(-time.Duration(item.age) * time.Hour)
		if err := repository.PutFeed(ctx, domain.Feed{
			PK: domain.UserPK("user"), SK: domain.FeedSK(item.id), FeedID: item.id, URL: "https://example.com/feeds/" + item.id, NextFetchAt: domain.Timestamp(now),
		}); err != nil {
			t.Fatal(err)
		}
		if ok, err := repository.PutItem(ctx, domain.Item{
			PK: domain.UserPK("user"), SK: domain.ItemSK(published, item.id), FeedPK: domain.FeedSK(item.id), ItemID: item.id, FeedID: item.id,
			URL: "https://example.com/" + item.id, Title: "About " + item.id, FeedTitle: "Feed " + item.id, Vector: score.EncodeVector(item.vector),
			PublishedTS: domain.Timestamp(published), FetchedTS: domain.Timestamp(published), TTL: published.Add(domain.Retention).Unix(),
		}); err != nil || !ok {
			t.Fatalf("put %s = %v, %v", item.id, ok, err)
		}
	}
	for id, members := range map[string][]string{"older": {"a", "b"}, "newer": {"c", "d"}, "whole": {"e", "f"}} {
		created := domain.Timestamp(now.Add(-time.Hour))
		if id == "older" {
			created = domain.Timestamp(now.Add(-2 * time.Hour))
		}
		if _, err := repository.CreateCluster(ctx, domain.Cluster{
			PK: domain.UserPK("user"), SK: domain.ClusterSK(id), StoryID: id, MemberIDs: members, CreatedAt: created, UpdatedAt: created, TTL: now.Add(domain.Retention).Unix(),
		}); err != nil {
			t.Fatal(err)
		}
		items, err := repository.ResolveItemIDsConsistent(ctx, "user", members, nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range items {
			if _, err := repository.SetItemCluster(ctx, item, id); err != nil {
				t.Fatal(err)
			}
		}
	}
	// clusters maps each Cluster to its Members, and checks they name it.
	clusters := func() map[string][]string {
		t.Helper()
		rows, err := repository.Clusters(ctx, "user")
		if err != nil {
			t.Fatal(err)
		}
		got := map[string][]string{}
		for _, row := range rows {
			if len(row.MemberIDs) == 0 {
				continue
			}
			slices.Sort(row.MemberIDs)
			got[row.StoryID] = row.MemberIDs
			items, err := repository.ResolveItemIDsConsistent(ctx, "user", row.MemberIDs, nil)
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range items {
				if item.StoryID != row.StoryID {
					t.Errorf("%s names Cluster %q, want %q", item.ItemID, item.StoryID, row.StoryID)
				}
			}
		}
		return got
	}
	backfill := func(apply bool) string {
		t.Helper()
		var output bytes.Buffer
		if err := run(ctx, repository, config, apply, &output); err != nil {
			t.Fatal(err)
		}
		return output.String()
	}
	before := clusters()

	listed := backfill(false)
	for _, want := range []string{
		"into older: About a (Feed a) | About b (Feed b)\n  from newer: About c (Feed c) | About d (Feed d)\n  loose: About loose (Feed loose)\n",
		"into a new Cluster:\n  loose: About first (Feed first) | About second (Feed second)\n",
		"mode=dry-run user=user live=11 merges=2 clusters_absorbed=1 loose_items=3\n",
	} {
		if !strings.Contains(listed, want) {
			t.Errorf("dry run is missing %q in:\n%s", want, listed)
		}
	}
	if strings.Contains(listed, "About e") || strings.Contains(listed, "early") {
		t.Errorf("dry run lists Items with nothing to merge:\n%s", listed)
	}
	if got := clusters(); !reflect.DeepEqual(got, before) {
		t.Fatalf("dry run wrote: Clusters = %v, want %v", got, before)
	}

	backfill(true)
	want := map[string][]string{"older": {"a", "b", "c", "d", "loose"}, "whole": {"e", "f"}, "first": {"first", "second"}}
	if got := clusters(); !reflect.DeepEqual(got, want) {
		t.Fatalf("Clusters = %v, want %v", got, want)
	}

	if again := backfill(true); again != "mode=applied user=user live=11 merges=0 clusters_absorbed=0 loose_items=0\n" {
		t.Errorf("second run = %q, want nothing left to merge", again)
	}
	if got := clusters(); !reflect.DeepEqual(got, want) {
		t.Fatalf("second run changed Clusters to %v, want %v", got, want)
	}
}
