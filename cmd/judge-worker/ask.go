package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/judge"
)

// maxQuestions keeps an unusual Item from causing a burst. The most any Item
// needed in the replays was 28.
const maxQuestions = 60

// question is one question sent for an Item, with what it is about: Items for
// a news question, and Clusters for the others.
type question struct {
	judge.Question
	ItemIDs    []string `json:"item_ids,omitempty"`
	ClusterIDs []string `json:"cluster_ids,omitempty"`
	// Answer is null when the question failed or went unanswered, and Error
	// then says why.
	Answer *string `json:"answer"`
	Error  string  `json:"error,omitempty"`
	// ReadAs is the word the answer comes down to, absent when it has none.
	ReadAs string `json:"read_as,omitempty"`
	TookMS int64  `json:"took_ms"`
}

// record is what the Verdict log holds for one Item. Scores are unrounded.
type record struct {
	JudgeVersion       string          `json:"judge_version"`
	ItemID             string          `json:"item_id"`
	ArrivedTS          string          `json:"arrived_ts"`
	ArrivalToJudgingMS int64           `json:"arrival_to_judging_ms"`
	Neighbours         []neighbour     `json:"neighbours"`
	NearbyClusters     []nearbyCluster `json:"nearby_clusters"`
	// SkippedClusters are nearby but weren't asked about, to keep to the limit
	// on questions.
	SkippedClusters []string              `json:"skipped_clusters"`
	Model           string                `json:"model"`
	PromptHashes    map[judge.Kind]string `json:"prompt_hashes"`
	Questions       []question            `json:"questions"`
	// Decisions is what each Rule would decide, by its name. Nothing acts on it.
	Decisions map[string]decision `json:"decisions,omitempty"`
	// Incomplete is whether any question failed or went unanswered.
	Incomplete bool `json:"incomplete"`
	// AnswerMS runs from the first question sent to the last answer. It is
	// absent when no question was answered.
	AnswerMS int64 `json:"answer_ms,omitempty"`
	// NewConnection is whether any question opened a connection to the model.
	NewConnection bool `json:"new_connection"`
}

// logAnswers asks the model about the Clusters near item, and writes a record
// of them, its answers and what each Rule would decide. With no Cluster to ask about it writes nothing.
func (h *handler) logAnswers(ctx context.Context, userID string, item domain.Item) error {
	arrived, err := time.Parse(time.RFC3339Nano, item.FetchedTS)
	if err != nil {
		return fmt.Errorf("read arrival time: %w", err)
	}
	now := h.now()
	neighbours, nearby, err := h.findNearby(ctx, userID, item, now)
	if err != nil || len(nearby) == 0 {
		return err
	}
	toAsk, skipped := questionsAbout(item, nearby)
	answers := record{
		JudgeVersion: judge.Version, ItemID: item.ItemID, ArrivedTS: item.FetchedTS, ArrivalToJudgingMS: now.Sub(arrived).Milliseconds(),
		Neighbours: neighbours, NearbyClusters: nearby, SkippedClusters: skipped,
		Model: judge.ModelID, PromptHashes: judge.PromptHashes(), Questions: toAsk,
	}
	answers.ask(ctx, h.model)
	answers.decide()
	encoded, err := json.Marshal(answers)
	if err != nil {
		return err
	}
	if err := h.log.PutVerdictRecord(ctx, userID, item.ItemID, arrived, encoded); err != nil {
		return err
	}
	h.emit(answers.metrics(), nil)
	return nil
}

// questionsAbout returns what to ask about item and its nearby Clusters, which
// come highest score first, and the IDs of the Clusters it leaves out. A
// Cluster is asked about in full or not at all, and none is after the first
// that would take the questions over the limit.
func questionsAbout(item domain.Item, nearby []nearbyCluster) (toAsk []question, skipped []string) {
	skipped = []string{}
	all := []question{{Question: judge.NewsQuestion(item), ItemIDs: []string{item.ItemID}}}
	toAsk = all
	for index, cluster := range nearby {
		all = slices.Concat(all, cluster.questions(item))
		more := merged(all)
		if len(more) > maxQuestions {
			for _, left := range nearby[index:] {
				skipped = append(skipped, left.ClusterID)
			}
			break
		}
		toAsk = more
	}
	return toAsk, skipped
}

func (c nearbyCluster) questions(item domain.Item) []question {
	all := []question{}
	for _, member := range judge.Shown(c.members) {
		all = append(all, question{Question: judge.NewsQuestion(member), ItemIDs: []string{member.ItemID}})
	}
	about := []string{c.ClusterID}
	return append(all,
		question{Question: judge.OneEventQuestion(c.members), ClusterIDs: about},
		question{Question: judge.GradeQuestion(item, c.members), ClusterIDs: about},
	)
}

// merged keeps one of each identical question, naming all that it is about.
func merged(all []question) []question {
	kept := []question{}
	for _, next := range all {
		same := slices.IndexFunc(kept, func(earlier question) bool { return earlier.Question == next.Question })
		if same < 0 {
			kept = append(kept, next)
			continue
		}
		kept[same].ItemIDs = slices.Concat(kept[same].ItemIDs, next.ItemIDs)
		kept[same].ClusterIDs = slices.Concat(kept[same].ClusterIDs, next.ClusterIDs)
	}
	return kept
}

// ask sends the record's questions and adds what came of them.
func (r *record) ask(ctx context.Context, model *judge.Model) {
	texts := make([]string, 0, len(r.Questions))
	for _, question := range r.Questions {
		texts = append(texts, question.Text)
	}
	replies := model.Ask(ctx, texts)
	r.AnswerMS, r.NewConnection = replies.AnswerTime.Milliseconds(), replies.NewConnection
	for index, reply := range replies.Each {
		question := &r.Questions[index]
		question.TookMS = reply.Took.Milliseconds()
		if reply.Err != nil {
			r.Incomplete, question.Error = true, reply.Err.Error()
			slog.WarnContext(ctx, "the Judge's question got no answer", "item_id", r.ItemID, "kind", question.Kind, "took_ms", question.TookMS, "error", reply.Err)
			continue
		}
		question.Answer, question.ReadAs = &reply.Answer, judge.Read(question.Kind, reply.Answer)
	}
}

// metrics returns what the dashboard shows of a written record.
func (r *record) metrics() map[string]float64 {
	metrics := map[string]float64{
		"JudgeItemsJudged": 1, "JudgeQuestions": float64(len(r.Questions)), "JudgeClustersSkipped": float64(len(r.SkippedClusters)),
		"JudgeItemsIncomplete": 0, "JudgeAnswersUnreadable": 0, "JudgeNewConnection": 0,
	}
	if r.Incomplete {
		metrics["JudgeItemsIncomplete"] = 1
	}
	if r.NewConnection {
		metrics["JudgeNewConnection"] = 1
	}
	answered := false
	for _, question := range r.Questions {
		if question.Answer == nil {
			continue
		}
		answered = true
		if question.ReadAs == "" {
			metrics["JudgeAnswersUnreadable"]++
		}
	}
	if answered {
		metrics["JudgeAnswerMs"] = float64(r.AnswerMS)
	}
	return metrics
}
