// Package judge has the queue between arrival and the judge step, the questions
// the step asks, the model that answers them, and the Rules that would decide
// from the answers. The step runs after arrival and can't change a Cluster
// (ADR 0011).
package judge

import (
	"context"
	"encoding/json"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
)

// Message names a Loose Item for the judge step. It carries no Item text, so
// the dead-letter queue never stores any.
type Message struct {
	User   string `json:"user"`
	ItemID string `json:"item_id"`
}

// Queue is where arrival leaves Loose Items for the judge step.
type Queue struct {
	client *sqs.Client
	url    string
}

// NewQueue returns the queue at url. It makes one attempt per Item, because
// arrival waits for it only briefly and an Item may go unjudged (ADR 0011).
func NewQueue(config aws.Config, url string) *Queue {
	return &Queue{url: url, client: sqs.NewFromConfig(config, func(options *sqs.Options) {
		options.Retryer = aws.NopRetryer{}
	})}
}

func (q *Queue) Enqueue(ctx context.Context, message Message) error {
	encoded, err := json.Marshal(message)
	if err != nil {
		return err
	}
	_, err = q.client.SendMessage(ctx, &sqs.SendMessageInput{QueueUrl: aws.String(q.url), MessageBody: aws.String(string(encoded))})
	return err
}
