package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/score"
	"github.com/nuntz/sema/internal/store"
	storycluster "github.com/nuntz/sema/internal/story"
)

type storyStore interface {
	UserIDs(context.Context) ([]string, error)
	LiveItems(context.Context, string) ([]domain.Item, error)
	LoadItemVectors(context.Context, string, []domain.Item) error
	Clusters(context.Context, string) ([]domain.Cluster, error)
	CreateCluster(context.Context, domain.Cluster) (bool, error)
	MergeMatches(context.Context, string, string, []domain.Item) (string, int, error)
}

// merge is a set of matching Items that aren't all in one Cluster yet.
type merge struct {
	// Survivor is the oldest Cluster among them, or zero when all are loose.
	Survivor domain.Cluster
	// Members holds each Cluster's Items by Cluster ID, and the loose under "".
	Members map[string][]domain.Item
}

func main() {
	apply := flag.Bool("apply", false, "write the merges; without it they are only listed")
	flag.Parse()
	repository, _, err := store.FromEnv(context.Background())
	if err != nil {
		panic(err)
	}
	if err := run(context.Background(), repository, storycluster.FromEnv(), *apply, os.Stdout); err != nil {
		panic(err)
	}
}

func run(ctx context.Context, repository storyStore, config storycluster.Config, apply bool, output io.Writer) error {
	users, err := repository.UserIDs(ctx)
	if err != nil {
		return err
	}
	mode := "dry-run"
	if apply {
		mode = "applied"
	}
	for _, userID := range users {
		items, err := repository.LiveItems(ctx, userID)
		if err != nil {
			return fmt.Errorf("list live items for %s: %w", userID, err)
		}
		if err := repository.LoadItemVectors(ctx, userID, items); err != nil {
			return fmt.Errorf("load vectors for %s: %w", userID, err)
		}
		clusters, err := repository.Clusters(ctx, userID)
		if err != nil {
			return fmt.Errorf("list clusters for %s: %w", userID, err)
		}
		merges := planMerges(items, clusters, config)
		absorbed, loose := 0, 0
		for _, planned := range merges {
			loose += len(planned.Members[""])
			for id := range planned.Members {
				if id != "" && id != planned.Survivor.StoryID {
					absorbed++
				}
			}
			fmt.Fprint(output, planned)
			if apply {
				if err := applyMerge(ctx, repository, userID, planned); err != nil {
					return err
				}
			}
		}
		fmt.Fprintf(output, "mode=%s user=%s live=%d merges=%d clusters_absorbed=%d loose_items=%d\n", mode, userID, len(items), len(merges), absorbed, loose)
	}
	return nil
}

// applyMerge writes one merge as an arriving Item would, so it can run while
// Items arrive.
func applyMerge(ctx context.Context, repository storyStore, userID string, planned merge) error {
	clusterID := planned.Survivor.StoryID
	if clusterID == "" {
		founder, now := planned.Members[""][0], domain.Timestamp(time.Now())
		clusterID = founder.ItemID
		if _, err := repository.CreateCluster(ctx, domain.Cluster{
			PK: domain.UserPK(userID), SK: domain.ClusterSK(clusterID), StoryID: clusterID, MemberIDs: []string{clusterID},
			CreatedAt: now, UpdatedAt: now, TTL: founder.TTL,
		}); err != nil {
			return fmt.Errorf("create cluster %s/%s: %w", userID, clusterID, err)
		}
	}
	for _, id := range planned.clusterIDs() {
		if id == planned.Survivor.StoryID && id != "" {
			continue
		}
		survivor, _, err := repository.MergeMatches(ctx, userID, clusterID, planned.Members[id])
		if err != nil {
			return fmt.Errorf("merge clusters for %s: %w", userID, err)
		}
		clusterID = survivor
	}
	return nil
}

