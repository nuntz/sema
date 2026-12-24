package store

import (
	"bytes"
	"context"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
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

// PutVerdictRecord writes an Item's JSON record to the Verdict log, replacing
// the one an earlier delivery of its message wrote.
func (s *Store) PutVerdictRecord(ctx context.Context, userID, itemID string, arrived time.Time, record []byte) error {
	_, err := s.s3.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(VerdictKey(userID, itemID, arrived)),
		Body: bytes.NewReader(record), ContentType: aws.String("application/json"),
	})
	return err
}
