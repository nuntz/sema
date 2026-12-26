package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
)

func TestCreateClusterDoesNotReplaceExistingMembers(t *testing.T) {
	var stored map[string]types.AttributeValue
	db := &fakeDynamoDB{putItem: func(input *dynamodb.PutItemInput) (*dynamodb.PutItemOutput, error) {
		if aws.ToString(input.ConditionExpression) != "attribute_not_exists(PK)" {
			t.Fatal("story creation must be conditional")
		}
		if stored != nil {
			return nil, &types.ConditionalCheckFailedException{}
		}
		stored = input.Item
		return &dynamodb.PutItemOutput{}, nil
	}}
	repository := New(db, nil, "table", "", "")
	row := domain.Cluster{PK: "U#user", SK: "T#founder", StoryID: "founder", MemberIDs: []string{"founder", "first"}, TTL: 100}
	if created, err := repository.CreateCluster(context.Background(), row); err != nil || !created {
		t.Fatalf("first creation = %v, %v", created, err)
	}
	row.MemberIDs, row.TTL = []string{"founder", "second"}, 50
	if created, err := repository.CreateCluster(context.Background(), row); err != nil || created {
		t.Fatalf("second creation = %v, %v", created, err)
	}
	var got domain.Cluster
	if err := attributevalue.UnmarshalMap(stored, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.MemberIDs) != 2 || got.MemberIDs[1] != "first" || got.TTL != 100 {
		t.Fatalf("original story changed: %#v", got)
	}
}

func TestCreateClusterPropagatesStorageFailure(t *testing.T) {
	want := errors.New("unavailable")
	db := &fakeDynamoDB{putItem: func(*dynamodb.PutItemInput) (*dynamodb.PutItemOutput, error) { return nil, want }}
	created, err := New(db, nil, "table", "", "").CreateCluster(context.Background(), domain.Cluster{
		PK: "U#user", SK: "T#story", StoryID: "story", MemberIDs: []string{"a", "b"},
	})
	if created || !errors.Is(err, want) {
		t.Fatalf("creation = %v, %v", created, err)
	}
}

func TestStoryLifecycle(t *testing.T) {
	now := time.Now().UTC()
	want := domain.Cluster{
		PK: domain.UserPK("user"), SK: domain.ClusterSK("founder"), StoryID: "founder",
		MemberIDs: []string{"founder", "second"}, CreatedAt: domain.Timestamp(now), UpdatedAt: domain.Timestamp(now), TTL: now.Add(time.Hour).Unix(),
	}
	var stored map[string]types.AttributeValue
	var deleted map[string]types.AttributeValue
	db := &fakeDynamoDB{
		putItem: func(input *dynamodb.PutItemInput) (*dynamodb.PutItemOutput, error) {
			stored = input.Item
			return &dynamodb.PutItemOutput{}, nil
		},
		getItem: func(input *dynamodb.GetItemInput) (*dynamodb.GetItemOutput, error) {
			if !aws.ToBool(input.ConsistentRead) {
				t.Fatal("Story lookup must be consistent")
			}
			return &dynamodb.GetItemOutput{Item: stored}, nil
		},
		deleteItem: func(input *dynamodb.DeleteItemInput) (*dynamodb.DeleteItemOutput, error) {
			deleted = input.Key
			return &dynamodb.DeleteItemOutput{}, nil
		},
	}
	repository := New(db, nil, "table", "", "")
	if _, err := repository.CreateCluster(context.Background(), want); err != nil {
		t.Fatal(err)
	}
	got, err := repository.Cluster(context.Background(), "user", "founder")
	if err != nil || got.StoryID != want.StoryID || len(got.MemberIDs) != 2 || got.TTL != want.TTL {
		t.Fatalf("Story = %#v, %v", got, err)
	}
	if ok, err := repository.DeleteCluster(context.Background(), want); err != nil || !ok {
		t.Fatal(err)
	}
	if deleted["SK"].(*types.AttributeValueMemberS).Value != domain.ClusterSK("founder") {
		t.Fatalf("deleted key = %#v", deleted)
	}
}

