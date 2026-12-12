package main

import (
	"context"
	"net/http"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/store"
)

// measuredServer serves from a table on DynamoDB Local through a client that
// measures consumed capacity, as main's does.
func measuredServer(t *testing.T) (*server, *store.Store) {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	repository := store.New(dynamodb.New(db.Options(), measureConsumedCapacity), nil, table, "", "")
	putTaggedFeedItems(t, repository, time.Now().UTC(), "news", "news-1", "news-2")
	return &server{store: repository, snapshotStore: repository}, repository
}

func units(t *testing.T, event map[string]string, field string) float64 {
	t.Helper()
	value, ok := event[field]
	if !ok {
		t.Fatalf("event = %v, want a %s field", event, field)
	}
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		t.Fatalf("%s = %q: %v", field, value, err)
	}
	return parsed
}

// Every route is measured by the one middleware on the store's client, with
// no route-specific code.
func TestReadRoutesReportTheReadUnitsTheyUsed(t *testing.T) {
	for _, path := range []string{"/api/stories", "/api/feeds/counts", "/api/feeds", "/api/items"} {
		t.Run(path, func(t *testing.T) {
			s, _ := measuredServer(t)

			got, event := handleSignedIn(t, s, http.MethodGet, path, nil)

			if got.StatusCode != http.StatusOK {
				t.Fatalf("%s = %d: %s", path, got.StatusCode, got.Body)
			}
			if read, write := units(t, event, "ReadUnits"), units(t, event, "WriteUnits"); read <= 0 || write != 0 {
				t.Fatalf("ReadUnits = %v, WriteUnits = %v, want reads and no writes", read, write)
			}
		})
	}
}

func TestReadingItemsReportsTheWriteUnitsItUsed(t *testing.T) {
	s, _ := measuredServer(t)

	got, event := handleSignedInWithBody(t, s, http.MethodPost, "/api/items/read-batch", nil, `{"ids":["news-1","news-2"]}`)

	if got.StatusCode != http.StatusOK {
		t.Fatalf("read-batch = %d: %s", got.StatusCode, got.Body)
	}
	if write := units(t, event, "WriteUnits"); write <= 0 {
		t.Fatalf("WriteUnits = %v, want the Read's writes", write)
	}
}

// A request turned away before any DynamoDB call still carries both fields,
// as zero, so a query never has to tell a missing field from no units.
func TestARequestWithNoDynamoDBCallReportsZeroUnits(t *testing.T) {
	s, _ := measuredServer(t)
	var events []map[string]string
	s.emit = func(_ map[string]float64, d map[string]string) { events = append(events, d) }

	got, err := s.handle(context.Background(), apiRequest(http.MethodGet, "/api/items", ""))

	if err != nil || got.StatusCode != http.StatusUnauthorized || len(events) != 1 {
		t.Fatalf("handle = %d, %v, events = %v", got.StatusCode, err, events)
	}
	if events[0]["ReadUnits"] != "0" || events[0]["WriteUnits"] != "0" {
		t.Fatalf("event = %v, want ReadUnits=0 and WriteUnits=0", events[0])
	}
}

// measuredTable returns a measured client for a table on DynamoDB Local
// holding one small item, and that item's key.
func measuredTable(t *testing.T) (*dynamodb.Client, string, map[string]types.AttributeValue) {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	key := map[string]types.AttributeValue{"PK": &types.AttributeValueMemberS{Value: "U#user"}, "SK": &types.AttributeValueMemberS{Value: "probe"}}
	if _, err := db.PutItem(context.Background(), &dynamodb.PutItemInput{TableName: aws.String(table), Item: key}); err != nil {
		t.Fatal(err)
	}
	return dynamodb.New(db.Options(), measureConsumedCapacity), table, key
}

// A strongly consistent read of an item under 4 KB costs one read unit and an
// eventually consistent one half a unit.
func TestReadUnitsPriceStrongAndEventualReadsAsCharged(t *testing.T) {
	db, table, key := measuredTable(t)
	ctx, capacity := withConsumedCapacity(context.Background())

	for _, consistent := range []bool{true, false} {
		if _, err := db.GetItem(ctx, &dynamodb.GetItemInput{TableName: aws.String(table), Key: key, ConsistentRead: aws.Bool(consistent)}); err != nil {
			t.Fatal(err)
		}
	}

	if read, write := capacity.eventValues(); read != "1.5" || write != "0" {
		t.Fatalf("ReadUnits = %s, WriteUnits = %s, want 1.5 and 0", read, write)
	}
}

func TestConcurrentCallsInOneRequestAddUp(t *testing.T) {
	db, table, key := measuredTable(t)
	ctx, capacity := withConsumedCapacity(context.Background())

	var calls sync.WaitGroup
	errs := make(chan error, 20)
	for range 20 {
		calls.Go(func() {
			_, err := db.GetItem(ctx, &dynamodb.GetItemInput{TableName: aws.String(table), Key: key})
			errs <- err
		})
	}
	calls.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}

	if read, _ := capacity.eventValues(); read != "10" {
		t.Fatalf("ReadUnits = %s, want 20 eventually consistent reads at half a unit each", read)
	}
}
