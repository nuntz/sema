package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awshttp "github.com/aws/aws-sdk-go-v2/aws/transport/http"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/judge"
)

// fakeModel answers the requests the judge step sends to Bedrock.
type fakeModel struct {
	// replies says how to answer a question. Without it, or when it returns
	// nil, every question gets the answer that lets an Item join.
	replies func(request *http.Request, question string) *http.Response

	mu       sync.Mutex
	requests []modelRequest
}

type modelRequest struct {
	path, question string
	body           map[string]any
}

func (f *fakeModel) config() aws.Config {
	return aws.Config{Region: "us-east-1", Credentials: credentials.NewStaticCredentialsProvider("test", "test", ""), HTTPClient: f}
}

func (f *fakeModel) Do(request *http.Request) (*http.Response, error) {
	var body map[string]any
	if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
		return nil, err
	}
	message := body["messages"].([]any)[0].(map[string]any)
	question := message["content"].([]any)[0].(map[string]any)["text"].(string)
	f.mu.Lock()
	f.requests = append(f.requests, modelRequest{path: request.URL.Path, question: question, body: body})
	f.mu.Unlock()
	if f.replies != nil {
		response := f.replies(request, question)
		if err := request.Context().Err(); err != nil {
			return nil, err
		}
		if response != nil {
			return response, nil
		}
	}
	return says(joins(question)), nil
}

// joins is the answer to question that lets an Item join.
func joins(question string) string {
	switch {
	case strings.HasPrefix(question, "You sort posts"):
		return "NEWS"
	case strings.HasPrefix(question, "You check groups"):
		return "ONE_EVENT"
	default:
		return "SAME_REPORT"
	}
}

// says is the model's reply with text as its only block.
func says(text string) *http.Response {
	encoded, _ := json.Marshal(map[string]any{
		"output":     map[string]any{"message": map[string]any{"role": "assistant", "content": []any{map[string]string{"text": text}}}},
		"stopReason": "end_turn",
	})
	return responds(http.StatusOK, string(encoded))
}

func responds(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}
}

// asked returns the questions sent, sorted.
func (f *fakeModel) asked() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	questions := []string{}
	for _, request := range f.requests {
		questions = append(questions, request.question)
	}
	slices.Sort(questions)
	return questions
}

// replayCase is one case of the fixture made from the replay code. Its text and
// answers are the replay's, so never edit it here to make a test pass (#232).
type replayCase struct {
	Name  string
	Item  string
	Items []struct {
		ItemID      string `json:"item_id"`
		FeedID      string `json:"feed_id"`
		FeedTitle   string `json:"feed_title"`
		Title       string
		Summary     string
		URL         string
		PublishedTS string `json:"published_ts"`
		FetchedTS   string `json:"fetched_ts"`
	}
	Clusters []struct {
		ID      string
		Members []string
	}
	Neighbours []struct {
		ItemID string `json:"item_id"`
		Score  float64
	}
	Nearby []struct {
		Cluster string
		Shown   []string
	}
	Questions []struct{ Kind, Item, Cluster, Text, Answer string }
}

func replayCases(t *testing.T) []replayCase { return fixture[replayCase](t, "cases.json") }

// fixture reads a file made from the replay code: a list with an entry per case.
func fixture[T any](t *testing.T, name string) []T {
	t.Helper()
	encoded, err := os.ReadFile(filepath.Join("..", "..", "internal", "judge", "testdata", "replay", name))
	if err != nil {
		t.Fatal(err)
	}
	var cases []T
	if err := json.Unmarshal(encoded, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatalf("%s has no cases", name)
	}
	return cases
}

