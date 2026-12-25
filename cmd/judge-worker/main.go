package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/service/s3vectors"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/judge"
	"github.com/nuntz/sema/internal/observability"
	"github.com/nuntz/sema/internal/store"
	storycluster "github.com/nuntz/sema/internal/story"
	"github.com/nuntz/sema/internal/vectorstore"
)

// modeTimeout bounds the mode read well inside the function's 30 seconds. A
// read that outlasted the function would send the message back to the queue,
// and a mode that can't be read is never retried.
const modeTimeout = 5 * time.Second

// itemStore holds only reads: the judge step can't change a Cluster or an Item
// (ADR 0011).
type itemStore interface {
	JudgeMode(ctx context.Context, userID string) (string, error)
	Item(ctx context.Context, userID, itemID string) (domain.Item, error)
	ItemCluster(ctx context.Context, userID string, item domain.Item) (domain.Cluster, error)
	ResolveItemIDsConsistent(ctx context.Context, userID string, ids []string, read map[string]bool) ([]domain.Item, error)
}

type vectorIndex interface {
	Query(ctx context.Context, userID string, vector []float32, limit int, now int64) ([]vectorstore.Match, error)
}

// verdictLog is the only thing the judge step can write.
type verdictLog interface {
	PutVerdictRecord(ctx context.Context, userID, itemID string, arrived time.Time, record []byte) error
}

type handler struct {
	store   itemStore
	vectors vectorIndex
	model   *judge.Model
	log     verdictLog
	stories storycluster.Config
	now     func() time.Time
	emit    func(map[string]float64, map[string]string)
}

// handle returns a message to the queue when reading an Item or a Cluster, the
// vector search or the log write failed. A malformed one can never succeed, so
// it is dropped.
func (h *handler) handle(ctx context.Context, event events.SQSEvent) (events.SQSEventResponse, error) {
	response := events.SQSEventResponse{}
	for _, record := range event.Records {
		var message judge.Message
		if err := json.Unmarshal([]byte(record.Body), &message); err != nil || message.User == "" || message.ItemID == "" {
			slog.ErrorContext(ctx, "drop malformed judge message", "message_id", record.MessageId, "error", err)
			continue
		}
		if err := h.judge(ctx, message); err != nil {
			slog.ErrorContext(ctx, "judge step failed", "user", message.User, "item_id", message.ItemID, "error", err)
			response.BatchItemFailures = append(response.BatchItemFailures, events.SQSBatchItemFailure{ItemIdentifier: record.MessageId})
		}
	}
	return response, nil
}

// judge logs what the model answers about an Item, if the Judge is on for its user and the Item
// is still loose, and otherwise counts why it didn't.
func (h *handler) judge(ctx context.Context, message judge.Message) error {
	modeCtx, cancel := context.WithTimeout(ctx, modeTimeout)
	defer cancel()
	mode, err := h.store.JudgeMode(modeCtx, message.User)
	if err != nil {
		slog.WarnContext(ctx, "judge mode unreadable, so it counts as off", "user", message.User, "item_id", message.ItemID, "error", err)
		h.count("JudgeModeUnreadable")
		return nil
	}
	if mode != judge.ModeLog {
		h.count("JudgeModeOff")
		return nil
	}
	item, err := h.store.Item(ctx, message.User, message.ItemID)
	if errors.Is(err, store.ErrNotFound) {
		h.count("JudgeItemGone")
		return nil
	}
	if err != nil {
		return err
	}
	cluster, err := h.store.ItemCluster(ctx, message.User, item)
	if err != nil {
		return err
	}
	if cluster.StoryID != "" {
		h.count("JudgeItemNotLoose")
		return nil
	}
	return h.logAnswers(ctx, message.User, item)
}

func (h *handler) count(name string) { h.emit(map[string]float64{name: 1}, nil) }

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	repository, config, err := store.FromEnv(context.Background())
	if err != nil {
		panic(err)
	}
	bucket, index := strings.TrimSpace(os.Getenv("VECTOR_BUCKET")), strings.TrimSpace(os.Getenv("VECTOR_INDEX"))
	if bucket == "" || index == "" || os.Getenv("CONTENT_BUCKET") == "" {
		panic("VECTOR_BUCKET, VECTOR_INDEX and CONTENT_BUCKET are required")
	}
	h := &handler{
		store: repository, vectors: vectorstore.NewS3(s3vectors.NewFromConfig(config), bucket, index), model: judge.NewModel(config), log: repository,
		stories: storycluster.FromEnv(), now: time.Now, emit: observability.Emit,
	}
	lambda.Start(h.handle)
}