func TestStoriesQueriesLivePrefix(t *testing.T) {
	now := time.Now().UTC()
	encoded, err := attributevalue.MarshalMap(domain.Cluster{
		PK: domain.UserPK("user"), SK: domain.ClusterSK("story"), StoryID: "story", MemberIDs: []string{"a", "b"}, TTL: now.Add(time.Hour).Unix(),
	})
	if err != nil {
		t.Fatal(err)
	}
	db := &fakeDynamoDB{query: func(input *dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		if aws.ToString(input.KeyConditionExpression) != "PK = :pk AND begins_with(SK, :prefix)" || input.ExpressionAttributeValues[":prefix"].(*types.AttributeValueMemberS).Value != "T#" {
			t.Fatalf("query = %#v", input)
		}
		if aws.ToBool(input.ConsistentRead) {
			t.Fatal("Stories must use eventual consistency")
		}
		if aws.ToString(input.FilterExpression) != "#ttl > :now" {
			t.Fatalf("filter = %q", aws.ToString(input.FilterExpression))
		}
		return &dynamodb.QueryOutput{Items: []map[string]types.AttributeValue{encoded}}, nil
	}}
	stories, err := New(db, nil, "table", "", "").Clusters(context.Background(), "user")
	if err != nil || len(stories) != 1 || stories[0].StoryID != "story" {
		t.Fatalf("Stories = %#v, %v", stories, err)
	}
}

func TestAddClusterMemberKeepsLargestTTL(t *testing.T) {
	db, table := dynamotest.NewTable(t)
	repository, ctx := New(db, nil, table, "", ""), context.Background()
	if _, err := repository.CreateCluster(ctx, domain.Cluster{PK: "U#user", SK: "T#story", StoryID: "story", MemberIDs: []string{"founder"}, TTL: 50}); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct{ ttl, want int64 }{{42, 50}, {60, 60}} {
		id, err := repository.AddClusterMember(ctx, "user", "story", "item", step.ttl)
		if err != nil || id != "story" {
			t.Fatalf("AddClusterMember = %q, %v", id, err)
		}
		if got, err := repository.Cluster(ctx, "user", "story"); err != nil || got.TTL != step.want || len(got.MemberIDs) != 2 {
			t.Fatalf("Cluster after a Member with ttl %d = %+v, %v, want ttl %d", step.ttl, got, err, step.want)
		}
	}
}

func TestSetItemClusterSetsAndClearsAttribute(t *testing.T) {
	var updates []*dynamodb.UpdateItemInput
	db := &fakeDynamoDB{updateItem: func(input *dynamodb.UpdateItemInput) (*dynamodb.UpdateItemOutput, error) {
		updates = append(updates, input)
		return &dynamodb.UpdateItemOutput{}, nil
	}}
	repository := New(db, nil, "table", "", "")
	item := domain.Item{PK: domain.UserPK("user"), SK: "I#row", ItemID: "item"}
	if _, err := repository.SetItemCluster(context.Background(), item, "story"); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.SetItemCluster(context.Background(), item, ""); err != nil {
		t.Fatal(err)
	}
	if aws.ToString(updates[0].UpdateExpression) != "SET story_id = :story" || aws.ToString(updates[1].UpdateExpression) != "REMOVE story_id" {
		t.Fatalf("updates = %#v", updates)
	}
}

func TestItemsForFeedsExcludesStoryMembers(t *testing.T) {
	now := time.Now().UTC()
	rows := make([]map[string]types.AttributeValue, 0, 2)
	for _, id := range []string{"hidden", "visible"} {
		row, err := attributevalue.MarshalMap(domain.Item{PK: domain.UserPK("user"), SK: domain.ItemSK(now, id), ItemID: id, FeedID: "feed", TTL: now.Add(time.Hour).Unix()})
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, row)
	}
	db := &fakeDynamoDB{query: func(*dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		return &dynamodb.QueryOutput{Items: rows}, nil
	}}
	items, _, _, err := New(db, nil, "table", "", "").ItemsForFeeds(context.Background(), "user", domain.OrderChrono, "", 100, true, false, nil, map[string]bool{"hidden": true}, domain.FetchWindow{}, nil)
	if err != nil || len(items) != 1 || items[0].ItemID != "visible" {
		t.Fatalf("items = %#v, err = %v", items, err)
	}
}

func TestStoryNotFound(t *testing.T) {
	db := &fakeDynamoDB{getItem: func(*dynamodb.GetItemInput) (*dynamodb.GetItemOutput, error) { return &dynamodb.GetItemOutput{}, nil }}
	_, err := New(db, nil, "table", "", "").Cluster(context.Background(), "user", "missing")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("Story error = %v", err)
	}
}