// replays stores a fixture case and gives the model its recorded answers.
func (w *judgeWorld) replays(c replayCase) {
	w.t.Helper()
	clusters := map[string]string{}
	for _, cluster := range c.Clusters {
		w.cluster(cluster.ID, "", cluster.Members...)
		for _, member := range cluster.Members {
			clusters[member] = cluster.ID
		}
	}
	for _, item := range c.Items {
		if item.ItemID == c.Item {
			arrived, err := time.Parse(time.RFC3339Nano, item.FetchedTS)
			if err != nil {
				w.t.Fatal(err)
			}
			w.now = arrived.Add(arrivedBefore)
		}
	}
	for _, item := range c.Items {
		w.stores(domain.Item{
			ItemID: item.ItemID, FeedID: item.FeedID, FeedTitle: item.FeedTitle, StoryID: clusters[item.ItemID], URL: item.URL, Title: item.Title,
			Summary: item.Summary, PublishedTS: item.PublishedTS, FetchedTS: item.FetchedTS, TTL: 9999999999, // The fixture's dates are past.
		})
	}
	for _, neighbour := range c.Neighbours {
		w.scores(map[string]float64{neighbour.ItemID: neighbour.Score * 100})
	}
	answers := map[string]string{}
	for _, question := range c.Questions {
		answers[question.Text] = question.Answer
	}
	w.model.replies = func(_ *http.Request, question string) *http.Response {
		if answer, ok := answers[question]; ok {
			return says(answer)
		}
		return responds(http.StatusBadRequest, `{"message":"the replay never asked this"}`)
	}
}

func TestTheModelIsAskedExactlyWhatTheReplayAsked(t *testing.T) {
	for _, c := range replayCases(t) {
		t.Run(c.Name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.on()
			w.replays(c)
			counted, retried := w.runs(w.store, "user", c.Item)
			if retried {
				t.Fatal("the message goes back to the queue")
			}
			want := []string{}
			for _, question := range c.Questions {
				want = append(want, question.Text)
			}
			slices.Sort(want)
			if got := w.model.asked(); !slices.Equal(got, want) {
				t.Errorf("asked %d questions:\n%q\nwant %d:\n%q", len(got), got, len(want), want)
			}
			if len(c.Nearby) == 0 {
				if !maps.Equal(counted, map[string]float64{"JudgeNoNearbyCluster": 1}) {
					t.Errorf("counted = %v, want no Nearby Cluster", counted)
				}
				return
			}
			_, record := w.logged()
			nearby := record["nearby_clusters"].([]any)
			if len(nearby) != len(c.Nearby) {
				t.Fatalf("nearby Clusters = %v, want %v", nearby, c.Nearby)
			}
			for index, want := range c.Nearby {
				cluster := nearby[index].(map[string]any)
				if cluster["cluster_id"] != want.Cluster || !slices.Equal(texts(cluster["shown_ids"]), want.Shown) {
					t.Errorf("nearby Cluster %d = %v, want %v", index, cluster, want)
				}
			}
			logged := map[string]map[string]any{}
			for _, entry := range record["questions"].([]any) {
				question := entry.(map[string]any)
				logged[question["text"].(string)] = question
			}
			for _, want := range c.Questions {
				got := logged[want.Text]
				if got["kind"] != want.Kind || got["answer"] != want.Answer {
					t.Errorf("logged question = %v, want %v", got, want)
				}
				if want.Item != "" && !slices.Contains(texts(got["item_ids"]), want.Item) || want.Cluster != "" && !slices.Contains(texts(got["cluster_ids"]), want.Cluster) {
					t.Errorf("logged question = %v, want it to name %s%s", got, want.Item, want.Cluster)
				}
			}
			if len(logged) != len(c.Questions) || record["incomplete"] != false {
				t.Errorf("logged %d questions, incomplete = %v, want %d and complete", len(logged), record["incomplete"], len(c.Questions))
			}
		})
	}
}

// verdict is what a record holds of the answers about one Cluster. A field is
// nil when the record doesn't have it.
type verdict struct {
	Cluster    string
	NewsOK     *bool    `json:"news_ok"`
	OneEventOK *bool    `json:"one_event_ok"`
	Grade      *string  `json:"grade"`
	GapHours   *float64 `json:"gap_hours"`
}

// ruling is what one rule would decide. Chosen is nil when it accepts nothing.
type ruling struct {
	Chosen       *string
	AlsoAccepted []string `json:"also_accepted"`
}

