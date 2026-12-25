package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"maps"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3vectors"
	vectortypes "github.com/aws/aws-sdk-go-v2/service/s3vectors/types"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/judge"
	"github.com/nuntz/sema/internal/score"
	"github.com/nuntz/sema/internal/store"
	storycluster "github.com/nuntz/sema/internal/story"
	"github.com/nuntz/sema/internal/vectorstore"
)

// arrivedBefore is how long before the judge step runs every Item arrived.
const arrivedBefore = 90 * time.Second

// judgeWorld runs the judge step against DynamoDB Local, with the vector
// index, the model and the content bucket faked at their AWS clients.
type judgeWorld struct {
	t      *testing.T
	db     *dynamodb.Client
	table  string
	store  *store.Store
	index  *fakeIndex
	model  *fakeModel
	asks   *judge.Model
	bucket *fakeBucket
	now    time.Time
}

// fakeIndex answers a vector search with the distances the test sets.
type fakeIndex struct {
	*s3vectors.Client
	distances map[string]float32
	searched  []*s3vectors.QueryVectorsInput
	err       error
}

func (f *fakeIndex) QueryVectors(_ context.Context, input *s3vectors.QueryVectorsInput, _ ...func(*s3vectors.Options)) (*s3vectors.QueryVectorsOutput, error) {
	f.searched = append(f.searched, input)
	if f.err != nil {
		return nil, f.err
	}
	found := []vectortypes.QueryOutputVector{}
	for id, distance := range f.distances {
		found = append(found, vectortypes.QueryOutputVector{Key: aws.String(vectorstore.Key("user", id)), Distance: aws.Float32(distance)})
	}
	slices.SortFunc(found, func(a, b vectortypes.QueryOutputVector) int { return cmp.Compare(*a.Distance, *b.Distance) })
	return &s3vectors.QueryVectorsOutput{Vectors: found[:min(len(found), int(*input.TopK))]}, nil
}

// fakeBucket holds what the judge step writes, by key.
type fakeBucket struct {
	*s3.Client
	objects map[string][]byte
	err     error
}

func (f *fakeBucket) PutObject(_ context.Context, input *s3.PutObjectInput, _ ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	if f.err != nil {
		return nil, f.err
	}
	body, err := io.ReadAll(input.Body)
	f.objects[aws.ToString(input.Bucket)+"/"+aws.ToString(input.Key)] = body
	return &s3.PutObjectOutput{}, err
}

func newJudgeWorld(t *testing.T) *judgeWorld {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	return newJudgeWorldOn(t, db, table)
}

func newJudgeWorldOn(t *testing.T, db *dynamodb.Client, table string) *judgeWorld {
	bucket, model := &fakeBucket{objects: map[string][]byte{}}, &fakeModel{}
	return &judgeWorld{
		t: t, db: db, table: table, store: store.New(db, bucket, table, "content", ""), now: time.Now().UTC(),
		index: &fakeIndex{distances: map[string]float32{}}, model: model, asks: judge.NewModel(model.config()), bucket: bucket,
	}
}

// scores puts Items in the vector index at the given unrounded scores.
func (w *judgeWorld) scores(scores map[string]float64) {
	for id, score := range scores {
		w.index.distances[id] = float32(1 - score/100)
	}
}

// clustered stores Items published age ago, in a Cluster that lists them.
func (w *judgeWorld) clustered(clusterID string, age time.Duration, members ...string) {
	w.t.Helper()
	for _, id := range members {
		w.has(id, age, clusterID)
	}
	w.cluster(clusterID, "", members...)
}

// logged returns the one record in the bucket and its key.
func (w *judgeWorld) logged() (string, map[string]any) {
	w.t.Helper()
	if len(w.bucket.objects) != 1 {
		w.t.Fatalf("records = %v, want one", slices.Collect(maps.Keys(w.bucket.objects)))
	}
	for key, body := range w.bucket.objects {
		var record map[string]any
		if err := json.Unmarshal(body, &record); err != nil {
			w.t.Fatal(err)
		}
		return key, record
	}
	return "", nil
}

func (w *judgeWorld) wantNoRecord() {
	w.t.Helper()
	if len(w.bucket.objects) != 0 {
		w.t.Errorf("records = %v, want none", slices.Collect(maps.Keys(w.bucket.objects)))
	}
}