// planMerges finds the Items that match, directly or through others, but
// aren't all in one Cluster.
func planMerges(items []domain.Item, clusters []domain.Cluster, config storycluster.Config) []merge {
	items = append([]domain.Item(nil), items...)
	sort.Slice(items, func(i, j int) bool {
		if items[i].PublishedTS != items[j].PublishedTS {
			return items[i].PublishedTS < items[j].PublishedTS
		}
		return items[i].ItemID < items[j].ItemID
	})
	rows := make(map[string]domain.Cluster, len(clusters))
	clusterOf := make(map[string]string)
	for _, row := range clusters {
		rows[row.StoryID] = row
		for _, id := range row.MemberIDs {
			clusterOf[id] = row.StoryID
		}
	}

	parent := make([]int, len(items))
	for index := range parent {
		parent[index] = index
	}
	root := func(index int) int {
		for parent[index] != index {
			parent[index] = parent[parent[index]]
			index = parent[index]
		}
		return index
	}
	firstOf := make(map[string]int)
	vectors := make([][]float32, len(items))
	published := make([]time.Time, len(items))
	for index, item := range items {
		// Qualifies rejects an Item whose time doesn't parse.
		published[index], _ = time.Parse(time.RFC3339Nano, item.PublishedTS)
		vectors[index] = score.DecodeVector(item.Vector)
		if id := clusterOf[item.ItemID]; id != "" {
			if first, ok := firstOf[id]; ok {
				parent[root(index)] = root(first)
			} else {
				firstOf[id] = index
			}
		}
	}
	for index, item := range items {
		// In published order, the first Item outside the window ends the search.
		for earlier := index - 1; earlier >= 0 && published[index].Sub(published[earlier]) <= config.Window; earlier-- {
			if root(earlier) == root(index) || len(vectors[index]) == 0 || len(vectors[earlier]) != len(vectors[index]) {
				continue
			}
			similarity := int(math.Round(score.Dot(vectors[earlier], vectors[index]) * 100))
			if storycluster.Qualifies(items[earlier], item, similarity, config) {
				parent[root(index)] = root(earlier)
			}
		}
	}

	groups := make(map[int]*merge)
	order := []int{}
	for index, item := range items {
		group := root(index)
		if groups[group] == nil {
			groups[group] = &merge{Members: map[string][]domain.Item{}}
			order = append(order, group)
		}
		planned, id := groups[group], clusterOf[item.ItemID]
		if id != "" {
			item.StoryID = id // The row decides; the Item's copy can lag a merge.
		}
		planned.Members[id] = append(planned.Members[id], item)
		if row := rows[id]; id != "" && (planned.Survivor.StoryID == "" || row.Older(planned.Survivor)) {
			planned.Survivor = row
		}
	}
	merges := []merge{}
	for _, group := range order {
		if planned := groups[group]; len(planned.Members) > 1 || len(planned.Members[""]) > 1 {
			merges = append(merges, *planned)
		}
	}
	return merges
}

// clusterIDs lists the Clusters in m by ID, the loose Items' "" first.
func (m merge) clusterIDs() []string {
	ids := make([]string, 0, len(m.Members))
	for id := range m.Members {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// String lists the Items a merge brings together, for judging a dry run.
func (m merge) String() string {
	var text strings.Builder
	if m.Survivor.StoryID == "" {
		text.WriteString("into a new Cluster:\n")
	} else {
		fmt.Fprintf(&text, "into %s: %s\n", m.Survivor.StoryID, titles(m.Members[m.Survivor.StoryID]))
	}
	for _, id := range m.clusterIDs() {
		if id != "" && id != m.Survivor.StoryID {
			fmt.Fprintf(&text, "  from %s: %s\n", id, titles(m.Members[id]))
		}
	}
	if loose := m.Members[""]; len(loose) > 0 {
		fmt.Fprintf(&text, "  loose: %s\n", titles(loose))
	}
	return text.String()
}

func titles(items []domain.Item) string {
	listed := make([]string, 0, len(items))
	for _, item := range items {
		listed = append(listed, fmt.Sprintf("%s (%s)", item.Title, item.FeedTitle))
	}
	return strings.Join(listed, " | ")
}