// replayDecisions is what the replay code decides in one case of the fixture.
// If the step disagrees, the step is wrong: never edit the file (#233).
type replayDecisions struct {
	Name     string
	Clusters []verdict
	A, B, C  ruling
}

// decided returns the one record's Verdicts, in order, and each rule's
// decision, which is nil when the record has none.
func (w *judgeWorld) decided() ([]verdict, map[string]ruling) {
	w.t.Helper()
	w.logged()
	var record struct {
		Nearby []struct {
			ID string `json:"cluster_id"`
			verdict
		} `json:"nearby_clusters"`
		Decisions map[string]ruling
	}
	for _, body := range w.bucket.objects {
		if err := json.Unmarshal(body, &record); err != nil {
			w.t.Fatal(err)
		}
	}
	verdicts := []verdict{}
	for _, cluster := range record.Nearby {
		cluster.Cluster = cluster.ID
		verdicts = append(verdicts, cluster.verdict)
	}
	return verdicts, record.Decisions
}

// shows is value as JSON, for a failure message.
func shows(value any) string {
	encoded, _ := json.Marshal(value)
	return string(encoded)
}

// wantEveryRuleToChoose checks that A, B and C all choose chosen and also
// accept the others.
func (w *judgeWorld) wantEveryRuleToChoose(rulings map[string]ruling, chosen string, others ...string) {
	w.t.Helper()
	same := ruling{Chosen: &chosen, AlsoAccepted: append([]string{}, others...)}
	if want := map[string]ruling{"A": same, "B": same, "C": same}; !reflect.DeepEqual(rulings, want) {
		w.t.Errorf("decisions = %s, want %s", shows(rulings), shows(want))
	}
}

func TestAVerdictEveryRuleAcceptsChangesNoRow(t *testing.T) {
	w := newJudgeWorld(t)
	w.oneNearby()
	w.logs() // This fails if any Cluster or Item row differs after the run.
	_, rulings := w.decided()
	w.wantEveryRuleToChoose(rulings, "story")
}

func TestEachRuleDecidesWhatTheReplayDecided(t *testing.T) {
	cases, decisions := replayCases(t), fixture[replayDecisions](t, "decisions.json")
	if len(cases) != len(decisions) {
		t.Fatalf("%d cases have %d expected decisions", len(cases), len(decisions))
	}
	for index, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			want := decisions[index]
			if want.Name != c.Name {
				t.Fatalf("the expected decisions are for %s", want.Name)
			}
			w := newJudgeWorld(t)
			w.on()
			w.replays(c)
			if _, retried := w.runs(w.store, "user", c.Item); retried {
				t.Fatal("the message goes back to the queue")
			}
			if len(want.Clusters) == 0 { // With no Nearby Cluster there is nothing to decide.
				w.wantNoRecord()
				return
			}
			verdicts, rulings := w.decided()
			if !reflect.DeepEqual(verdicts, want.Clusters) {
				t.Errorf("Verdicts = %s, want %s", shows(verdicts), shows(want.Clusters))
			}
			if want := map[string]ruling{"A": want.A, "B": want.B, "C": want.C}; !reflect.DeepEqual(rulings, want) {
				t.Errorf("decisions = %s, want %s", shows(rulings), shows(want))
			}
		})
	}
}

// texts reads a JSON list of strings.
func texts(list any) []string {
	values := []string{}
	entries, _ := list.([]any)
	for _, entry := range entries {
		values = append(values, entry.(string))
	}
	return values
}

// question returns the logged question of kind about id.
func (w *judgeWorld) question(kind, id string) map[string]any {
	w.t.Helper()
	_, record := w.logged()
	for _, entry := range record["questions"].([]any) {
		question := entry.(map[string]any)
		if question["kind"] == kind && slices.Contains(append(texts(question["item_ids"]), texts(question["cluster_ids"])...), id) {
			return question
		}
	}
	w.t.Fatalf("no %s question about %s in %v", kind, id, record["questions"])
	return nil
}

