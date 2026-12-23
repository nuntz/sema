package ingest

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/retry"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/judge"
	"github.com/nuntz/sema/internal/media"
	"github.com/nuntz/sema/internal/store"
	"github.com/nuntz/sema/internal/vectorstore"
)

// stubSQS records the body of every SendMessage request it receives, retries
// included, and answers each with answer, or accepts it when answer is nil.
type stubSQS struct {
	mu     sync.Mutex
	bodies []string
	answer http.HandlerFunc
}

func (s *stubSQS) ServeHTTP(response http.ResponseWriter, request *http.Request) {
	var input struct{ MessageBody string }
	// Reading to the end lets the server notice a caller that gives up.
	body, _ := io.ReadAll(request.Body)
	_ = json.Unmarshal(body, &input)
	s.mu.Lock()
	s.bodies = append(s.bodies, input.MessageBody)
	s.mu.Unlock()
	if s.answer != nil {
		s.answer(response, request)
		return
	}
	sum := md5.Sum([]byte(input.MessageBody))
	response.Header().Set("Content-Type", "application/x-amz-json-1.0")
	_ = json.NewEncoder(response).Encode(map[string]string{"MessageId": "m", "MD5OfMessageBody": hex.EncodeToString(sum[:])})
}

func (s *stubSQS) received() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Sorted(slices.Values(s.bodies))
}

// queuesTo makes arrival queue Loose Items to sqs, through the client it uses
// in production.
func (w *clusterWorld) queuesTo(sqs *stubSQS) {
	server := httptest.NewServer(sqs)
	w.t.Cleanup(server.Close)
	w.judge = judge.NewQueue(aws.Config{
		Region: "us-east-1", BaseEndpoint: aws.String(server.URL),
		Credentials: credentials.NewStaticCredentialsProvider("test", "test", ""),
		// With the default backoff, a retry would rarely land before the timeout
		// and go unnoticed.
		Retryer: func() aws.Retryer {
			return retry.NewStandard(func(options *retry.StandardOptions) {
				options.Backoff = retry.BackoffDelayerFunc(func(int, error) (time.Duration, error) { return 0, nil })
			})
		},
	}, server.URL+"/judge")
}

func TestArrivingLooseItemIsQueuedForTheJudgeStep(t *testing.T) {
	const wantNew = `{"user":"user","item_id":"new"}`
	for name, test := range map[string]struct {
		arrive func(*clusterWorld)
		want   []string
	}{
		"a loose Item": {func(w *clusterWorld) { w.arrives("new", nil) }, []string{wantNew}},
		"a loose Item near a match too far to join": {func(w *clusterWorld) {
			w.has("far")
			w.arrives("new", map[string]int{"far": 79})
		}, []string{wantNew}},
		"an Item that joins a Cluster": {func(w *clusterWorld) {
			w.clustered("story", time.Hour, "a", "b")
			w.arrives("new", map[string]int{"a": 90})
		}, nil},
		"an Item that founds a Cluster with a match": {func(w *clusterWorld) {
			w.has("a")
			w.arrives("new", map[string]int{"a": 90})
		}, nil},
		"a reprocessed Item": {func(w *clusterWorld) {
			w.has("new")
			w.process(w.store, "new", `"reprocess":true`, nil)
		}, nil},
		"an Item an earlier delivery saved": {func(w *clusterWorld) {
			w.has("new")
			w.arrives("new", nil)
		}, nil},
		"an Item another delivery saves first": {func(w *clusterWorld) {
			w.arrivesWith(&savedFirstStore{Store: w.store, race: func() { w.has("new") }}, "new", "", nil)
		}, nil},
	} {
		t.Run(name, func(t *testing.T) {
			w, sqs := newClusterWorld(t), &stubSQS{}
			w.queuesTo(sqs)
			test.arrive(w)
			if got := sqs.received(); !slices.Equal(got, test.want) {
				t.Fatalf("queued = %v, want %v", got, test.want)
			}
			if got := w.emitted["JudgeItemsEnqueued"]; got != float64(len(test.want)) {
				t.Fatalf("JudgeItemsEnqueued = %v, want %d", got, len(test.want))
			}
		})
	}
}

// savedFirstStore lets another delivery save the Item just before this one does.
type savedFirstStore struct {
	*store.Store
	race func()
}

func (s *savedFirstStore) PutItem(ctx context.Context, item domain.Item) (bool, error) {
	s.race()
	return s.Store.PutItem(ctx, item)
}

