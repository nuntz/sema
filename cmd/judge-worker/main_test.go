package main

import (
	"context"
	"errors"
	"maps"
	"reflect"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/store"
)

// judgeWorld runs the judge step against DynamoDB Local.
type judgeWorld struct {
	t     *testing.T
	db    *dynamodb.Client
	table string
	store *store.Store
	now   time.Time
}

func newJudgeWorld(t *testing.T) *judgeWorld {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	return &judgeWorld{t: t, db: db, table: table, store: store.New(db, nil, table, "", ""), now: time.Now().UTC()}
}

// mode writes user's mode row the way RUNBOOK.md does.
func (w *judgeWorld) mode(user string, value types.AttributeValue) {
	w.t.Helper()
	if _, err := w.db.PutItem(context.Background(), &dynamodb.PutItemInput{TableName: aws.String(w.table), Item: map[string]types.AttributeValue{
		"PK": &types.AttributeValueMemberS{Value: "U#" + user}, "SK": &types.AttributeValueMemberS{Value: "JUDGE_MODE"}, "mode": value,
	}}); err != nil {
		w.t.Fatal(err)
	}
}

func (w *judgeWorld) on() { w.mode("user", &types.AttributeValueMemberS{Value: "log"}) }

// has stores an Item published age ago, naming clusterID unless it is empty.
func (w *judgeWorld) has(id string, age time.Duration, clusterID string) {
	w.t.Helper()
	published := w.now.Add(-age)
	if err := w.store.PutFeed(context.Background(), domain.Feed{
		PK: domain.UserPK("user"), SK: domain.FeedSK(id), FeedID: id, URL: "https://example.com/feeds/" + id, NextFetchAt: domain.Timestamp(w.now),
	}); err != nil {
		w.t.Fatal(err)
	}
	if ok, err := w.store.PutItem(context.Background(), domain.Item{
		PK: domain.UserPK("user"), SK: domain.ItemSK(published, id), FeedPK: domain.FeedSK(id), ItemID: id, FeedID: id, StoryID: clusterID,
		URL: "https://example.com/" + id, Title: id, PublishedTS: domain.Timestamp(published), FetchedTS: domain.Timestamp(w.now),
		TTL: domain.LiveWindowTTL(published),
	}); err != nil || !ok {
		w.t.Fatalf("put %s = %v, %v", id, ok, err)
	}
}

// cluster stores a Cluster row, which is a pointer when mergedInto is set.
func (w *judgeWorld) cluster(id, mergedInto string, members ...string) {
	w.t.Helper()
	at := &types.AttributeValueMemberS{Value: domain.Timestamp(w.now)}
	row := map[string]types.AttributeValue{
		"PK": &types.AttributeValueMemberS{Value: "U#user"}, "SK": &types.AttributeValueMemberS{Value: "T#" + id},
		"story_id": &types.AttributeValueMemberS{Value: id}, "created_at": at, "updated_at": at,
		"ttl": &types.AttributeValueMemberN{Value: "9999999999"},
	}
	if len(members) > 0 {
		row["member_ids"] = &types.AttributeValueMemberSS{Value: members}
	}
	if mergedInto != "" {
		row["merged_into"] = &types.AttributeValueMemberS{Value: mergedInto}
	}
	if _, err := w.db.PutItem(context.Background(), &dynamodb.PutItemInput{TableName: aws.String(w.table), Item: row}); err != nil {
		w.t.Fatal(err)
	}
}

// rows returns every row in the table, by key.
func (w *judgeWorld) rows() map[string]map[string]types.AttributeValue {
	w.t.Helper()
	output, err := w.db.Scan(context.Background(), &dynamodb.ScanInput{TableName: aws.String(w.table), ConsistentRead: aws.Bool(true)})
	if err != nil {
		w.t.Fatal(err)
	}
	rows := map[string]map[string]types.AttributeValue{}
	for _, row := range output.Items {
		rows[row["PK"].(*types.AttributeValueMemberS).Value+" "+row["SK"].(*types.AttributeValueMemberS).Value] = row
	}
	return rows
}

// judges handles a message for itemID over items and checks what it counted
// and whether the message goes back to the queue. Every row in the table must
// be the same afterwards.
func (w *judgeWorld) judges(items itemStore, user, itemID string, wantCounted map[string]float64, wantRetry bool) {
	w.t.Helper()
	before := w.rows()
	counted, retried := run(w.t, items, `{"user":"`+user+`","item_id":"`+itemID+`"}`)
	if !maps.Equal(counted, wantCounted) {
		w.t.Errorf("counted = %v, want %v", counted, wantCounted)
	}
	if retried != wantRetry {
		w.t.Errorf("message goes back to the queue = %v, want %v", retried, wantRetry)
	}
	if after := w.rows(); !reflect.DeepEqual(after, before) {
		w.t.Errorf("rows after the run = %v, want them unchanged from %v", after, before)
	}
}

func run(t *testing.T, items itemStore, body string) (map[string]float64, bool) {
	t.Helper()
	counted := map[string]float64{}
	h := &handler{store: items, emit: func(metrics map[string]float64, _ map[string]string) {
		for name, value := range metrics {
			counted[name] += value
		}
	}}
	response, err := h.handle(context.Background(), events.SQSEvent{Records: []events.SQSMessage{{MessageId: "m", Body: body}}})
	if err != nil {
		t.Fatal(err)
	}
	return counted, slices.Equal(response.BatchItemFailures, []events.SQSBatchItemFailure{{ItemIdentifier: "m"}})
}