// oneNearby puts "item" near one Cluster, "story", of a and b. That takes 5
// questions.
func (w *judgeWorld) oneNearby() {
	w.t.Helper()
	w.on()
	w.has("item", 0, "")
	w.clustered("story", 0, "a", "b")
	w.scores(map[string]float64{"a": 70})
}

func TestEachQuestionIsOneMessageToTheFrozenModel(t *testing.T) {
	w := newJudgeWorld(t)
	w.oneNearby()
	w.logs()
	for _, request := range w.model.requests {
		if want := "/model/amazon.nova-lite-v1:0/invoke"; request.path != want {
			t.Errorf("path = %s, want %s", request.path, want)
		}
		want := map[string]any{
			"schemaVersion":   "messages-v1",
			"messages":        []any{map[string]any{"role": "user", "content": []any{map[string]any{"text": request.question}}}},
			"inferenceConfig": map[string]any{"maxTokens": 12.0, "temperature": 0.0},
		}
		if !reflect.DeepEqual(request.body, want) {
			t.Errorf("body = %v, want %v", request.body, want)
		}
	}
}

func TestOnlyLiveMembersAreShown(t *testing.T) {
	w := newJudgeWorld(t)
	w.on()
	w.has("item", 0, "")
	w.has("dead", domain.Retention+time.Hour, "story")
	for index, id := range []string{"f", "e", "d", "c", "b", "a"} { // f is the newest
		w.has(id, time.Duration(index)*time.Hour, "story")
	}
	w.cluster("story", "", "dead", "a", "b", "c", "d", "e", "f")
	w.scores(map[string]float64{"b": 70})
	w.logs()
	_, record := w.logged()
	if got := texts(record["nearby_clusters"].([]any)[0].(map[string]any)["shown_ids"]); !slices.Equal(got, []string{"a", "c", "d", "e", "f"}) {
		t.Errorf("shown = %v, want the oldest live Member and the 4 newest", got)
	}
	if verdicts, _ := w.decided(); *verdicts[0].GapHours != 5 {
		t.Errorf("gap = %v hours, want 5, from the oldest live Member", *verdicts[0].GapHours)
	}
	if grade := w.question("grade", "story")["text"].(string); !strings.Contains(grade, "\nItems: 6. ") {
		t.Errorf("grade question = %s, want it to count the 6 live Members", grade)
	}
}

func TestMembersPublishedInTheSameMicrosecondAreShownByItemID(t *testing.T) {
	w := newJudgeWorld(t)
	w.on()
	w.has("item", 0, "")
	second := w.now.Truncate(time.Second).Add(-time.Hour)
	for id, nanoseconds := range map[string]time.Duration{"a": 1900, "b": 1100, "c": 900} {
		w.stores(domain.Item{
			ItemID: id, FeedID: id, StoryID: "story", URL: "https://example.com/" + id, Title: id, PublishedTS: domain.Timestamp(second.Add(nanoseconds)),
			FetchedTS: domain.Timestamp(w.now), TTL: domain.LiveWindowTTL(second),
		})
	}
	w.cluster("story", "", "a", "b", "c")
	w.scores(map[string]float64{"a": 70})
	w.logs()
	_, record := w.logged()
	if got := texts(record["nearby_clusters"].([]any)[0].(map[string]any)["shown_ids"]); !slices.Equal(got, []string{"c", "a", "b"}) {
		t.Errorf("shown = %v, want c, then a and b by ID", got)
	}
}