// nearby returns the IDs of the nearby Clusters in the one record, in order.
func (w *judgeWorld) nearby() []string {
	w.t.Helper()
	_, record := w.logged()
	ids := []string{}
	for _, cluster := range record["nearby_clusters"].([]any) {
		ids = append(ids, cluster.(map[string]any)["cluster_id"].(string))
	}
	return ids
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
	w.put(id, "", age, clusterID)
}

// links stores a Loose Item that links to externalURL.
func (w *judgeWorld) links(id, externalURL string) {
	w.t.Helper()
	w.put(id, externalURL, 0, "")
}

func (w *judgeWorld) put(id, externalURL string, age time.Duration, clusterID string) {
	w.t.Helper()
	published := w.now.Add(-age)
	w.stores(domain.Item{
		ItemID: id, FeedID: id, StoryID: clusterID, URL: "https://example.com/" + id, ExternalURL: externalURL, Title: id,
		PublishedTS: domain.Timestamp(published), FetchedTS: domain.Timestamp(w.now.Add(-arrivedBefore)), TTL: domain.LiveWindowTTL(published),
	})
}

// stores puts item in the table under its Feed, with its keys and a vector.
func (w *judgeWorld) stores(item domain.Item) {
	w.t.Helper()
	published, err := time.Parse(time.RFC3339Nano, item.PublishedTS)
	if err != nil {
		w.t.Fatal(err)
	}
	if err := w.store.PutFeed(context.Background(), domain.Feed{
		PK: domain.UserPK("user"), SK: domain.FeedSK(item.FeedID), FeedID: item.FeedID, URL: "https://example.com/feeds/" + item.FeedID, NextFetchAt: domain.Timestamp(w.now),
	}); err != nil {
		w.t.Fatal(err)
	}
	item.PK, item.SK, item.FeedPK = domain.UserPK("user"), domain.ItemSK(published, item.ItemID), domain.FeedSK(item.FeedID)
	item.Vector = score.EncodeVector([]float32{0.6, 0.8})
	if ok, err := w.store.PutItem(context.Background(), item); err != nil || !ok {
		w.t.Fatalf("put %s = %v, %v", item.ItemID, ok, err)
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
// and whether the message goes back to the queue.
func (w *judgeWorld) judges(items itemStore, user, itemID string, wantCounted map[string]float64, wantRetry bool) {
	w.t.Helper()
	counted, retried := w.runs(items, user, itemID)
	if !maps.Equal(counted, wantCounted) {
		w.t.Errorf("counted = %v, want %v", counted, wantCounted)
	}
	if retried != wantRetry {
		w.t.Errorf("message goes back to the queue = %v, want %v", retried, wantRetry)
	}
}

// logs handles a message for "item", which must be judged, and returns what it
// counted.
func (w *judgeWorld) logs() map[string]float64 {
	w.t.Helper()
	counted, retried := w.runs(w.store, "user", "item")
	if counted["JudgeItemsJudged"] != 1 || retried {
		w.t.Fatalf("counted = %v, retried = %v, want one Item judged and no retry", counted, retried)
	}
	return counted
}

// runs handles a message for itemID over items. Every row in the table must be
// the same afterwards.
func (w *judgeWorld) runs(items itemStore, user, itemID string) (map[string]float64, bool) {
	w.t.Helper()
	before := w.rows()
	counted, retried := w.handles(items, `{"user":"`+user+`","item_id":"`+itemID+`"}`)
	if after := w.rows(); !reflect.DeepEqual(after, before) {
		w.t.Errorf("rows after the run = %v, want them unchanged from %v", after, before)
	}
	return counted, retried
}

func (w *judgeWorld) handles(items itemStore, body string) (map[string]float64, bool) {
	w.t.Helper()
	return run(w.t, &handler{
		store: items, vectors: vectorstore.NewS3(w.index, "vectors", "items"), model: w.asks, log: w.store,
		stories: storycluster.Config{Threshold: 80, Window: 72 * time.Hour}, now: func() time.Time { return w.now },
	}, body)
}

func run(t *testing.T, h *handler, body string) (map[string]float64, bool) {
	t.Helper()
	counted := map[string]float64{}
	h.emit = func(metrics map[string]float64, _ map[string]string) {
		for name, value := range metrics {
			counted[name] += value
		}
	}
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
		"log":           {&types.AttributeValueMemberS{Value: "log"}, map[string]float64{"JudgeNoNearbyCluster": 1}},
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
	mode, item, cluster, neighbours func(context.Context) error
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

func (s failingStore) ResolveItemIDsConsistent(ctx context.Context, userID string, ids []string, read map[string]bool) ([]domain.Item, error) {
	if s.neighbours != nil {
		return nil, s.neighbours(ctx)
	}
	return s.itemStore.ResolveItemIDsConsistent(ctx, userID, ids, read)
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
			counted, retried := run(t, &handler{store: failingStore{mode: hangs}}, `{"user":"user","item_id":"item"}`)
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
	gone, notLoose, loose := map[string]float64{"JudgeItemGone": 1}, map[string]float64{"JudgeItemNotLoose": 1}, map[string]float64{"JudgeNoNearbyCluster": 1}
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

func TestAnyOtherFailureGoesBackToTheQueue(t *testing.T) {
	for name, fail := range map[string]func(*judgeWorld) itemStore{
		"reading the Item":       func(w *judgeWorld) itemStore { return failingStore{itemStore: w.store, item: throttled} },
		"reading its Cluster":    func(w *judgeWorld) itemStore { return failingStore{itemStore: w.store, cluster: throttled} },
		"reading its neighbours": func(w *judgeWorld) itemStore { return failingStore{itemStore: w.store, neighbours: throttled} },
		"the vector search": func(w *judgeWorld) itemStore {
			w.index.err = errors.New("throttled")
			return w.store
		},
		"the log write": func(w *judgeWorld) itemStore {
			w.bucket.err = errors.New("throttled")
			return w.store
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.on()
			w.has("item", 0, "")
			w.clustered("story", 0, "a", "b")
			w.scores(map[string]float64{"a": 70})
			w.judges(fail(w), "user", "item", map[string]float64{}, true)
			w.wantNoRecord()
		})
	}
}

func TestARepeatedMessageReplacesItsRecord(t *testing.T) {
	w := newJudgeWorld(t)
	w.on()
	w.has("item", 0, "")
	w.clustered("story", 0, "a", "b")
	w.scores(map[string]float64{"a": 70})
	w.logs()
	first, _ := w.logged()
	w.now = w.now.Add(24 * time.Hour)
	w.clustered("nearer", 0, "c", "d")
	w.scores(map[string]float64{"c": 75})
	w.logs()
	if key, _ := w.logged(); key != first {
		t.Errorf("key = %s, want the first record's %s", key, first)
	}
	if got := w.nearby(); !slices.Equal(got, []string{"nearer", "story"}) {
		t.Errorf("nearby Clusters = %v, want those of the second run", got)
	}
}

func TestAMalformedMessageIsDropped(t *testing.T) {
	for _, body := range []string{`not json`, `{}`, `{"user":"user"}`, `{"item_id":"item"}`} {
		// A store without reads: a malformed message must not reach the table.
		if counted, retried := run(t, &handler{store: failingStore{}}, body); len(counted) != 0 || retried {
			t.Errorf("%s: counted = %v, retried = %v, want neither", body, counted, retried)
		}
	}
}

func TestAnItemNearAClusterIsLogged(t *testing.T) {
	w := newJudgeWorld(t)
	w.now = time.Date(w.now.Year(), w.now.Month(), w.now.Day(), 0, 1, 0, 0, time.UTC) // so the Item arrived the day before
	w.on()
	w.has("item", 0, "")
	w.clustered("story", time.Hour, "b", "a")
	w.has("loose", time.Hour, "")
	w.scores(map[string]float64{"item": 100, "a": 71.26, "b": 64.5, "loose": 77.7, "gone": 62})
	w.logs()

	key, record := w.logged()
	arrived := w.now.Add(-arrivedBefore)
	if want := "content/verdicts/user/" + arrived.Format("2006-01-02") + "/item.json"; key != want {
		t.Errorf("key = %s, want %s", key, want)
	}
	for _, list := range []string{"neighbours", "nearby_clusters"} {
		for _, entry := range record[list].([]any) {
			entry := entry.(map[string]any)
			entry["score"] = math.Round(entry["score"].(float64)*1000) / 1000 // The index answers in float32.
		}
	}
	if questions := record["questions"].([]any); len(questions) != 5 {
		t.Errorf("questions = %v, want 5", questions)
	}
	delete(record, "questions") // TestTheModelIsAskedExactlyWhatTheReplayAsked checks what they hold,
	delete(record, "answer_ms") // and TestAnItemsQuestionsAreAllInFlightAtOnce how long they took.
	at := domain.Timestamp(arrived)
	want := map[string]any{
		"judge_version": "3", "item_id": "item", "arrived_ts": at, "arrival_to_judging_ms": 90000.0,
		"neighbours": []any{
			map[string]any{"item_id": "loose", "score": 77.7, "arrived_ts": at},
			map[string]any{"item_id": "a", "score": 71.26, "arrived_ts": at},
			map[string]any{"item_id": "b", "score": 64.5, "arrived_ts": at},
			map[string]any{"item_id": "gone", "score": 62.0},
		},
		"nearby_clusters": []any{map[string]any{
			"cluster_id": "story", "member_ids": []any{"a", "b"}, "shown_ids": []any{"a", "b"}, "score": 71.26,
			"gap_hours": 1.0, "news_ok": true, "one_event_ok": true, "grade": "SAME_REPORT",
		}},
		"decisions": map[string]any{
			"A": map[string]any{"chosen": "story", "also_accepted": []any{}},
			"B": map[string]any{"chosen": "story", "also_accepted": []any{}},
			"C": map[string]any{"chosen": "story", "also_accepted": []any{}},
		},
		"skipped_clusters": []any{}, "incomplete": false, "new_connection": false,
		// The frozen prompts' hashes, from #232. If one differs, the prompt was changed: restore it.
		"model": "amazon.nova-lite-v1:0", "prompt_hashes": map[string]any{"grade": "9751de6a625b", "news": "4e34b55a9cc6", "one_event": "d8a05fb65cc8"},
	}
	if !reflect.DeepEqual(record, want) {
		t.Errorf("record = %v, want %v", record, want)
	}
}

func TestWhichClustersAreNearby(t *testing.T) {
	const window = 72 * time.Hour
	for name, test := range map[string]struct {
		given func(*judgeWorld)
		want  []string
	}{
		"from 60 to 79 as rounded": {func(w *judgeWorld) {
			w.clustered("low", 0, "a", "b")
			w.clustered("high", 0, "c", "d")
			w.clustered("too-low", 0, "e", "f")
			w.scores(map[string]float64{"a": 59.6, "c": 79.4, "e": 59.4})
		}, []string{"high", "low"}},
		"in order of the unrounded score of the nearest Member": {func(w *judgeWorld) {
			w.clustered("second", 0, "a", "b")
			w.clustered("first", 0, "c", "d")
			w.clustered("third", 0, "e", "f")
			w.scores(map[string]float64{"a": 70.1, "b": 70.2, "c": 61, "d": 70.4, "e": 69.9, "f": 69.8})
		}, []string{"first", "second", "third"}},
		"in order of Cluster ID when their scores tie": {func(w *judgeWorld) {
			w.clustered("second", 0, "a", "b")
			w.clustered("first", 0, "c", "d")
			w.scores(map[string]float64{"a": 70, "c": 70})
		}, []string{"first", "second"}},
		"within the Story window": {func(w *judgeWorld) {
			w.clustered("inside", window-time.Minute, "a", "b")
			w.clustered("outside", window+time.Minute, "c", "d")
			w.scores(map[string]float64{"a": 65, "c": 75})
		}, []string{"inside"}},
		"scored by a Member within the Story window": {func(w *judgeWorld) {
			w.has("old", window+time.Minute, "mixed")
			w.has("new", 0, "mixed")
			w.cluster("mixed", "", "old", "new")
			w.clustered("other", 0, "a", "b")
			w.scores(map[string]float64{"old": 90, "new": 65, "a": 70})
		}, []string{"other", "mixed"}},
		"with 2 live Members": {func(w *judgeWorld) {
			w.clustered("story", 0, "a", "b")
			w.has("live", 0, "expired")
			w.has("dead", domain.Retention+time.Hour, "expired")
			w.cluster("expired", "", "live", "dead", "deleted")
			w.scores(map[string]float64{"a": 65, "live": 75})
		}, []string{"story"}},
		"through the pointer of an absorbed one": {func(w *judgeWorld) {
			w.has("a", 0, "absorbed")
			w.has("b", 0, "survivor")
			w.cluster("absorbed", "survivor")
			w.cluster("survivor", "", "a", "b")
			w.scores(map[string]float64{"a": 65})
		}, []string{"survivor"}},
		"but not one that no longer lists the neighbour": {func(w *judgeWorld) {
			w.clustered("story", 0, "a", "b")
			w.has("left", 0, "story")
			w.scores(map[string]float64{"a": 65, "left": 75})
		}, []string{"story"}},
	} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.on()
			w.has("item", 0, "")
			test.given(w)
			w.logs()
			if got := w.nearby(); !slices.Equal(got, test.want) {
				t.Errorf("nearby Clusters = %v, want %v", got, test.want)
			}
		})
	}
}