func TestOnlyTheModeLogTurnsTheJudgeOn(t *testing.T) {
	off := map[string]float64{"JudgeModeOff": 1}
	for name, test := range map[string]struct {
		mode types.AttributeValue
		want map[string]float64
	}{
		"log":           {&types.AttributeValueMemberS{Value: "log"}, map[string]float64{}},
		"no row":        {nil, off},
		"off":           {&types.AttributeValueMemberS{Value: "off"}, off},
		"empty":         {&types.AttributeValueMemberS{Value: ""}, off},
		"another case":  {&types.AttributeValueMemberS{Value: "LOG"}, off},
		"with a space":  {&types.AttributeValueMemberS{Value: "log "}, off},
		"not text":      {&types.AttributeValueMemberBOOL{Value: true}, off},
		"unknown value": {&types.AttributeValueMemberS{Value: "join"}, off},
	} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.has("item", 0, "")
			if test.mode != nil {
				w.mode("user", test.mode)
			}
			w.judges(w.store, "user", "item", test.want, false)
		})
	}
	t.Run("for that user only", func(t *testing.T) {
		w := newJudgeWorld(t)
		w.on()
		w.judges(w.store, "other", "item", off, false)
	})
}

// failingStore fails, or never answers, one of the judge step's reads.
type failingStore struct {
	itemStore
	mode, item, cluster func(context.Context) error
}

func (s failingStore) JudgeMode(ctx context.Context, userID string) (string, error) {
	if s.mode != nil {
		return "", s.mode(ctx)
	}
	return s.itemStore.JudgeMode(ctx, userID)
}

func (s failingStore) Item(ctx context.Context, userID, itemID string) (domain.Item, error) {
	if s.item != nil {
		return domain.Item{}, s.item(ctx)
	}
	return s.itemStore.Item(ctx, userID, itemID)
}

func (s failingStore) ItemCluster(ctx context.Context, userID string, item domain.Item) (domain.Cluster, error) {
	if s.cluster != nil {
		return domain.Cluster{}, s.cluster(ctx)
	}
	return s.itemStore.ItemCluster(ctx, userID, item)
}

func throttled(context.Context) error { return errors.New("throttled") }

func TestAModeThatCannotBeReadCountsAsOffAndIsNotRetried(t *testing.T) {
	unreadable := map[string]float64{"JudgeModeUnreadable": 1}
	t.Run("when the read fails", func(t *testing.T) {
		w := newJudgeWorld(t)
		w.on()
		w.has("item", 0, "")
		w.judges(failingStore{itemStore: w.store, mode: throttled}, "user", "item", unreadable, false)
	})
	// A read that outlasted the function would send the message back.
	t.Run("when the read hangs", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			started := time.Now()
			hangs := func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() }
			counted, retried := run(t, failingStore{mode: hangs}, `{"user":"user","item_id":"item"}`)
			if !maps.Equal(counted, unreadable) || retried {
				t.Errorf("counted = %v, retried = %v, want %v and no retry", counted, retried, unreadable)
			}
			if took := time.Since(started); took > 10*time.Second {
				t.Errorf("gave up after %v, want at most 10s of the function's 30s", took)
			}
		})
	})
}

func TestAnItemThatIsGoneOrNoLongerLooseIsDropped(t *testing.T) {
	gone, notLoose, loose := map[string]float64{"JudgeItemGone": 1}, map[string]float64{"JudgeItemNotLoose": 1}, map[string]float64{}
	for name, test := range map[string]struct {
		given func(*judgeWorld)
		want  map[string]float64
	}{
		"deleted": {func(*judgeWorld) {}, gone},
		"expired": {func(w *judgeWorld) { w.has("item", domain.Retention+time.Hour, "") }, gone},
		"in the Cluster it names": {func(w *judgeWorld) {
			w.has("item", 0, "story")
			w.cluster("story", "", "a", "item")
		}, notLoose},
		"in the Cluster that absorbed the one it names": {func(w *judgeWorld) {
			w.has("item", 0, "newer")
			w.cluster("newer", "older")
			w.cluster("older", "", "a", "item")
		}, notLoose},
		"in the Cluster another worker is founding with it": {func(w *judgeWorld) {
			w.has("item", 0, "")
			w.cluster("item", "", "a", "item")
		}, notLoose},
		"naming a Cluster that no longer lists it": {func(w *judgeWorld) {
			w.has("item", 0, "story")
			w.cluster("story", "", "a", "b")
		}, loose},
		"naming a Cluster that is gone": {func(w *judgeWorld) { w.has("item", 0, "story") }, loose},
	} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.on()
			test.given(w)
			w.judges(w.store, "user", "item", test.want, false)
		})
	}
}

func TestAnyOtherFailedTableReadGoesBackToTheQueue(t *testing.T) {
	for name, fail := range map[string]func(*judgeWorld) itemStore{
		"the Item":    func(w *judgeWorld) itemStore { return failingStore{itemStore: w.store, item: throttled} },
		"its Cluster": func(w *judgeWorld) itemStore { return failingStore{itemStore: w.store, cluster: throttled} },
	} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.on()
			w.has("item", 0, "")
			w.judges(fail(w), "user", "item", map[string]float64{}, true)
		})
	}
}

func TestAMalformedMessageIsDropped(t *testing.T) {
	for _, body := range []string{`not json`, `{}`, `{"user":"user"}`, `{"item_id":"item"}`} {
		// A store without reads: a malformed message must not reach the table.
		if counted, retried := run(t, failingStore{}, body); len(counted) != 0 || retried {
			t.Errorf("%s: counted = %v, retried = %v, want neither", body, counted, retried)
		}
	}
}
