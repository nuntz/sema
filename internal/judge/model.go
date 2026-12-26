package judge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptrace"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/bedrockruntime"
)

// ModelID is the model the replays used. The judge step's role can call no
// other, so infra/main.go names it too.
const ModelID = "amazon.nova-lite-v1:0"

// answerTimeout is how long an Item's questions have to be answered.
const answerTimeout = 10 * time.Second

// Model answers questions.
type Model struct{ runtime *bedrockruntime.Client }

// NewModel returns the model behind config. It makes one attempt per question:
// a question that fails costs only that Item's record (ADR 0011).
func NewModel(config aws.Config) *Model {
	return &Model{runtime: bedrockruntime.NewFromConfig(config, func(options *bedrockruntime.Options) {
		options.Retryer = aws.NopRetryer{}
	})}
}

// Reply is what came of one question.
type Reply struct {
	Answer string // may be empty
	Err    error  // set when there was no answer
	Took   time.Duration
}

// Replies is what came of one Item's questions.
type Replies struct {
	Each []Reply // in the order of the questions
	// AnswerTime runs from the first question sent to the last answer. It is 0
	// when no question was answered.
	AnswerTime time.Duration
	// NewConnection is whether any of the questions opened a connection.
	NewConnection bool
}

// Ask sends all questions at once and waits up to 10 seconds for the answers.
func (m *Model) Ask(ctx context.Context, questions []string) Replies {
	var opened atomic.Bool
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		DNSStart:     func(httptrace.DNSStartInfo) { opened.Store(true) },
		ConnectStart: func(string, string) { opened.Store(true) },
	})
	ctx, cancel := context.WithTimeout(ctx, answerTimeout)
	defer cancel()
	replies := Replies{Each: make([]Reply, len(questions))}
	var waiting sync.WaitGroup
	started := time.Now()
	for index, question := range questions {
		waiting.Go(func() {
			answer, err := m.answer(ctx, question)
			replies.Each[index] = Reply{Answer: answer, Err: err, Took: time.Since(started)}
		})
	}
	waiting.Wait()
	for _, reply := range replies.Each {
		if reply.Err == nil {
			replies.AnswerTime = max(replies.AnswerTime, reply.Took)
		}
	}
	replies.NewConnection = opened.Load()
	return replies
}

func (m *Model) answer(ctx context.Context, question string) (string, error) {
	payload, err := json.Marshal(map[string]any{
		"schemaVersion":   "messages-v1",
		"messages":        []any{map[string]any{"role": "user", "content": []any{map[string]string{"text": question}}}},
		"inferenceConfig": map[string]any{"maxTokens": 12, "temperature": 0},
	})
	if err != nil {
		return "", err
	}
	response, err := m.runtime.InvokeModel(ctx, &bedrockruntime.InvokeModelInput{
		ModelId: aws.String(ModelID), Body: payload, ContentType: aws.String("application/json"), Accept: aws.String("application/json"),
	})
	if err != nil {
		return "", fmt.Errorf("invoke the Judge's model: %w", err)
	}
	var decoded struct {
		Output struct {
			Message struct {
				Content []struct {
					Text *string `json:"text"`
				} `json:"content"`
			} `json:"message"`
		} `json:"output"`
	}
	if err := json.Unmarshal(response.Body, &decoded); err != nil {
		return "", fmt.Errorf("decode the model's reply: %w", err)
	}
	// Only the first block counts, and it can be empty text.
	if content := decoded.Output.Message.Content; len(content) > 0 && content[0].Text != nil {
		return *content[0].Text, nil
	}
	return "", errors.New("the model's reply doesn't start with text")
}
