package store

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"slices"
	"strconv"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/nuntz/sema/internal/domain"
)

const (
	// clusterAttempts bounds how often a Cluster write that lost to another
	// worker reads the rows again and retries.
	clusterAttempts = 5
	// maxClusterMerges bounds how many merges a Cluster ID is followed
	// through. The nightly rescore removes the pointers, so chains stay short.
	maxClusterMerges = 20
)

// AddClusterMember adds an Item to clusterID, or to the Cluster it was merged
// into, and returns the ID of the Cluster it joined.
func (s *Store) AddClusterMember(ctx context.Context, userID, clusterID, itemID string, ttl int64) (string, error) {
	if userID == "" || clusterID == "" || itemID == "" || ttl == 0 {
		return "", errors.New("cluster member identity and ttl are required")
	}
	for attempt := range clusterAttempts {
		if err := s.clusterBackoff(ctx, attempt); err != nil {
			return "", err
		}
		cluster, err := s.Cluster(ctx, userID, clusterID)
		if err != nil {
			return "", err
		}
		add := s.addClusterMembers(cluster, []string{itemID}, ttl)
		_, err = s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
			TableName: add.TableName, Key: add.Key, UpdateExpression: add.UpdateExpression, ConditionExpression: add.ConditionExpression,
			ExpressionAttributeNames: add.ExpressionAttributeNames, ExpressionAttributeValues: add.ExpressionAttributeValues,
		})
		var conditional *types.ConditionalCheckFailedException
		if !errors.As(err, &conditional) {
			return cluster.StoryID, err
		}
	}
	return "", fmt.Errorf("add %s to Cluster %s: other workers kept changing it for %d attempts", itemID, clusterID, clusterAttempts)
}

// MergeMatches brings each of matches, live Items that match a Member of
// clusterID, into one Cluster: a loose Item joins it, and an Item in another
// Cluster merges the two into the older (ADR 0010). It returns the ID of the
// Cluster that holds them and how many Clusters it absorbed. A match that
// fails doesn't stop the rest, and the error covers every one that did.
func (s *Store) MergeMatches(ctx context.Context, userID, clusterID string, matches []domain.Item) (string, int, error) {
	absorbed := 0
	var failed error
	for _, match := range matches {
		survivor, merged, err := s.mergeMatch(ctx, userID, clusterID, match)
		if err != nil {
			failed = errors.Join(failed, fmt.Errorf("merge %s into Cluster %s: %w", match.ItemID, clusterID, err))
			continue
		}
		clusterID = survivor
		if merged {
			absorbed++
		}
	}
	return clusterID, absorbed, failed
}

func (s *Store) mergeMatch(ctx context.Context, userID, clusterID string, match domain.Item) (string, bool, error) {
	for attempt := range clusterAttempts {
		if err := s.clusterBackoff(ctx, attempt); err != nil {
			return "", false, err
		}
		cluster, err := s.Cluster(ctx, userID, clusterID)
		if err != nil {
			return "", false, err
		}
		other, err := s.listingCluster(ctx, userID, match)
		if err != nil {
			return "", false, err
		}
		switch other.StoryID {
		case cluster.StoryID:
			return cluster.StoryID, false, nil
		case "":
			err = s.transact(ctx, []types.TransactWriteItem{
				{Update: s.addClusterMembers(cluster, []string{match.ItemID}, match.TTL)},
				{Update: s.nameCluster(match, cluster.StoryID)},
			})
			if err == nil {
				return cluster.StoryID, false, nil
			}
		default:
			survivor, absorbed := cluster, other
			if other.Older(cluster) {
				survivor, absorbed = other, cluster
			}
			err = s.transact(ctx, []types.TransactWriteItem{
				{Update: s.addClusterMembers(survivor, absorbed.MemberIDs, absorbed.TTL)},
				{Update: s.pointCluster(absorbed, survivor.StoryID)},
			})
			if err == nil {
				s.nameClusterOnItems(ctx, userID, absorbed.MemberIDs, survivor.StoryID)
				return survivor.StoryID, true, nil
			}
		}
		if !isTransactionCanceled(err) {
			return "", false, err
		}
		current, err := s.ResolveItemIDsConsistent(ctx, userID, []string{match.ItemID}, map[string]bool{})
		if err != nil {
			return "", false, err
		}
		if len(current) == 0 || !domain.Live(current[0], s.now().Unix()) {
			return cluster.StoryID, false, nil // It Expired or its Feed was removed, so nothing is left to bring in.
		}
		match = current[0]
	}
	return "", false, fmt.Errorf("other workers kept changing it for %d attempts", clusterAttempts)
}

// listingCluster returns the Cluster that item names and is a Member of, or
// none when it is loose. The Cluster row decides: an Item can go on naming
// one that is gone, or that no longer lists it.
func (s *Store) listingCluster(ctx context.Context, userID string, item domain.Item) (domain.Cluster, error) {
	if item.StoryID == "" {
		return domain.Cluster{}, nil
	}
	cluster, err := s.Cluster(ctx, userID, item.StoryID)
	if errors.Is(err, ErrNotFound) || err == nil && !slices.Contains(cluster.MemberIDs, item.ItemID) {
		return domain.Cluster{}, nil
	}
	return cluster, err
}

