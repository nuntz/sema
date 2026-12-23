package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/judge"
	"github.com/nuntz/sema/internal/observability"
	"github.com/nuntz/sema/internal/store"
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
}

type handler struct {
	store itemStore
	emit  func(map[string]float64, map[string]string)
}

// handle returns a message to the queue when reading its Item or Cluster
// failed. A malformed one can never succeed, so it is dropped.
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

// judge checks that the Judge is on for the Item's user and that the Item is
// still loose, and counts why it skipped one. It judges nothing yet.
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
	}
	return nil
}

func (h *handler) count(name string) { h.emit(map[string]float64{name: 1}, nil) }

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	repository, _, err := store.FromEnv(context.Background())
	if err != nil {
		panic(err)
	}
	h := &handler{store: repository, emit: observability.Emit}
	lambda.Start(h.handle)
}
