package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/judge"
	"github.com/nuntz/sema/internal/score"
	storycluster "github.com/nuntz/sema/internal/story"
	"github.com/nuntz/sema/internal/vectorstore"
)

// nearbyFloor is the lowest rounded score that makes a Cluster nearby. The
// highest is just under the threshold for joining.
const nearbyFloor = 60

type neighbour struct {
	ItemID string  `json:"item_id"`
	Score  float64 `json:"score"`
	// ArrivedTS is empty when the Item is still indexed but no longer stored.
	ArrivedTS string `json:"arrived_ts,omitempty"`
}

type nearbyCluster struct {
	ClusterID string   `json:"cluster_id"`
	MemberIDs []string `json:"member_ids"` // the live ones
	ShownIDs  []string `json:"shown_ids"`  // the ones its questions list, oldest first
	Score     float64  `json:"score"`      // of its nearest Member that makes it nearby
	// GapHours runs from the publication of the oldest live Member to the Item's.
	GapHours float64 `json:"gap_hours"`
	// The checks and the grade are absent when a question behind them went
	// unanswered, or wasn't asked because the Cluster was skipped.
	NewsOK     *bool  `json:"news_ok,omitempty"`
	OneEventOK *bool  `json:"one_event_ok,omitempty"`
	Grade      string `json:"grade,omitempty"` // also absent when its answer can't be read

	members []domain.Item
	gap     time.Duration
}

// findNearby returns the Items nearest to item, and the Clusters near it,
// highest score first. It returns no Clusters when item turns out to be in one,
// is close enough to join one by itself, or has none nearby, and counts which.
func (h *handler) findNearby(ctx context.Context, userID string, item domain.Item, now time.Time) ([]neighbour, []nearbyCluster, error) {
	matches, err := h.nearest(ctx, userID, item, now)
	if err != nil {
		return nil, nil, err
	}
	items := map[string]domain.Item{}
	ids := make([]string, 0, len(matches))
	for _, match := range matches {
		ids = append(ids, match.Key)
	}
	if err := h.resolve(ctx, userID, ids, items); err != nil {
		return nil, nil, err
	}
	live := slices.DeleteFunc(slices.Clone(matches), func(match vectorstore.Match) bool {
		candidate, ok := items[match.Key]
		return !ok || !domain.Live(candidate, now.Unix())
	})
	clusters := make(map[string]domain.Cluster, len(live)) // by the neighbour in it
	for _, match := range live {
		cluster, err := h.store.ItemCluster(ctx, userID, items[match.Key])
		if err != nil {
			return nil, nil, err
		}
		// Arrival can fail after adding item to a Cluster, and item then names none.
		if slices.Contains(cluster.MemberIDs, item.ItemID) {
			h.count("JudgeItemNotLoose")
			return nil, nil, nil
		}
		clusters[match.Key] = cluster
		// A merge between two of these reads shows in the later one, which then
		// holds for every neighbour it lists. Otherwise both would be nearby.
		for _, other := range live {
			if slices.Contains(cluster.MemberIDs, other.Key) {
				clusters[other.Key] = cluster
			}
		}
	}
	for _, match := range live {
		if storycluster.Qualifies(items[match.Key], item, match.Similarity, h.stories) {
			slog.InfoContext(ctx, "a Loose Item is close enough to a neighbour to join it", "user", userID, "item_id", item.ItemID, "neighbour_id", match.Key)
			h.count("JudgeCloseEnoughToJoin")
			return nil, nil, nil
		}
	}
	nearby := []nearbyCluster{}
	seen := map[string]bool{}
	for _, match := range live { // Nearest first, so a Cluster's first Member here has its score.
		cluster := clusters[match.Key]
		if cluster.StoryID == "" || seen[cluster.StoryID] || match.Similarity < nearbyFloor || !storycluster.WithinWindow(items[match.Key], item, h.stories) {
			continue
		}
		seen[cluster.StoryID] = true
		if err := h.resolve(ctx, userID, cluster.MemberIDs, items); err != nil {
			return nil, nil, err
		}
		members := storycluster.LiveMembers(cluster, items, now.Unix())
		if len(members) < 2 {
			continue
		}
		memberIDs := itemIDs(members)
		slices.Sort(memberIDs)
		gap := judge.Gap(item, members)
		nearby = append(nearby, nearbyCluster{
			ClusterID: cluster.StoryID, MemberIDs: memberIDs, ShownIDs: itemIDs(judge.Shown(members)), Score: match.UnroundedSimilarity,
			GapHours: gap.Hours(), members: members, gap: gap,
		})
	}
	if len(nearby) == 0 {
		h.count("JudgeNoNearbyCluster")
		return nil, nil, nil
	}
	neighbours := make([]neighbour, 0, len(matches))
	for _, match := range matches {
		neighbours = append(neighbours, neighbour{ItemID: match.Key, Score: match.UnroundedSimilarity, ArrivedTS: items[match.Key].FetchedTS})
	}
	// Exact ties go by Cluster ID, as in the replay.
	slices.SortStableFunc(nearby, func(a, b nearbyCluster) int {
		return cmp.Or(cmp.Compare(b.Score, a.Score), cmp.Compare(a.ClusterID, b.ClusterID))
	})
	return neighbours, nearby, nil
}

func itemIDs(items []domain.Item) []string {
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.ItemID)
	}
	return ids
}

// nearest returns the Items nearest to item, nearest first. It asks for one
// more than it needs, because item itself may already be in the index.
func (h *handler) nearest(ctx context.Context, userID string, item domain.Item, now time.Time) ([]vectorstore.Match, error) {
	vector := score.DecodeVector(item.Vector)
	if len(vector) == 0 {
		return nil, errors.New("the Item has no stored vector")
	}
	matches, err := h.vectors.Query(ctx, userID, vector, storycluster.Neighbours+1, now.Unix())
	if err != nil {
		return nil, fmt.Errorf("search for neighbours: %w", err)
	}
	matches = slices.DeleteFunc(matches, func(match vectorstore.Match) bool { return match.Key == item.ItemID })
	slices.SortFunc(matches, func(a, b vectorstore.Match) int {
		return cmp.Or(cmp.Compare(b.UnroundedSimilarity, a.UnroundedSimilarity), cmp.Compare(a.Key, b.Key))
	})
	return matches[:min(len(matches), storycluster.Neighbours)], nil
}

// resolve adds the stored Items of ids to items, reading only those not there.
func (h *handler) resolve(ctx context.Context, userID string, ids []string, items map[string]domain.Item) error {
	missing := slices.DeleteFunc(slices.Clone(ids), func(id string) bool { _, ok := items[id]; return ok })
	resolved, err := h.store.ResolveItemIDsConsistent(ctx, userID, missing, map[string]bool{})
	if err != nil {
		return err
	}
	for _, item := range resolved {
		items[item.ItemID] = item
	}
	return nil
}