func TestOnlyTheTwentyNearestItemsAreLookedAt(t *testing.T) {
	for name, indexed := range map[string]bool{"with the Item in the index": true, "before the Item is in the index": false} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.on()
			w.has("item", 0, "")
			w.clustered("20th", 0, "a", "b")
			w.clustered("21st", 0, "c", "d")
			w.scores(map[string]float64{"a": 65, "c": 64})
			for index := range 19 {
				w.scores(map[string]float64{"gone-" + strconv.Itoa(index): 78})
			}
			if indexed {
				w.scores(map[string]float64{"item": 100})
			}
			w.logs()
			if got := w.nearby(); !slices.Equal(got, []string{"20th"}) {
				t.Errorf("nearby Clusters = %v, want only the one with the 20th nearest Item", got)
			}
			if _, record := w.logged(); len(record["neighbours"].([]any)) != 20 {
				t.Errorf("neighbours = %d, want 20", len(record["neighbours"].([]any)))
			}
			search := w.index.searched[0]
			if vector := search.QueryVector.(*vectortypes.VectorDataMemberFloat32).Value; *search.TopK != 21 || !slices.Equal(vector, []float32{0.6, 0.8}) {
				t.Errorf("searched for %d with %v, want 21 with the Item's stored vector", *search.TopK, vector)
			}
		})
	}
}