func TestAnItemGetsAtMostSixtyQuestions(t *testing.T) {
	// The Item's own question, then 7 for each Cluster of 5 Members: 50.
	fifty := []int{5, 5, 5, 5, 5, 5, 5}
	for name, test := range map[string]struct {
		members       []int // of each Cluster, nearest first
		asked         int
		wantQuestions int
	}{
		"exactly 60": {append(slices.Clone(fifty), 4, 2), 9, 60},
		// The last Cluster would fit, but it comes after one that doesn't.
		"stopping before the first Cluster over it": {append(slices.Clone(fifty), 4, 5, 2), 8, 56},
	} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.on()
			w.has("item", 0, "")
			clusters := []string{}
			for index, size := range test.members {
				id := "cluster-" + strconv.Itoa(index)
				members := []string{}
				for member := range size {
					members = append(members, id+"-"+strconv.Itoa(member))
				}
				w.clustered(id, 0, members...)
				w.scores(map[string]float64{members[0]: 79 - float64(index)})
				clusters = append(clusters, id)
			}
			counted := w.logs()
			if got := len(w.model.asked()); got != test.wantQuestions || counted["JudgeQuestions"] != float64(got) {
				t.Errorf("asked %d questions and counted %v, want %d", got, counted["JudgeQuestions"], test.wantQuestions)
			}
			if got := w.nearby(); !slices.Equal(got, clusters) {
				t.Errorf("nearby Clusters = %v, want all of %v", got, clusters)
			}
			skipped := clusters[test.asked:]
			_, record := w.logged()
			if got := texts(record["skipped_clusters"]); !slices.Equal(got, skipped) || counted["JudgeClustersSkipped"] != float64(len(skipped)) {
				t.Errorf("skipped %v and counted %v, want %v", got, counted["JudgeClustersSkipped"], skipped)
			}
			for _, entry := range record["questions"].([]any) {
				for _, id := range append(texts(entry.(map[string]any)["item_ids"]), texts(entry.(map[string]any)["cluster_ids"])...) {
					if slices.ContainsFunc(skipped, func(cluster string) bool { return strings.HasPrefix(id, cluster) }) {
						t.Errorf("asked about %s, whose Cluster was skipped", id)
					}
				}
			}
			for _, id := range clusters[:test.asked] {
				w.question("one_event", id)
				w.question("grade", id)
			}
			verdicts, rulings := w.decided()
			for _, verdict := range verdicts[test.asked:] {
				if verdict.NewsOK != nil || verdict.OneEventOK != nil || verdict.Grade != nil {
					t.Errorf("Verdict = %s, want no check or grade for a skipped Cluster", shows(verdict))
				}
			}
			w.wantEveryRuleToChoose(rulings, clusters[0], clusters[1:test.asked]...)
		})
	}
}

// timed runs test on a fake clock, where only the model takes time. Its table
// client keeps no connection open, because an open one stops the clock.
func timed(t *testing.T, test func(*testing.T, *judgeWorld)) {
	db, table := dynamotest.NewTable(t)
	synctest.Test(t, func(t *testing.T) {
		test(t, newJudgeWorldOn(t, dynamodb.New(db.Options(), func(options *dynamodb.Options) {
			options.HTTPClient = awshttp.NewBuildableClient().WithTransportOptions(func(transport *http.Transport) { transport.DisableKeepAlives = true })
		}), table))
	})
}

func TestAnItemsQuestionsAreAllInFlightAtOnce(t *testing.T) {
	timed(t, func(t *testing.T, w *judgeWorld) {
		w.oneNearby() // 5 questions, and 7 for each of these Clusters
		for index := range 7 {
			members := []string{}
			for member := range 5 {
				members = append(members, fmt.Sprintf("%d-%d", index, member))
			}
			w.clustered(fmt.Sprintf("cluster-%d", index), 0, members...)
			w.scores(map[string]float64{members[0]: 65})
		}
		// Over the 2 seconds an Item should take, but under the limit.
		w.model.replies = func(_ *http.Request, question string) *http.Response {
			if strings.HasPrefix(question, "You group news") {
				time.Sleep(9 * time.Second)
			} else {
				time.Sleep(3 * time.Second)
			}
			return nil
		}
		counted := w.logs()
		want := map[string]float64{
			"JudgeItemsJudged": 1, "JudgeQuestions": 54, "JudgeItemsIncomplete": 0, "JudgeAnswersUnreadable": 0,
			"JudgeClustersSkipped": 0, "JudgeAnswerMs": 9000, "JudgeNewConnection": 0,
		}
		if !maps.Equal(counted, want) {
			t.Errorf("counted = %v, want %v", counted, want)
		}
		_, record := w.logged()
		if record["answer_ms"] != 9000.0 || record["incomplete"] != false {
			t.Errorf("answer time = %v, incomplete = %v, want 9000 and complete", record["answer_ms"], record["incomplete"])
		}
		_, rulings := w.decided()
		w.wantEveryRuleToChoose(rulings, "story", w.nearby()[1:]...)
		if got := w.question("news", "a"); got["took_ms"] != 3000.0 || got["answer"] != "NEWS" {
			t.Errorf("news question = %v, want NEWS after 3000 ms", got)
		}
		if got := w.question("grade", "story"); got["took_ms"] != 9000.0 || got["answer"] != "SAME_REPORT" {
			t.Errorf("grade question = %v, want SAME_REPORT after 9000 ms", got)
		}
	})
}