// addClusterMembers adds itemIDs to cluster, as it was read. The Cluster
// lives as long as its longest-lived Member.
func (s *Store) addClusterMembers(cluster domain.Cluster, itemIDs []string, ttl int64) *types.Update {
	return &types.Update{
		TableName: aws.String(s.table), Key: key(cluster.PK, cluster.SK),
		UpdateExpression:         aws.String("ADD member_ids :members SET updated_at = :updated, #ttl = :ttl"),
		ConditionExpression:      aws.String("attribute_exists(PK) AND attribute_not_exists(merged_into) AND #ttl <= :ttl"),
		ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":members": &types.AttributeValueMemberSS{Value: itemIDs},
			":updated": &types.AttributeValueMemberS{Value: domain.Timestamp(s.now())},
			":ttl":     &types.AttributeValueMemberN{Value: strconv.FormatInt(max(cluster.TTL, ttl), 10)},
		},
	}
}

// pointCluster empties absorbed into a pointer to survivorID, if its Members
// are still the ones that were read.
func (s *Store) pointCluster(absorbed domain.Cluster, survivorID string) *types.Update {
	return &types.Update{
		TableName: aws.String(s.table), Key: key(absorbed.PK, absorbed.SK),
		UpdateExpression:    aws.String("SET merged_into = :survivor, updated_at = :updated REMOVE member_ids"),
		ConditionExpression: aws.String("attribute_not_exists(merged_into) AND member_ids = :members"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":survivor": &types.AttributeValueMemberS{Value: survivorID},
			":members":  &types.AttributeValueMemberSS{Value: absorbed.MemberIDs},
			":updated":  &types.AttributeValueMemberS{Value: domain.Timestamp(s.now())},
		},
	}
}

// nameClusterOnItems names clusterID, or the Cluster it has since merged
// into, on the live Items of itemIDs. The Cluster rows already hold the merge,
// so a failure is only logged: the pointer leads readers on, and the nightly
// rescore corrects the Item.
func (s *Store) nameClusterOnItems(ctx context.Context, userID string, itemIDs []string, clusterID string) {
	for attempt := range clusterAttempts {
		var changed []string
		err := s.clusterBackoff(ctx, attempt)
		if err == nil {
			changed, err = s.tryNameCluster(ctx, userID, itemIDs, clusterID)
		}
		if err != nil {
			slog.WarnContext(ctx, "name merged Cluster on its Members failed", "user", userID, "cluster_id", clusterID, "error", err)
			return
		}
		if len(changed) == 0 {
			return
		}
		itemIDs = changed
	}
	slog.WarnContext(ctx, "Members kept changing while their merged Cluster was named", "user", userID, "cluster_id", clusterID, "item_ids", itemIDs)
}

// tryNameCluster returns the Items another worker changed since they were read.
// It reads them before the Cluster: a merge after that names them again, and
// one before it shows in the Cluster, so an older name never lands last.
func (s *Store) tryNameCluster(ctx context.Context, userID string, itemIDs []string, clusterID string) ([]string, error) {
	items, err := s.ResolveItemIDsConsistent(ctx, userID, itemIDs, map[string]bool{})
	if err != nil {
		return nil, err
	}
	cluster, err := s.Cluster(ctx, userID, clusterID)
	if err != nil {
		return nil, err
	}
	changed := []string{}
	for _, item := range items {
		if item.StoryID == cluster.StoryID || !domain.Live(item, s.now().Unix()) {
			continue
		}
		written, err := s.SetItemCluster(ctx, item, cluster.StoryID)
		if err != nil {
			return nil, err
		}
		if !written {
			changed = append(changed, item.ItemID)
		}
	}
	return changed, nil
}

// nameCluster names clusterID on item, or no Cluster when it is empty, only
// if item still names the Cluster it did when it was read. Whoever changed it
// since has placed it, and naming another would make it a Member of two.
func (s *Store) nameCluster(item domain.Item, clusterID string) *types.Update {
	update := &types.Update{
		TableName: aws.String(s.table), Key: key(item.PK, item.SK),
		UpdateExpression:          aws.String("REMOVE story_id"),
		ConditionExpression:       aws.String("item_id = :item AND attribute_not_exists(story_id)"),
		ExpressionAttributeValues: map[string]types.AttributeValue{":item": &types.AttributeValueMemberS{Value: item.ItemID}},
	}
	if clusterID != "" {
		update.UpdateExpression = aws.String("SET story_id = :story")
		update.ExpressionAttributeValues[":story"] = &types.AttributeValueMemberS{Value: clusterID}
	}
	if item.StoryID != "" {
		update.ConditionExpression = aws.String("item_id = :item AND story_id = :read")
		update.ExpressionAttributeValues[":read"] = &types.AttributeValueMemberS{Value: item.StoryID}
	}
	return update
}

func (s *Store) clusterBackoff(ctx context.Context, attempt int) error {
	if attempt == 0 {
		return nil
	}
	return s.sleep(ctx, time.Duration(attempt)*20*time.Millisecond+rand.N(20*time.Millisecond))
}
