package store

import (
	"context"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/nuntz/sema/internal/domain"
)

// JudgeMode returns userID's Judge mode, or "" when there is no row or its
// mode isn't text. Nothing in Sema writes the row; RUNBOOK.md does.
func (s *Store) JudgeMode(ctx context.Context, userID string) (string, error) {
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.JudgeModeSK), ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return "", err
	}
	if mode, ok := response.Item["mode"].(*types.AttributeValueMemberS); ok {
		return mode.Value, nil
	}
	return "", nil
}

// ItemCluster returns the Cluster that item is a Member of, or none when it is
// a Loose Item. Besides the Cluster item names, it checks the one item founded,
// which has its ID and lists it before the Item names it.
func (s *Store) ItemCluster(ctx context.Context, userID string, item domain.Item) (domain.Cluster, error) {
	cluster, err := s.listingCluster(ctx, userID, item)
	if err != nil || cluster.StoryID != "" {
		return cluster, err
	}
	item.StoryID = item.ItemID
	return s.listingCluster(ctx, userID, item)
}