// wantIncomplete checks that only the question of kind about id has no answer,
// that it was counted, that nothing was asked twice, and that no rule decides.
func (w *judgeWorld) wantIncomplete(counted map[string]float64, kind, id string) {
	w.t.Helper()
	if counted["JudgeItemsIncomplete"] != 1 || counted["JudgeAnswersUnreadable"] != 0 {
		w.t.Errorf("counted = %v, want one incomplete Item and no unreadable answer", counted)
	}
	if asked := w.model.asked(); len(asked) != 5 || len(slices.Compact(asked)) != 5 {
		w.t.Errorf("asked %d questions, want each of 5 once", len(asked))
	}
	_, record := w.logged()
	if record["incomplete"] != true {
		w.t.Errorf("incomplete = %v, want true", record["incomplete"])
	}
	failed := w.question(kind, id)
	if answer, ok := failed["answer"]; !ok || answer != nil || failed["error"] == nil {
		w.t.Errorf("failed question = %v, want a null answer and an error", failed)
	}
	for _, entry := range record["questions"].([]any) {
		question := entry.(map[string]any)
		if question["text"] != failed["text"] && (question["answer"] != joins(question["text"].(string)) || question["error"] != nil) {
			w.t.Errorf("question = %v, want its answer kept", question)
		}
	}
	yes, same, gap := true, "SAME_REPORT", 0.0
	want := verdict{Cluster: "story", NewsOK: &yes, OneEventOK: &yes, Grade: &same, GapHours: &gap}
	switch kind { // What rests on the failed question is left out.
	case "news":
		want.NewsOK = nil
	case "one_event":
		want.OneEventOK = nil
	case "grade":
		want.Grade = nil
	}
	verdicts, _ := w.decided()
	if !reflect.DeepEqual(verdicts, []verdict{want}) {
		w.t.Errorf("Verdicts = %s, want %s", shows(verdicts), shows(want))
	}
	if decisions, ok := record["decisions"]; ok {
		w.t.Errorf("decisions = %v, want none", decisions)
	}
}

func TestAQuestionUnansweredAfterTenSecondsIsGivenUp(t *testing.T) {
	timed(t, func(t *testing.T, w *judgeWorld) {
		w.oneNearby()
		w.model.replies = func(request *http.Request, question string) *http.Response {
			if strings.HasPrefix(question, "You check groups") {
				<-request.Context().Done()
			} else {
				time.Sleep(time.Second)
			}
			return nil
		}
		started := time.Now()
		counted := w.logs()
		if took := time.Since(started); took != 10*time.Second {
			t.Errorf("gave up after %v, want 10s", took)
		}
		w.wantIncomplete(counted, "one_event", "story")
		if _, record := w.logged(); record["answer_ms"] != 1000.0 || counted["JudgeAnswerMs"] != 1000 {
			t.Errorf("answer time = %v, counted %v, want the last answer's 1000", record["answer_ms"], counted["JudgeAnswerMs"])
		}
	})
}