func TestMaintenanceListsUseEventualReads(t *testing.T) {
	db := &fakeDynamoDB{query: func(input *dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		if aws.ToBool(input.ConsistentRead) {
			t.Fatal("list query must use eventual consistency")
		}
		return &dynamodb.QueryOutput{}, nil
	}}
	repository := New(db, nil, "table", "", "")
	if _, err := repository.LiveItems(context.Background(), "user"); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.ArchiveItems(context.Background(), "user"); err != nil {
		t.Fatal(err)
	}
}

func TestIngestResolutionKeepsStrongReads(t *testing.T) {
	calls := 0
	db := &fakeDynamoDB{batchGet: func(input *dynamodb.BatchGetItemInput) (*dynamodb.BatchGetItemOutput, error) {
		calls++
		if !aws.ToBool(input.RequestItems["table"].ConsistentRead) {
			t.Fatal("ingest resolution must stay consistent")
		}
		return &dynamodb.BatchGetItemOutput{}, nil
	}}
	if _, err := New(db, nil, "table", "", "").ResolveItemIDsConsistent(context.Background(), "user", []string{"missing"}, nil); err != nil || calls != 1 {
		t.Fatalf("calls = %d, error = %v", calls, err)
	}
}

// A Story is cached under the FEEDBACK_VERSION read before it renders, so the
// Keep state its Members show, on their identity and live rows, must be at
// least that new. Read state still comes from the Request snapshot (#38).
func TestStoryResolutionReadsKeepStrongly(t *testing.T) {
	expires := time.Now().Add(time.Hour).Unix()
	db := &fakeDynamoDB{batchGet: func(input *dynamodb.BatchGetItemInput) (*dynamodb.BatchGetItemOutput, error) {
		request := input.RequestItems["table"]
		if !aws.ToBool(request.ConsistentRead) {
			t.Fatal("Story Members were resolved eventually consistent")
		}
		rows := []map[string]types.AttributeValue{}
		for _, requested := range request.Keys {
			var value any
			switch sk := requested["SK"].(*types.AttributeValueMemberS).Value; sk {
			case "D#kept":
				value = domain.ItemIdentity{SK: sk, ItemSK: "I#kept", TTL: expires}
			case "I#kept":
				value = domain.Item{SK: sk, ItemID: "kept", TTL: expires, ArchiveSK: "A#kept"}
			default:
				t.Fatalf("unexpected lookup of %s: Read state comes from the snapshot", sk)
			}
			row, err := attributevalue.MarshalMap(value)
			if err != nil {
				t.Fatal(err)
			}
			rows = append(rows, row)
		}
		return &dynamodb.BatchGetItemOutput{Responses: map[string][]map[string]types.AttributeValue{"table": rows}}, nil
	}}
	items, err := New(db, nil, "table", "", "").ResolveItemIDsConsistent(context.Background(), "user", []string{"kept"}, map[string]bool{"kept": true})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].ArchiveSK != "A#kept" || !items[0].Read {
		t.Fatalf("items = %+v, want the Kept Item, Read per the snapshot", items)
	}
}

func TestClusterPreservesStoredSchema(t *testing.T) {
	row := domain.Cluster{
		PK: "U#user", SK: domain.ClusterSK("one"), StoryID: "one",
		MemberIDs: []string{"member"}, CreatedAt: "created", UpdatedAt: "updated", TTL: 42,
	}
	var encoded map[string]types.AttributeValue
	db := &fakeDynamoDB{putItem: func(input *dynamodb.PutItemInput) (*dynamodb.PutItemOutput, error) {
		encoded = input.Item
		return &dynamodb.PutItemOutput{}, nil
	}}
	if _, err := New(db, nil, "table", "", "").CreateCluster(context.Background(), row); err != nil {
		t.Fatal(err)
	}
	if len(encoded) != 7 || encoded["SK"].(*types.AttributeValueMemberS).Value != "T#one" ||
		encoded["story_id"].(*types.AttributeValueMemberS).Value != "one" ||
		encoded["member_ids"].(*types.AttributeValueMemberSS).Value[0] != "member" {
		t.Fatalf("cluster changed stored schema: %#v", encoded)
	}
}