func TestAnItemWithNoNearbyClusterIsCountedAndNotLogged(t *testing.T) {
	w := newJudgeWorld(t)
	w.on()
	w.has("item", 0, "")
	w.has("loose", 0, "")
	w.clustered("story", 0, "a", "b")
	w.scores(map[string]float64{"loose": 75, "a": 50})
	w.judges(w.store, "user", "item", map[string]float64{"JudgeNoNearbyCluster": 1}, false)
	w.wantNoRecord()
}

func TestAnItemCloseEnoughToJoinIsCountedAndNotLogged(t *testing.T) {
	for name, given := range map[string]func(*judgeWorld){
		"a loose Item by score": func(w *judgeWorld) {
			w.has("near", 0, "")
			w.scores(map[string]float64{"near": 79.6})
		},
		"a Member by score": func(w *judgeWorld) {
			w.clustered("other", 0, "near", "c")
			w.scores(map[string]float64{"near": 85})
		},
		"an Item by a shared URL": func(w *judgeWorld) {
			w.links("near", "https://example.com/item")
			w.scores(map[string]float64{"near": 40})
		},
	} {
		t.Run(name, func(t *testing.T) {
			var logs bytes.Buffer
			previous := slog.Default()
			slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
			defer slog.SetDefault(previous)
			w := newJudgeWorld(t)
			w.on()
			w.has("item", 0, "")
			w.clustered("story", 0, "a", "b")
			w.scores(map[string]float64{"a": 70})
			given(w)
			w.judges(w.store, "user", "item", map[string]float64{"JudgeCloseEnoughToJoin": 1}, false)
			w.wantNoRecord()
			if got := logs.String(); !strings.Contains(got, `"item_id":"item"`) || !strings.Contains(got, `"neighbour_id":"near"`) {
				t.Errorf("logs = %s, want both Item IDs", got)
			}
		})
	}
}