func TestAQuestionThatFailsIsNotRetriedAndCostsOnlyItsAnswer(t *testing.T) {
	for name, fails := range map[string]func() *http.Response{
		"throttled":    func() *http.Response { return responds(http.StatusTooManyRequests, `{"message":"slow down"}`) },
		"server error": func() *http.Response { return responds(http.StatusInternalServerError, `{"message":"broken"}`) },
		"not JSON":     func() *http.Response { return responds(http.StatusOK, `oops`) },
		"no blocks":    func() *http.Response { return responds(http.StatusOK, `{"output":{"message":{"content":[]}}}`) },
		"no text in the first block": func() *http.Response {
			return responds(http.StatusOK, `{"output":{"message":{"content":[{"image":{}},{"text":"NEWS"}]}}}`)
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newJudgeWorld(t)
			w.oneNearby()
			w.model.replies = func(_ *http.Request, question string) *http.Response {
				if strings.Contains(question, "\nTitle: b\n") {
					return fails()
				}
				return nil
			}
			w.wantIncomplete(w.logs(), "news", "b")
		})
	}
	t.Run("a grade question", func(t *testing.T) {
		w := newJudgeWorld(t)
		w.oneNearby()
		w.model.replies = func(_ *http.Request, question string) *http.Response {
			if strings.HasPrefix(question, "You group news") {
				return responds(http.StatusTooManyRequests, `{"message":"slow down"}`)
			}
			return nil
		}
		w.wantIncomplete(w.logs(), "grade", "story")
	})
	t.Run("every question", func(t *testing.T) {
		w := newJudgeWorld(t)
		w.oneNearby()
		w.model.replies = func(*http.Request, string) *http.Response {
			return responds(http.StatusInternalServerError, `{"message":"broken"}`)
		}
		counted := w.logs()
		_, record := w.logged()
		if _, ok := record["answer_ms"]; ok || record["incomplete"] != true {
			t.Errorf("record = %v, want it incomplete with no answer time", record)
		}
		if _, rulings := w.decided(); rulings != nil {
			t.Errorf("decisions = %s, want none", shows(rulings))
		}
		if _, ok := counted["JudgeAnswerMs"]; ok {
			t.Errorf("counted = %v, want no answer time", counted)
		}
	})
}

func TestAnswersAreReadAsTheReplayReadsThem(t *testing.T) {
	prefixes := map[string]string{"news": "You sort posts", "one_event": "You check groups", "grade": "You group news"}
	for _, test := range []struct{ kind, answer, want string }{ // want is empty when the answer can't be read.
		{"news", "NEWS", "NEWS"}, {"news", "OTHER", "OTHER"}, {"news", "This is NEWS.", "NEWS"}, {"news", "OTHER, not NEWS", "OTHER"},
		{"news", "news", ""}, {"news", "", ""}, {"news", "ONE_EVENT", ""},
		{"one_event", "ONE_EVENT", "ONE_EVENT"}, {"one_event", "MIXED", "MIXED"}, {"one_event", "**ONE_EVENT**", "ONE_EVENT"},
		{"one_event", "MIXED, NOT ONE_EVENT", "ONE_EVENT"}, {"one_event", "Unsure.", ""}, {"one_event", "", ""},
		{"grade", "SAME_REPORT", "SAME_REPORT"}, {"grade", "FOLLOW_UP", "FOLLOW_UP"}, {"grade", "COMMENTARY", "COMMENTARY"}, {"grade", "DIFFERENT", "DIFFERENT"},
		{"grade", "Not DIFFERENT but SAME_REPORT", "DIFFERENT"}, {"grade", "same report", ""}, {"grade", "", ""},
	} {
		t.Run(test.kind+" "+test.answer, func(t *testing.T) {
			t.Parallel()
			w := newJudgeWorld(t)
			w.oneNearby()
			w.model.replies = func(_ *http.Request, question string) *http.Response {
				if strings.HasPrefix(question, prefixes[test.kind]) {
					return says(test.answer)
				}
				return nil
			}
			counted := w.logs()
			about, questions := "story", 1
			if test.kind == "news" {
				about, questions = "a", 3
			}
			got, _ := w.question(test.kind, about)["read_as"].(string)
			if got != test.want {
				t.Errorf("read as %q, want %q", got, test.want)
			}
			if test.want != "" {
				questions = 0
			}
			if counted["JudgeAnswersUnreadable"] != float64(questions) || counted["JudgeItemsIncomplete"] != 0 {
				t.Errorf("counted = %v, want %d unreadable answers and a complete Item", counted, questions)
			}
		})
	}
}

