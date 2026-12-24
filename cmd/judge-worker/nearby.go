package main

import (
	"cmp"
	"context"
	"encoding/json"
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

// record is what the Verdict log holds for one Item. Scores are unrounded.
type record struct {
	JudgeVersion       string          `json:"judge_version"`
	ItemID             string          `json:"item_id"`
	ArrivedTS          string          `json:"arrived_ts"`
	ArrivalToJudgingMS int64           `json:"arrival_to_judging_ms"`
	Neighbours         []neighbour     `json:"neighbours"`
	NearbyClusters     []nearbyCluster `json:"nearby_clusters"`
}

type neighbour struct {
	ItemID string  `json:"item_id"`
	Score  float64 `json:"score"`
	// ArrivedTS is empty when the Item is still indexed but no longer stored.
	ArrivedTS string `json:"arrived_ts,omitempty"`
}

type nearbyCluster struct {
	ClusterID string   `json:"cluster_id"`
	MemberIDs []string `json:"member_ids"` // the live ones
	Score     float64  `json:"score"`      // of its nearest Member that makes it nearby
}

// logNearby finds the Clusters near item and writes a record of them. It
// writes none when item turns out to be in a Cluster, is close enough to join
// one by itself, or has none nearby, and counts which.
func (h *handler) logNearby(ctx context.Context, userID string, item domain.Item) error {
	arrived, err := time.Parse(time.RFC3339Nano, item.FetchedTS)
	if err != nil {
		return fmt.Errorf("read arrival time: %w", err)
	}
	now := h.now()
	matches, err := h.nearest(ctx, userID, item, now)
	if err != nil {
		return err
	}
	items := map[string]domain.Item{}
	ids := make([]string, 0, len(matches))
	for _, match := range matches {
		ids = append(ids, match.Key)
	}
	if err := h.resolve(ctx, userID, ids, items); err != nil {
		return err
	}
	live := slices.DeleteFunc(slices.Clone(matches), func(match vectorstore.Match) bool {
		candidate, ok := items[match.Key]
		return !ok || !domain.Live(candidate, now.Unix())
	})
	clusters := make(map[string]domain.Cluster, len(live)) // by the neighbour in it
	for _, match := range live {
		cluster, err := h.store.ItemCluster(ctx, userID, items[match.Key])
		if err != nil {
			return err
		}
		// Arrival can fail after adding item to a Cluster, and item then names none.
		if slices.Contains(cluster.MemberIDs, item.ItemID) {
			h.count("JudgeItemNotLoose")
			return nil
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
			return nil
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
			return err
		}
		members := storycluster.LiveMembers(cluster, items, now.Unix())
		if len(members) < 2 {
			continue
		}
		memberIDs := make([]string, 0, len(members))
		for _, member := range members {
			memberIDs = append(memberIDs, member.ItemID)
		}
		slices.Sort(memberIDs)
		nearby = append(nearby, nearbyCluster{ClusterID: cluster.StoryID, MemberIDs: memberIDs, Score: match.UnroundedSimilarity})
	}
	if len(nearby) == 0 {
		h.count("JudgeNoNearbyCluster")
		return nil
	}
	neighbours := make([]neighbour, 0, len(matches))
	for _, match := range matches {
		neighbours = append(neighbours, neighbour{ItemID: match.Key, Score: match.UnroundedSimilarity, ArrivedTS: items[match.Key].FetchedTS})
	}
	encoded, err := json.Marshal(record{
		JudgeVersion: judge.Version, ItemID: item.ItemID, ArrivedTS: item.FetchedTS, ArrivalToJudgingMS: now.Sub(arrived).Milliseconds(),
		Neighbours: neighbours, NearbyClusters: nearby,
	})
	if err != nil {
		return err
	}
	return h.log.PutVerdictRecord(ctx, userID, item.ItemID, arrived, encoded)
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