// Arrival can fail after adding an Item to a Cluster, which leaves the Item
// naming none.
func TestAnItemThatANeighboursClusterListsIsNotLoose(t *testing.T) {
	for name, given := range map[string]func(*judgeWorld){
		"the Cluster the neighbour names": func(w *judgeWorld) {
			w.has("a", 0, "story")
			w.has("b", 0, "story")
			w.cluster("story", "", "a", "b", "item")
		},
		"the Cluster the neighbour founded": func(w *judgeWorld) {
			w.has("a", 0, "")
			w.cluster("a", "", "a", "item")
		},
	} {
		for _, score := range []float64{90, 70, 40} {
			t.Run(name+" at "+strconv.Itoa(int(score)), func(t *testing.T) {
				w := newJudgeWorld(t)
				w.on()
				w.has("item", 0, "")
				w.has("nearest", 0, "")
				w.clustered("other", 0, "c", "d")
				given(w)
				w.scores(map[string]float64{"nearest": 95, "c": 75, "a": score})
				w.judges(w.store, "user", "item", map[string]float64{"JudgeItemNotLoose": 1}, false)
				w.wantNoRecord()
			})
		}
	}
}

// archived stores an Item published age ago that only the Archive still holds.
func (w *judgeWorld) archived(id string, age time.Duration) {
	w.t.Helper()
	published := w.now.Add(-age)
	archiveSK := domain.ArchiveSK(published, id)
	for _, row := range []any{
		domain.ItemIdentity{PK: domain.UserPK("user"), SK: domain.ItemIdentitySK(id), ItemSK: archiveSK},
		domain.Item{
			PK: domain.UserPK("user"), SK: archiveSK, ItemID: id, FeedID: id, URL: "https://example.com/" + id, Title: id,
			PublishedTS: domain.Timestamp(published), FetchedTS: domain.Timestamp(published), HeartedTS: domain.Timestamp(published),
		},
	} {
		encoded, err := attributevalue.MarshalMap(row)
		if err != nil {
			w.t.Fatal(err)
		}
		if _, err := w.db.PutItem(context.Background(), &dynamodb.PutItemInput{TableName: aws.String(w.table), Item: encoded}); err != nil {
			w.t.Fatal(err)
		}
	}
}