func TestNoAnswerIsReused(t *testing.T) {
	w := newJudgeWorld(t)
	w.oneNearby()
	w.logs()
	w.logs()
	if got := len(w.model.asked()); got != 10 {
		t.Errorf("asked %d questions for two messages, want 10", got)
	}
}

func TestARecordSaysWhetherAQuestionOpenedAConnection(t *testing.T) {
	w := newJudgeWorld(t)
	w.oneNearby()
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		response, err := w.model.Do(request)
		if err != nil {
			t.Error(err)
			return
		}
		writer.Header().Set("Content-Type", "application/json")
		_, _ = io.Copy(writer, response.Body)
	}))
	server.EnableHTTP2 = true // as Bedrock does
	server.StartTLS()
	defer server.Close()
	config := w.model.config()
	config.BaseEndpoint, config.HTTPClient = aws.String(server.URL), server.Client()
	w.asks = judge.NewModel(config)
	check := func(when string, want bool) {
		t.Helper()
		counted := w.logs()
		if _, record := w.logged(); record["new_connection"] != want || counted["JudgeNewConnection"] != map[bool]float64{true: 1}[want] {
			t.Errorf("%s: new connection = %v, counted %v, want %v", when, record["new_connection"], counted["JudgeNewConnection"], want)
		}
	}
	check("the first Item", true)
	check("the next Item", false)
	server.CloseClientConnections()
	check("once the connection closed", true)
}

// clientFunc is an HTTP client for the model.
type clientFunc func(*http.Request) (*http.Response, error)

func (f clientFunc) Do(request *http.Request) (*http.Response, error) { return f(request) }

func TestAConnectionOnlyALaterQuestionOpenedCountsAsNew(t *testing.T) {
	w := newJudgeWorld(t)
	w.oneNearby()
	own := func(body []byte) bool {
		return bytes.Contains(body, []byte("You sort posts")) && bytes.Contains(body, []byte(`\nTitle: item\n`))
	}
	// The Item's own question, the first, takes the one open connection and
	// holds it until another question arrives, on a connection it had to open.
	firstArrived, otherArrived := make(chan struct{}, 2), make(chan struct{}, 10)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		if own(body) {
			firstArrived <- struct{}{}
			<-otherArrived
		} else {
			otherArrived <- struct{}{}
		}
		_, _ = io.Copy(writer, says("NEWS").Body)
	}))
	defer server.Close()
	client := server.Client()
	client.Transport.(*http.Transport).MaxIdleConnsPerHost = 1
	var firstReused bool
	config := w.model.config()
	config.BaseEndpoint = aws.String(server.URL)
	config.HTTPClient = clientFunc(func(request *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(request.Body)
		if err != nil {
			return nil, err
		}
		request.Body = io.NopCloser(bytes.NewReader(body))
		if own(body) {
			request = request.WithContext(httptrace.WithClientTrace(request.Context(), &httptrace.ClientTrace{
				GotConn: func(connection httptrace.GotConnInfo) { firstReused = connection.Reused },
			}))
		} else {
			<-firstArrived
			firstArrived <- struct{}{} // for the next question
		}
		return client.Do(request)
	})
	w.asks = judge.NewModel(config)
	w.logs()
	<-firstArrived
	for len(otherArrived) > 0 {
		<-otherArrived
	}
	counted := w.logs()
	if !firstReused {
		t.Fatal("the first question opened a connection, so this test checks nothing")
	}
	if _, record := w.logged(); record["new_connection"] != true || counted["JudgeNewConnection"] != 1 {
		t.Errorf("new connection = %v, counted %v, want one", record["new_connection"], counted["JudgeNewConnection"])
	}
}