func TestLooseItemsAreQueuedOnceTheWholeBatchIsSaved(t *testing.T) {
	w, sqs := newClusterWorld(t), &stubSQS{}
	saved := make(chan int, 2)
	sqs.answer = func(response http.ResponseWriter, _ *http.Request) {
		items, _ := w.store.ResolveItemIDsConsistent(context.Background(), "user", []string{"one", "two"}, nil)
		saved <- len(items)
		http.Error(response, "", http.StatusBadRequest)
	}
	w.queuesTo(sqs)
	w.feed("one")
	w.feed("two")
	w.run(w.store, nil, w.message("one", `"url":""`), w.message("two", `"url":""`))
	for range 2 {
		if got := <-saved; got != 2 {
			t.Fatalf("Items saved when one was queued = %d, want 2", got)
		}
	}
}

func TestArrivalSucceedsWhenTheJudgeQueueDoesNot(t *testing.T) {
	for name, answer := range map[string]http.HandlerFunc{
		"fails": func(response http.ResponseWriter, _ *http.Request) {
			http.Error(response, "unavailable", http.StatusServiceUnavailable)
		},
		"hangs": func(_ http.ResponseWriter, request *http.Request) { <-request.Context().Done() },
	} {
		t.Run(name, func(t *testing.T) {
			w, sqs := newClusterWorld(t), &stubSQS{answer: answer}
			w.queuesTo(sqs)
			w.arrives("new", nil)
			if len(w.items("new")) != 1 {
				t.Fatal("the Item wasn't saved")
			}
			if got := sqs.received(); len(got) != 1 {
				t.Fatalf("attempts = %d, want 1", len(got))
			}
			if w.emitted["JudgeEnqueueFailed"] != 1 || w.emitted["JudgeItemsEnqueued"] != 0 {
				t.Fatalf("metrics = %v, want one JudgeEnqueueFailed", w.emitted)
			}
		})
	}
}

// slowVectors takes a set time to write its batch.
type slowVectors struct {
	stubVectorBatchStore
	takes time.Duration
}

func (s *slowVectors) PutBatch(ctx context.Context, records []vectorstore.Record) error {
	time.Sleep(s.takes)
	return s.stubVectorBatchStore.PutBatch(ctx, records)
}

type queueFunc func(context.Context, judge.Message) error

func (f queueFunc) Enqueue(ctx context.Context, message judge.Message) error { return f(ctx, message) }

func TestQueueingALooseItemRunsBesideTheVectorWriteForAtMostHalfASecond(t *testing.T) {
	takes := func(duration time.Duration) queueFunc {
		return func(context.Context, judge.Message) error { time.Sleep(duration); return nil }
	}
	for name, test := range map[string]struct {
		queue     queueFunc
		wantTotal time.Duration
		wantExtra float64
	}{
		"done before the vectors": {takes(60 * time.Millisecond), 100 * time.Millisecond, 0},
		"done after the vectors":  {takes(130 * time.Millisecond), 130 * time.Millisecond, 30},
		"never done": {func(ctx context.Context, _ judge.Message) error {
			<-ctx.Done()
			return ctx.Err()
		}, 500 * time.Millisecond, 400},
		"failed at once": {func(context.Context, judge.Message) error { return errors.New("denied") }, 100 * time.Millisecond, 0},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				emitted := map[string]float64{}
				h := &Processor{
					Store: &ingestionLookupStore{}, Media: media.New(nil), Embedder: stubEmbedder{}, ScoringVersion: "1",
					Vectors: &slowVectors{takes: 100 * time.Millisecond}, JudgeQueue: test.queue,
					Emit: func(metrics map[string]float64, _ map[string]string) {
						for name, value := range metrics {
							emitted[name] = value
						}
					},
				}
				started := time.Now()
				response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "item", Body: `{"user":"user","item_id":"item","feed_id":"feed","title":"Title","summary_raw":"Summary","published_ts":"` + domain.Timestamp(started) + `"}`}}})
				if err != nil || len(response.Failures) != 0 {
					t.Fatalf("response = %#v, %v", response, err)
				}
				if got := time.Since(started); got != test.wantTotal {
					t.Errorf("batch took %v, want %v", got, test.wantTotal)
				}
				if got, ok := emitted["JudgeExtraWaitMs"]; !ok || got != test.wantExtra {
					t.Errorf("JudgeExtraWaitMs = %v (recorded %v), want %v", got, ok, test.wantExtra)
				}
			})
		})
	}
}