func TestANeighbourOnlyTheArchiveHoldsCannotBeJoined(t *testing.T) {
	w := newJudgeWorld(t)
	w.on()
	w.has("item", domain.Retention-48*time.Hour, "")
	w.clustered("story", domain.Retention-48*time.Hour, "a", "b")
	w.archived("kept", domain.Retention+12*time.Hour)
	w.scores(map[string]float64{"kept": 90, "a": 70})
	w.logs()
	if got := w.nearby(); !slices.Equal(got, []string{"story"}) {
		t.Errorf("nearby Clusters = %v, want story", got)
	}
	_, record := w.logged()
	if first := record["neighbours"].([]any)[0].(map[string]any); first["item_id"] != "kept" || first["arrived_ts"] == nil {
		t.Errorf("nearest neighbour = %v, want kept with its arrival time", first)
	}
}

// mergingStore merges two Clusters just after the Cluster of an Item is read.
type mergingStore struct {
	itemStore
	after string
	merge func()
}

func (s *mergingStore) ItemCluster(ctx context.Context, userID string, item domain.Item) (domain.Cluster, error) {
	cluster, err := s.itemStore.ItemCluster(ctx, userID, item)
	if item.ItemID == s.after {
		s.merge()
	}
	return cluster, err
}

func TestClustersThatMergeDuringTheRunAreLoggedOnce(t *testing.T) {
	w := newJudgeWorld(t)
	w.on()
	w.has("item", 0, "")
	w.clustered("absorbed", 0, "a", "b")
	w.clustered("survivor", 0, "c", "d")
	w.scores(map[string]float64{"a": 75, "c": 70})
	counted, retried := w.handles(&mergingStore{itemStore: w.store, after: "a", merge: func() {
		w.cluster("absorbed", "survivor")
		w.cluster("survivor", "", "a", "b", "c", "d")
	}}, `{"user":"user","item_id":"item"}`)
	if counted["JudgeItemsJudged"] != 1 || retried {
		t.Fatalf("counted = %v, retried = %v, want one Item judged and no retry", counted, retried)
	}
	_, record := w.logged()
	clusters := record["nearby_clusters"].([]any)
	if len(clusters) != 1 {
		t.Fatalf("nearby Clusters = %v, want only the survivor", clusters)
	}
	cluster := clusters[0].(map[string]any)
	if members := []any{"a", "b", "c", "d"}; cluster["cluster_id"] != "survivor" || !reflect.DeepEqual(cluster["member_ids"], members) || math.Round(cluster["score"].(float64)) != 75 {
		t.Errorf("nearby Cluster = %v, want survivor with %v at 75", cluster, members)
	}
}
