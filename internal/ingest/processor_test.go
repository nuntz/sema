package ingest

import (
	"context"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/extract"
	"github.com/nuntz/sema/internal/httpx"
	"github.com/nuntz/sema/internal/media"
	"github.com/nuntz/sema/internal/score"
	"github.com/nuntz/sema/internal/store"
	storycluster "github.com/nuntz/sema/internal/story"
	"github.com/nuntz/sema/internal/vectorstore"
)

type fakeItemStore struct {
	feedErr      error
	resolveErr   error
	failures     []itemFailure
	resolved     []domain.Item
	putStory     *domain.Cluster
	addedStoryID string
	addedItemID  string
	mergedItems  []string
	item         domain.Item
	content      map[string][]byte
	contentReads []string
	overwritten  *domain.Item
}

type itemFailure struct {
	user, item string
	ttl        int64
}

type concurrentItemStore struct {
	fakeItemStore
	active atomic.Int32
	peak   atomic.Int32
	calls  atomic.Int32
}

func (s *concurrentItemStore) Feed(context.Context, string, string) (domain.Feed, error) {
	active := s.active.Add(1)
	defer s.active.Add(-1)
	s.calls.Add(1)
	for peak := s.peak.Load(); active > peak; peak = s.peak.Load() {
		if s.peak.CompareAndSwap(peak, active) {
			break
		}
	}
	// Keep calls overlapping so an unbounded batch exposes its concurrency.
	time.Sleep(20 * time.Millisecond)
	return domain.Feed{}, errors.New("feed unavailable")
}

func TestRunBoundsBatchConcurrency(t *testing.T) {
	repository := &concurrentItemStore{}
	h := &Processor{Store: repository}
	published := domain.Timestamp(time.Now().UTC())
	event := Batch{}
	for _, id := range []string{"one", "two", "three", "four", "five"} {
		event.Records = append(event.Records, Message{
			ID:   id,
			Body: `{"user":"user","feed_id":"feed","item_id":"` + id + `","title":"Title","published_ts":"` + published + `"}`,
		})
	}
	response, err := h.Run(context.Background(), event)
	if err != nil {
		t.Fatal(err)
	}
	if peak := repository.peak.Load(); peak < 1 || peak > 2 {
		t.Errorf("peak concurrency = %d, want between 1 and 2", peak)
	}
	if calls := repository.calls.Load(); calls != 5 {
		t.Errorf("processed records = %d, want 5", calls)
	}
	failures := map[string]bool{}
	for _, failure := range response.Failures {
		failures[failure.ID] = true
	}
	if len(response.Failures) != 5 {
		t.Errorf("failures = %#v, want 5", response.Failures)
	}
	for _, record := range event.Records {
		if !failures[record.ID] {
			t.Errorf("missing failure for %s", record.ID)
		}
	}
}

func (s *fakeItemStore) Content(_ context.Context, key string) ([]byte, string, error) {
	s.contentReads = append(s.contentReads, key)
	if body, ok := s.content[key]; ok {
		return append([]byte(nil), body...), "image/jpeg", nil
	}
	return nil, "", store.ErrNotFound
}
func (s *fakeItemStore) ContentExists(_ context.Context, key string) (bool, error) {
	_, ok := s.content[key]
	return ok, nil
}
func (*fakeItemStore) ContentURL(string) string { return "" }
func (s *fakeItemStore) Feed(context.Context, string, string) (domain.Feed, error) {
	return domain.Feed{}, s.feedErr
}
func (s *fakeItemStore) Item(context.Context, string, string) (domain.Item, error) {
	if s.item.ItemID != "" {
		return s.item, nil
	}
	return domain.Item{}, store.ErrNotFound
}
func (s *fakeItemStore) ItemByIdentity(ctx context.Context, userID, itemID string) (domain.Item, error) {
	return s.Item(ctx, userID, itemID)
}
func (s *fakeItemStore) OverwriteItem(_ context.Context, item domain.Item) error {
	s.overwritten = &item
	return nil
}
func (*fakeItemStore) PutContent(context.Context, string, string, []byte) error { return nil }
func (*fakeItemStore) PutItem(context.Context, domain.Item) (bool, error)       { return true, nil }
func (s *fakeItemStore) PutItemFailure(_ context.Context, user, item string, ttl int64) error {
	s.failures = append(s.failures, itemFailure{user: user, item: item, ttl: ttl})
	return nil
}
func (*fakeItemStore) Signals(context.Context, string) ([]domain.Signal, error) { return nil, nil }
func (s *fakeItemStore) ResolveItemIDsConsistent(context.Context, string, []string, map[string]bool) ([]domain.Item, error) {
	return append([]domain.Item(nil), s.resolved...), s.resolveErr
}
func (s *fakeItemStore) CreateCluster(_ context.Context, row domain.Cluster) (bool, error) {
	if s.putStory != nil {
		return false, nil
	}
	s.putStory = &row
	return true, nil
}
func (s *fakeItemStore) AddClusterMember(_ context.Context, _ string, storyID, itemID string, _ int64) (string, error) {
	s.addedStoryID, s.addedItemID = storyID, itemID
	if s.putStory != nil && s.putStory.StoryID == storyID {
		for _, member := range s.putStory.MemberIDs {
			if member == itemID {
				return storyID, nil
			}
		}
		s.putStory.MemberIDs = append(s.putStory.MemberIDs, itemID)
	}
	return storyID, nil
}
func (s *fakeItemStore) MergeMatches(_ context.Context, _, clusterID string, matches []domain.Item) (string, int, error) {
	for _, match := range matches {
		s.mergedItems = append(s.mergedItems, match.ItemID)
	}
	return clusterID, 0, nil
}

type stubSummarizer struct {
	value string
	err   error
}

type stubEmbedder struct{}

func (stubEmbedder) Embed(context.Context, string) ([]float32, error) {
	return []float32{1, 0}, nil
}

type countingTextEmbedder struct{ calls int }

func (s *countingTextEmbedder) Embed(context.Context, string) ([]float32, error) {
	s.calls++
	return []float32{1, 0}, nil
}

type stubImageEmbedder struct {
	vector []float32
	err    error
	images [][]byte
}

func (s *stubImageEmbedder) EmbedImage(_ context.Context, jpeg []byte) ([]float32, error) {
	s.images = append(s.images, append([]byte(nil), jpeg...))
	return append([]float32(nil), s.vector...), s.err
}

func (s *stubImageEmbedder) EmbedText(context.Context, string) ([]float32, error) {
	return nil, errors.New("unexpected text image embedding")
}

type stubVectorBatchStore struct {
	err     error
	calls   int
	records []vectorstore.Record
	matches []vectorstore.Match
}

func (s *stubVectorBatchStore) PutBatch(_ context.Context, records []vectorstore.Record) error {
	s.calls++
	s.records = append([]vectorstore.Record(nil), records...)
	return s.err
}

func (s *stubVectorBatchStore) Query(context.Context, string, []float32, int, int64) ([]vectorstore.Match, error) {
	return append([]vectorstore.Match(nil), s.matches...), nil
}

func TestAssignStoryPreservesMembersWithStaleFounder(t *testing.T) {
	now := time.Now().UTC()
	founder := domain.Item{PK: "U#user", SK: "I#founder", ItemID: "founder", PublishedTS: domain.Timestamp(now), TTL: now.Add(time.Hour).Unix()}
	// Simulate workers that both resolved the founder before either assigned
	// its story. Each sees the same stale snapshot, including on redelivery.
	repository := &fakeItemStore{resolved: []domain.Item{founder}}
	h := &Processor{
		Store: repository, Vectors: &stubVectorBatchStore{matches: []vectorstore.Match{{Key: "founder", Similarity: 90}}},
		StoryConfig: storycluster.Config{Threshold: 80, Window: 72 * time.Hour},
	}
	for index, id := range []string{"first", "second", "first"} {
		item := domain.Item{ItemID: id, PublishedTS: founder.PublishedTS, TTL: founder.TTL}
		metrics, err := h.assignCluster(context.Background(), "user", []float32{1, 0}, &item, false)
		if err != nil || item.StoryID != "founder" {
			t.Fatalf("assignment %s = %s, %v", id, item.StoryID, err)
		}
		metric := "StoryCreated"
		if index > 0 {
			metric = "StoryJoined"
		}
		if metrics[metric] != 1 {
			t.Fatalf("metrics = %v, want %s", metrics, metric)
		}
	}
	if got := strings.Join(repository.putStory.MemberIDs, ","); got != "founder,first,second" {
		t.Fatalf("members = %s", got)
	}
}

func TestAssignStoryCreatesAndJoins(t *testing.T) {
	now := time.Now().UTC()
	config := storycluster.Config{Threshold: 80, Window: 72 * time.Hour}
	newItem := domain.Item{ItemID: "new", FeedID: "new-feed", URL: "https://example.com/new", PublishedTS: domain.Timestamp(now), TTL: now.Add(time.Hour).Unix()}
	founder := domain.Item{PK: "U#user", SK: "I#founder", ItemID: "founder", FeedID: "old-feed", URL: "https://example.com/founder", PublishedTS: domain.Timestamp(now.Add(-time.Hour)), TTL: now.Add(2 * time.Hour).Unix()}
	repository := &fakeItemStore{resolved: []domain.Item{founder}}
	vectors := &stubVectorBatchStore{matches: []vectorstore.Match{{Key: "new", Similarity: 100}, {Key: "other-user", Similarity: 99}, {Key: "founder", Similarity: 82}}}
	h := &Processor{Store: repository, Vectors: vectors, StoryConfig: config}
	metrics, err := h.assignCluster(context.Background(), "user", []float32{1, 0}, &newItem, false)
	if err != nil {
		t.Fatal(err)
	}
	if newItem.StoryID != "founder" || repository.putStory == nil || repository.putStory.TTL != founder.TTL || !slices.Equal(repository.mergedItems, []string{"founder"}) || metrics["StoryCreated"] != 1 || metrics["StoryCandidates"] != 1 {
		t.Fatalf("item = %#v, story = %#v, metrics = %#v", newItem, repository.putStory, metrics)
	}

	joined := founder
	joined.StoryID = "existing-story"
	repository = &fakeItemStore{resolved: []domain.Item{joined}}
	newItem.StoryID = ""
	h.Store = repository
	metrics, err = h.assignCluster(context.Background(), "user", []float32{1, 0}, &newItem, false)
	if err != nil {
		t.Fatal(err)
	}
	if newItem.StoryID != "existing-story" || repository.addedStoryID != "existing-story" || repository.addedItemID != "new" || metrics["StoryJoined"] != 1 {
		t.Fatalf("join item = %#v, store = %#v, metrics = %#v", newItem, repository, metrics)
	}
}

type stubHTTP struct {
	url     string
	headers http.Header
}

func (s *stubHTTP) Get(_ context.Context, rawURL string, headers http.Header) (httpx.Response, error) {
	s.url = rawURL
	s.headers = headers.Clone()
	return httpx.Response{}, nil
}

func (s stubSummarizer) Summarize(context.Context, string, string) (string, error) {
	return s.value, s.err
}

func TestIngestSizeUsesStoredCutoffs(t *testing.T) {
	model := domain.Model{ExplicitCount: 10, SizeCutoffs: &domain.SizeCutoffs{P60: 0.6, P90: 0.8}}
	if got := Build(Work{}, domain.Item{}, domain.Item{Score: 0.5}, time.Now(), "2", model).Size; got != "S" {
		t.Fatalf("ingest size = %s, want stored-cutoff S", got)
	}
	if got := Build(Work{}, domain.Item{}, domain.Item{Score: 0.5}, time.Now(), "1", model).Size; got != "M" {
		t.Fatalf("legacy ingest size = %s, want fixed-threshold M", got)
	}
}

func TestPermanentMissingTitleWritesMarkerAndConsumesMessage(t *testing.T) {
	published := time.Now().UTC()
	repository := &fakeItemStore{}
	h := &Processor{Store: repository}
	body := `{"user":"user","feed_id":"feed","item_id":"item","published_ts":"` + domain.Timestamp(published) + `"}`

	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if len(repository.failures) != 1 {
		t.Fatalf("failure markers = %#v", repository.failures)
	}
	marker := repository.failures[0]
	if marker.user != "user" || marker.item != "item" || marker.ttl != published.Add(domain.Retention).Unix() {
		t.Fatalf("marker = %#v", marker)
	}
}

func TestTransientItemFailureStillRetries(t *testing.T) {
	repository := &fakeItemStore{feedErr: errors.New("dynamo unavailable")}
	h := &Processor{Store: repository}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(time.Now()) + `"}`

	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 1 || response.Failures[0].ID != "message" {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if len(repository.failures) != 0 {
		t.Fatalf("transient failure wrote markers: %#v", repository.failures)
	}
}

func TestRunBatchesVectorsAcrossWrittenItems(t *testing.T) {
	vectors := &stubVectorBatchStore{}
	h := &Processor{
		Store:          &fakeItemStore{},
		Media:          media.New(nil),
		Embedder:       stubEmbedder{},
		ScoringVersion: "1",
		Vectors:        vectors,
	}
	published := domain.Timestamp(time.Now().UTC())
	message := func(id string) Message {
		body := `{"user":"user","feed_id":"feed","item_id":"` + id + `","title":"Title","summary_raw":"Useful summary","published_ts":"` + published + `"}`
		return Message{ID: "message-" + id, Body: body}
	}

	response, err := h.Run(context.Background(), Batch{Records: []Message{message("one"), message("two")}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if vectors.calls != 1 || len(vectors.records) != 2 {
		t.Fatalf("vector batch calls = %d, records = %#v", vectors.calls, vectors.records)
	}
	items := map[string]bool{}
	for _, record := range vectors.records {
		items[record.Key] = true
	}
	if !items[vectorstore.Key("user", "one")] || !items[vectorstore.Key("user", "two")] {
		t.Fatalf("vector records = %#v", vectors.records)
	}
}

func TestStoryAssignmentFailureEmitsMetricAndConsumesMessage(t *testing.T) {
	repository := &fakeItemStore{resolveErr: errors.New("resolve item IDs")}
	emitted := []map[string]float64{}
	h := &Processor{
		Store: repository, Media: media.New(nil), Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{},
		Emit: func(metrics map[string]float64, _ map[string]string) {
			emitted = append(emitted, metrics)
		},
	}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","summary_raw":"Useful summary","published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`

	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	found := false
	for _, metrics := range emitted {
		if metrics["StoryAssignmentFailed"] == 1 {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("emitted metrics = %#v, want StoryAssignmentFailed = 1", emitted)
	}
}

func TestReprocessEmbedsStored768VariantAndBatchesImageVector(t *testing.T) {
	now := time.Now().UTC()
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Title", Summary: "Summary",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), MediaKey: "lead-1280.jpg",
		MediaVariants: []domain.MediaVariant{{Key: "lead-384.jpg", Width: 384}, {Key: "lead-768.jpg", Width: 768}, {Key: "lead-1280.jpg", Width: 1280}},
		Vector:        []byte("old-text"), TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing, content: map[string][]byte{"lead-1280.jpg": {1}, "lead-768.jpg": {7, 6, 8}}}
	images := &stubImageEmbedder{vector: []float32{3, 4}}
	textVectors, imageVectors := &stubVectorBatchStore{}, &stubVectorBatchStore{}
	h := &Processor{
		Store: repository, Embedder: stubEmbedder{}, ImageEmbedder: images, ImageModelVersion: "image-v1",
		ScoringVersion: "1", Vectors: textVectors, ImageVectors: imageVectors,
	}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","summary_raw":"Summary","published_ts":"` + domain.Timestamp(now) + `","reprocess":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if len(images.images) != 1 || string(images.images[0]) != string([]byte{7, 6, 8}) || len(repository.contentReads) != 1 || repository.contentReads[0] != "lead-768.jpg" {
		t.Fatalf("image calls = %#v, content reads = %#v", images.images, repository.contentReads)
	}
	if repository.overwritten == nil || repository.overwritten.ImageModelVersion != "image-v1" || len(repository.overwritten.ImageVector) == 0 {
		t.Fatalf("overwritten item = %#v", repository.overwritten)
	}
	if imageVectors.calls != 1 || len(imageVectors.records) != 1 || imageVectors.records[0].Key != vectorstore.Key("user", "item") {
		t.Fatalf("image vector batch = %#v", imageVectors)
	}
}

func TestImageEmbeddingFailureDoesNotFailItemAndPreservesReplayVector(t *testing.T) {
	now := time.Now().UTC()
	existingImage := []byte("existing-image-vector")
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Title", Summary: "Summary",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), MediaKey: "lead.jpg",
		MediaVariants: []domain.MediaVariant{{Key: "lead.jpg", Width: 768}}, Vector: []byte("old-text"),
		ImageVector: existingImage, ImageModelVersion: "image-v0", TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing, content: map[string][]byte{"lead.jpg": {7}}}
	images := &stubImageEmbedder{err: errors.New("Bedrock unavailable")}
	h := &Processor{
		Store: repository, Embedder: stubEmbedder{}, ImageEmbedder: images, ImageModelVersion: "image-v1",
		ScoringVersion: "1", Vectors: &stubVectorBatchStore{}, ImageVectors: &stubVectorBatchStore{},
	}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(now) + `","reprocess":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if repository.overwritten == nil || string(repository.overwritten.ImageVector) != string(existingImage) || repository.overwritten.ImageModelVersion != "image-v0" {
		t.Fatalf("replay image vector was not preserved: %#v", repository.overwritten)
	}
}

func TestCompatibleReplayPreservesTextVectorWithoutEmbedding(t *testing.T) {
	now := time.Now().UTC()
	textVector := []byte{0, 0, 128, 63, 0, 0, 0, 0}
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Title",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), Vector: textVector, ModelVersion: "text-v1", TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing}
	embedder := &countingTextEmbedder{}
	h := &Processor{Store: repository, Media: media.New(nil), Embedder: embedder, ModelVersion: "text-v1", ScoringVersion: "1", Vectors: &stubVectorBatchStore{}}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(now) + `","reprocess":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if embedder.calls != 0 || repository.overwritten == nil || string(repository.overwritten.Vector) != string(textVector) {
		t.Fatalf("replay embed calls = %d, item = %#v", embedder.calls, repository.overwritten)
	}
}

func TestForcedExtractRefreshesCompatibleTextVector(t *testing.T) {
	now := time.Now().UTC()
	oldVector := score.EncodeVector([]float32{0, 1})
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Title",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), Vector: oldVector, ModelVersion: "text-v1", TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing}
	embedder := &countingTextEmbedder{}
	h := &Processor{Store: repository, Media: media.New(nil), Embedder: embedder, ModelVersion: "text-v1", ScoringVersion: "1", Vectors: &stubVectorBatchStore{}}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(now) + `","reprocess":true,"force_extract":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if embedder.calls != 1 || repository.overwritten == nil || string(repository.overwritten.Vector) == string(oldVector) {
		t.Fatalf("replay embed calls = %d, item = %#v", embedder.calls, repository.overwritten)
	}
}

func TestCompatibleReplayReusesImageVectorAndBatchesRecord(t *testing.T) {
	now := time.Now().UTC()
	imageVector := score.EncodeVector([]float32{1, 0})
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Title",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), MediaKey: "lead.jpg",
		MediaVariants: []domain.MediaVariant{{Key: "lead.jpg", Width: 768}}, Vector: score.EncodeVector([]float32{0, 1}), ModelVersion: "text-v1",
		ImageVector: imageVector, ImageModelVersion: "image-v1", TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing, content: map[string][]byte{"lead.jpg": {7}}}
	images := &stubImageEmbedder{vector: []float32{0, 1}}
	imageVectors := &stubVectorBatchStore{}
	h := &Processor{
		Store: repository, Embedder: stubEmbedder{}, ModelVersion: "text-v1", ImageEmbedder: images, ImageModelVersion: "image-v1",
		ScoringVersion: "1", Vectors: &stubVectorBatchStore{}, ImageVectors: imageVectors,
	}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(now) + `","reprocess":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if len(images.images) != 0 {
		t.Fatalf("image embed calls = %d, want 0", len(images.images))
	}
	if repository.overwritten == nil || string(repository.overwritten.ImageVector) != string(imageVector) || repository.overwritten.ImageModelVersion != "image-v1" {
		t.Fatalf("overwritten item = %#v", repository.overwritten)
	}
	if imageVectors.calls != 1 || len(imageVectors.records) != 1 || imageVectors.records[0].Key != vectorstore.Key("user", "item") {
		t.Fatalf("image vector batch = %#v", imageVectors)
	}
}

func TestIncompatibleReplayRefreshesImageVector(t *testing.T) {
	now := time.Now().UTC()
	oldVector := score.EncodeVector([]float32{1, 0})
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Title",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), MediaKey: "lead.jpg",
		MediaVariants: []domain.MediaVariant{{Key: "lead.jpg", Width: 768}}, Vector: score.EncodeVector([]float32{0, 1}), ModelVersion: "text-v1",
		ImageVector: oldVector, ImageModelVersion: "image-v0", TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing, content: map[string][]byte{"lead.jpg": {7}}}
	images := &stubImageEmbedder{vector: []float32{0, 1}}
	imageVectors := &stubVectorBatchStore{}
	h := &Processor{
		Store: repository, Embedder: stubEmbedder{}, ModelVersion: "text-v1", ImageEmbedder: images, ImageModelVersion: "image-v1",
		ScoringVersion: "1", Vectors: &stubVectorBatchStore{}, ImageVectors: imageVectors,
	}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(now) + `","reprocess":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if len(images.images) != 1 || string(images.images[0]) != string([]byte{7}) {
		t.Fatalf("image embed calls = %#v", images.images)
	}
	if repository.overwritten == nil || repository.overwritten.ImageModelVersion != "image-v1" || string(repository.overwritten.ImageVector) == string(oldVector) {
		t.Fatalf("overwritten item = %#v", repository.overwritten)
	}
	if imageVectors.calls != 1 || len(imageVectors.records) != 1 {
		t.Fatalf("image vector batch = %#v", imageVectors)
	}
}

func TestForcedExtractClearsImageVectorWhenLeadDisappears(t *testing.T) {
	now := time.Now().UTC()
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Title",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), MediaKey: "old-lead.jpg",
		MediaVariants: []domain.MediaVariant{{Key: "old-lead.jpg", Width: 768}}, Vector: score.EncodeVector([]float32{0, 1}), ModelVersion: "text-v1",
		ImageVector: score.EncodeVector([]float32{1, 0}), ImageModelVersion: "image-v1", TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing}
	images := &stubImageEmbedder{vector: []float32{0, 1}}
	imageVectors := &stubVectorBatchStore{}
	h := &Processor{
		Store: repository, Media: media.New(nil), Embedder: stubEmbedder{}, ModelVersion: "text-v1", ImageEmbedder: images, ImageModelVersion: "image-v1",
		ScoringVersion: "1", Vectors: &stubVectorBatchStore{}, ImageVectors: imageVectors,
	}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(now) + `","reprocess":true,"force_extract":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if len(images.images) != 0 {
		t.Fatalf("image embed calls = %d, want 0", len(images.images))
	}
	if repository.overwritten == nil || repository.overwritten.MediaKey != "" || len(repository.overwritten.ImageVector) != 0 || repository.overwritten.ImageModelVersion != "" {
		t.Fatalf("overwritten item = %#v", repository.overwritten)
	}
	if imageVectors.calls != 0 || len(imageVectors.records) != 0 {
		t.Fatalf("image vector batch = %#v", imageVectors)
	}
}

func TestVideoNeverEmbedsOrBatchesImageVector(t *testing.T) {
	now := time.Now().UTC()
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "video"), ItemID: "video", FeedID: "feed", Title: "Video",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), MediaKey: "thumbnail.jpg", MediaType: "video",
		Vector: []byte("old-text"), ImageVector: []byte("must-clear"), ImageModelVersion: "image-v1", TTL: now.Add(time.Hour).Unix(),
	}
	repository := &fakeItemStore{item: existing, content: map[string][]byte{"thumbnail.jpg": {1}}}
	images := &stubImageEmbedder{vector: []float32{1, 0}}
	imageVectors := &stubVectorBatchStore{}
	h := &Processor{
		Store: repository, Embedder: stubEmbedder{}, ImageEmbedder: images, ImageModelVersion: "image-v1",
		ScoringVersion: "1", Vectors: &stubVectorBatchStore{}, ImageVectors: imageVectors,
	}
	body := `{"user":"user","feed_id":"feed","item_id":"video","title":"Video","media_type":"video","published_ts":"` + domain.Timestamp(now) + `","reprocess":true}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if len(images.images) != 0 || imageVectors.calls != 0 || repository.overwritten == nil || len(repository.overwritten.ImageVector) != 0 {
		t.Fatalf("video image channel = calls %d, batch %d, item %#v", len(images.images), imageVectors.calls, repository.overwritten)
	}
}

func TestSelectedImageVariantKey(t *testing.T) {
	tests := []struct {
		name     string
		variants []domain.MediaVariant
		fallback string
		want     string
	}{
		{name: "largest within limit", variants: []domain.MediaVariant{{Key: "1280", Width: 1280}, {Key: "384", Width: 384}, {Key: "768", Width: 768}}, want: "768"},
		{name: "smallest fallback", variants: []domain.MediaVariant{{Key: "1280", Width: 1280}, {Key: "900", Width: 900}}, want: "900"},
		{name: "manifest absent", fallback: "lead", want: "lead"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := selectedImageVariantKey(test.variants, test.fallback); got != test.want {
				t.Fatalf("selected key = %q, want %q", got, test.want)
			}
		})
	}
}

func TestFailureMetricsCarryOnlyFeedIDDimension(t *testing.T) {
	type event struct {
		metrics    map[string]float64
		dimensions map[string]string
	}
	events := []event{}
	emitItemMetrics(map[string]float64{"ItemsWritten": 1, "BodyImageFailed": 2}, "feed", false, false, false, func(metrics map[string]float64, dimensions map[string]string) {
		events = append(events, event{metrics: metrics, dimensions: dimensions})
	})
	if len(events) != 2 || events[0].dimensions != nil || events[0].metrics["ItemsWritten"] != 1 || events[0].metrics["BodyImageFailed"] != 0 {
		t.Fatalf("base metric event = %#v", events)
	}
	failure := events[1]
	if failure.metrics["ExtractionFailed"] != 1 || failure.metrics["MediaFailed"] != 1 || failure.metrics["BodyImageFailed"] != 2 {
		t.Fatalf("failure metrics = %#v", failure.metrics)
	}
	if len(failure.dimensions) != 1 || failure.dimensions["FeedID"] != "feed" {
		t.Fatalf("failure dimensions = %#v", failure.dimensions)
	}
}

func TestArticleContentDecision(t *testing.T) {
	shortCommentary := `<p>` + strings.Repeat("feed-commentary ", 45) + `<a href="/foo">source</a></p>`
	longCommentary := `<p>` + strings.Repeat("feed-commentary ", 220) + `</p>`
	shortAggregator := `<p>Article URL: https://linked.example/story Comments URL: https://news.ycombinator.com/item?id=1 ` + strings.Repeat("x", 40) + `</p>`
	redditContent := `<table><tr><td><img src="https://preview.redd.it/post.jpeg"></td><td><p>reddit-feed-body</p></td></tr></table>`
	linkedPage := []byte(`<html><head><title>Linked article</title></head><body><article><h1>Linked article</h1><p>` + strings.Repeat("linked-page ", 120) + `</p></article></body></html>`)
	tests := []struct {
		name       string
		raw        string
		itemURL    string
		siteURL    string
		wantText   string
		wantLink   string
		rejectText string
		pageHTML   []byte
	}{
		{name: "Daring Fireball commentary", raw: shortCommentary, itemURL: "https://corporate.walmart.com/story", siteURL: "https://daringfireball.net/", wantText: "feed-commentary", wantLink: `href="https://daringfireball.net/foo"`, rejectText: "linked-page"},
		{name: "Hacker News boilerplate", raw: shortAggregator, itemURL: "https://linked.example/story", siteURL: "https://news.ycombinator.com/", wantText: "linked-page", rejectText: "Article URL"},
		{name: "Show HN author writeup", raw: longCommentary, itemURL: "https://project.example/", siteURL: "https://news.ycombinator.com/", wantText: "feed-commentary", rejectText: "linked-page"},
		{name: "same-site short teaser", raw: shortCommentary, itemURL: "https://example.com/story", siteURL: "https://www.example.com/", wantText: "linked-page", rejectText: "feed-commentary"},
		{name: "same-site substantial content", raw: longCommentary, itemURL: "https://example.com/story", siteURL: "https://example.com/", wantText: "feed-commentary", rejectText: "linked-page"},
		{name: "blocked same-site page falls back to feed content", raw: redditContent, itemURL: "https://www.reddit.com/comments/one", siteURL: "https://www.reddit.com/", wantText: "reddit-feed-body", pageHTML: []byte(`<html><head><title>Reddit</title></head><body></body></html>`)},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			pageURL, _ := url.Parse(test.itemURL)
			pageHTML := test.pageHTML
			if pageHTML == nil {
				pageHTML = linkedPage
			}
			article, err := ArticleExtractor{}.Extract(ExtractionInput{RawContent: test.raw, ItemURL: test.itemURL, SiteURL: test.siteURL, PageURL: pageURL, PageHTML: pageHTML})
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(article.Text, test.wantText) || (test.rejectText != "" && strings.Contains(article.Text, test.rejectText)) {
				t.Fatalf("article text = %q", article.Text)
			}
			if test.wantLink != "" && !strings.Contains(article.HTML, test.wantLink) {
				t.Fatalf("article HTML does not contain %q: %s", test.wantLink, article.HTML)
			}
		})
	}
}

func TestRedditContentURLsAvoidThreadScraping(t *testing.T) {
	thread := "https://www.reddit.com/r/example/comments/one/title/"
	external := "https://example.com/story"
	for _, test := range []struct {
		name, postType, external, wantContent, wantFetch string
	}{
		{"legacy", "", "", thread, thread},
		{"text", "text", "", thread, ""},
		{"image", "image", "https://i.redd.it/one.jpg", thread, ""},
		{"gallery", "gallery", "https://www.reddit.com/gallery/one", thread, ""},
		{"video", "video", "https://v.redd.it/one", thread, ""},
		{"link", "link", external, external, external},
	} {
		t.Run(test.name, func(t *testing.T) {
			content, fetch := itemContentURLs(domain.ItemMessage{URL: thread, ExternalURL: test.external, PostType: test.postType})
			if content != test.wantContent || fetch != test.wantFetch {
				t.Fatalf("content, fetch = %q, %q", content, fetch)
			}
		})
	}
}

func TestReplayOfKeptRedditGalleryWithoutStoredImagesUsesStoredContent(t *testing.T) {
	now := time.Now().UTC()
	thread := "https://www.reddit.com/r/vancouver/comments/1w1q9k6/evening_vibes_in_vancouver/"
	existing := domain.Item{
		PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", FeedID: "feed", Title: "Evening vibes in Vancouver",
		Connector: domain.ConnectorReddit, ExternalURL: "https://www.reddit.com/gallery/1w1q9k6", PostType: "gallery",
		PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), TTL: now.Add(time.Hour).Unix(), ArchiveSK: "A#kept",
	}
	// The removal backfill deleted the Feed; the Kept live row still replays.
	repository := &fakeItemStore{item: existing, feedErr: store.ErrNotFound}
	client := &stubHTTP{}
	h := &Processor{Store: repository, HTTP: client, Media: media.New(nil), Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{}}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Evening vibes in Vancouver","url":"` + thread + `","post_type":"gallery","content_raw":"<p>stored-gallery-caption</p>","published_ts":"` + domain.Timestamp(now) + `","reprocess":true}`

	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "message", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("run = %#v, %v", response, err)
	}
	if client.url != "" {
		t.Fatalf("replay requested %q", client.url)
	}
	if repository.overwritten == nil || repository.overwritten.PostType != "gallery" || !repository.overwritten.HasBody {
		t.Fatalf("overwritten item = %#v", repository.overwritten)
	}
}

func TestRedditSelftextPreservesStoredFormatting(t *testing.T) {
	thread := "https://www.reddit.com/r/example/comments/one/title/"
	pageURL, _ := url.Parse(thread)
	raw := `<p>Opening paragraph with an <a href="https://example.com/reference">inline link</a>.</p><ul><li>First point</li><li>Second point</li></ul><blockquote><p>Quoted text</p></blockquote>`
	article, err := ArticleExtractor{}.Extract(ExtractionInput{RawContent: raw, ItemURL: thread, SiteURL: "https://www.reddit.com/r/example/", PageURL: pageURL})
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{"<p>", "<ul>", "<li>", "<blockquote>", `href="https://example.com/reference"`} {
		if !strings.Contains(article.HTML, expected) {
			t.Fatalf("sanitized selftext does not contain %q: %s", expected, article.HTML)
		}
	}
}

func TestChooseSummaryGenerationAndFailureFallback(t *testing.T) {
	article := extract.Result{
		Text:           "A first factual paragraph about the subject. A second paragraph adds detail.",
		FirstParagraph: "A first factual paragraph about the subject.", Quality: 0.8,
	}
	h := &Processor{Summarizer: stubSummarizer{value: "A generated first sentence. A generated second sentence."}}
	got, source, metrics := h.chooseSummary(context.Background(), "Title", "Read more…", article, false)
	if got == "" || source != domain.SummarySourceGenerated || metrics["SummariesGenerated"] != 1 {
		t.Fatalf("generated summary = %q, %q, %#v", got, source, metrics)
	}
	h.Summarizer = stubSummarizer{err: errors.New("offline")}
	got, source, metrics = h.chooseSummary(context.Background(), "Title", "Read more…", article, false)
	if got != article.FirstParagraph || source != domain.SummarySourceBody || metrics["SummaryFallbackError"] != 1 {
		t.Fatalf("fallback summary = %q, %q, %#v", got, source, metrics)
	}
}

func TestChooseSummaryKeepsCleanRedditExcerpt(t *testing.T) {
	h := &Processor{Summarizer: stubSummarizer{value: "must not be used"}}
	excerpt := "A cleaned subreddit excerpt with the submitter and link boilerplate removed."
	got, source, metrics := h.chooseSummary(context.Background(), "Post title", excerpt, extract.Result{}, false)
	if got != excerpt || source != domain.SummarySourceFeed || len(metrics) != 0 {
		t.Fatalf("summary = %q, source = %q, metrics = %#v", got, source, metrics)
	}
}

func TestChooseSummaryReportsMissingBody(t *testing.T) {
	h := &Processor{Summarizer: stubSummarizer{value: "must not be used"}}
	got, source, metrics := h.chooseSummary(context.Background(), "Title", "", extract.Result{}, false)
	if got != "" || source != domain.SummarySourceBody || metrics["SummaryFallbackNoBody"] != 1 || metrics["SummaryFallbackLowQuality"] != 0 {
		t.Fatalf("summary = %q, source = %q, metrics = %#v", got, source, metrics)
	}
}

func TestChooseSummaryReportsLowQualityBody(t *testing.T) {
	h := &Processor{Summarizer: stubSummarizer{value: "must not be used"}}
	article := extract.Result{Text: "A low-quality article body.", FirstParagraph: "A low-quality article body.", Quality: 0.2}
	got, source, metrics := h.chooseSummary(context.Background(), "Title", "", article, false)
	if got != article.FirstParagraph || source != domain.SummarySourceBody || metrics["SummaryFallbackLowQuality"] != 1 || metrics["SummaryFallbackNoBody"] != 0 {
		t.Fatalf("summary = %q, source = %q, metrics = %#v", got, source, metrics)
	}
}

func TestForcedSummaryReplayStillKeepsHealthyFeedSummaries(t *testing.T) {
	if forceSummaryGeneration(false, domain.SummarySourceFeed) {
		t.Fatal("healthy feed summary was forced through generation")
	}
	for _, source := range []string{domain.SummarySourceGenerated, domain.SummarySourceBody} {
		if !forceSummaryGeneration(false, source) {
			t.Fatalf("summary source %q was not regenerated", source)
		}
	}
	if !forceSummaryGeneration(true, domain.SummarySourceFeed) {
		t.Fatal("always-generate feed did not force generation")
	}
}

func TestVectorFailureRetriesStoredEmbeddings(t *testing.T) {
	for _, imageFailure := range []bool{false, true} {
		repository := &fakeItemStore{item: domain.Item{PK: "U#user", ItemID: "item", Vector: score.EncodeVector([]float32{1, 0}), ImageVector: score.EncodeVector([]float32{0, 1}), ArchiveSK: "A#saved"}}
		text, image := &stubVectorBatchStore{}, &stubVectorBatchStore{}
		failed := text
		if imageFailure {
			failed = image
		}
		failed.err = errors.New("temporary outage")
		h := &Processor{Store: repository, Vectors: text, ImageVectors: image}
		event := Batch{Records: []Message{{ID: "retry", Body: `{"user":"user","item_id":"item","published_ts":"` + domain.Timestamp(time.Now()) + `"}`}}}
		response, err := h.Run(context.Background(), event)
		if err != nil || len(response.Failures) != 1 || response.Failures[0].ID != "retry" {
			t.Fatalf("failure = %#v, %v", response, err)
		}
		failed.err = nil
		response, err = h.Run(context.Background(), event)
		if err != nil || len(response.Failures) != 0 {
			t.Fatalf("retry = %#v, %v", response, err)
		}
		if len(text.records) != 1 || len(image.records) != 1 || text.records[0].Kind != vectorstore.KindArchive || text.calls != 2 || image.calls != 2 {
			t.Fatal("stored vectors were not retried")
		}
	}
}

type dedupRaceStore struct {
	fakeItemStore
	reads int
}

func (s *dedupRaceStore) ItemByIdentity(context.Context, string, string) (domain.Item, error) {
	s.reads++
	if s.reads == 1 {
		return domain.Item{}, store.ErrNotFound
	}
	return s.item, nil
}
func (s *dedupRaceStore) PutItem(context.Context, domain.Item) (bool, error) { return false, nil }
func TestDedupRaceStillIndexesWinningStoredVectors(t *testing.T) {
	repository := &dedupRaceStore{fakeItemStore: fakeItemStore{item: domain.Item{PK: "U#user", ItemID: "item", Vector: score.EncodeVector([]float32{0, 1}), ArchiveSK: "A#saved"}}}
	vectors := &stubVectorBatchStore{}
	h := &Processor{Store: repository, Media: media.New(nil), Embedder: stubEmbedder{}, Vectors: vectors, ScoringVersion: "1"}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","summary_raw":"Summary","published_ts":"` + domain.Timestamp(time.Now()) + `"}`
	response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "dedup", Body: body}}})
	if err != nil || len(response.Failures) != 0 {
		t.Fatalf("%#v %v", response, err)
	}
	if len(vectors.records) != 1 || vectors.records[0].Data[1] != 1 || vectors.records[0].Kind != vectorstore.KindArchive {
		t.Fatal(vectors.records)
	}
}

type ingestionLookupStore struct {
	fakeItemStore
	lookupErr    error
	overwriteErr error
	dedup        bool
}

func (s *ingestionLookupStore) Item(context.Context, string, string) (domain.Item, error) {
	return domain.Item{}, errors.New("legacy item lookup must not run during ingestion")
}
func (s *ingestionLookupStore) ItemByIdentity(context.Context, string, string) (domain.Item, error) {
	if s.lookupErr != nil {
		return domain.Item{}, s.lookupErr
	}
	return domain.Item{}, store.ErrNotFound
}
func (s *ingestionLookupStore) PutItem(context.Context, domain.Item) (bool, error) {
	return !s.dedup, nil
}

func TestIngestionUsesPointReadsAndAcknowledgesTerminalDedupe(t *testing.T) {
	for _, test := range []struct {
		name      string
		dedup     bool
		lookupErr error
		failed    bool
	}{
		{name: "fresh"},
		{name: "failure marker", dedup: true},
		{name: "lookup unavailable", lookupErr: errors.New("throttled"), failed: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			repository := &ingestionLookupStore{dedup: test.dedup, lookupErr: test.lookupErr}
			vectors := &stubVectorBatchStore{}
			h := &Processor{Store: repository, Media: media.New(nil), Embedder: stubEmbedder{}, Vectors: vectors, ScoringVersion: "1"}
			response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "item", Body: `{"user":"user","item_id":"item","feed_id":"feed","title":"Title","summary_raw":"Summary","published_ts":"` + domain.Timestamp(time.Now()) + `"}`}}})
			if err != nil || (len(response.Failures) > 0) != test.failed {
				t.Fatalf("%#v %v", response, err)
			}
			expected := 1
			if test.dedup || test.failed {
				expected = 0
			}
			if vectors.calls != expected {
				t.Fatalf("index calls=%d", vectors.calls)
			}
		})
	}
}

type disappearingReplayStore struct {
	fakeItemStore
	overwriteErr error
}

func (s *disappearingReplayStore) OverwriteItem(context.Context, domain.Item) error {
	return s.overwriteErr
}

func TestReplayAcknowledgesMissingRowsButRetriesWriteFailures(t *testing.T) {
	for _, test := range []struct {
		name     string
		absent   bool
		writeErr error
		failed   bool
	}{
		{name: "gone before read", absent: true},
		{name: "gone before update", writeErr: store.ErrNotFound},
		{name: "write unavailable", writeErr: errors.New("throttled"), failed: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			now := time.Now()
			repository := &disappearingReplayStore{overwriteErr: test.writeErr}
			if !test.absent {
				repository.item = domain.Item{PK: "U#user", SK: domain.ItemSK(now, "item"), ItemID: "item", Title: "Title", Vector: score.EncodeVector([]float32{1, 0}), TTL: now.Add(time.Hour).Unix()}
			}
			vectors := &stubVectorBatchStore{}
			h := &Processor{Store: repository, Media: media.New(nil), Embedder: stubEmbedder{}, Vectors: vectors, ScoringVersion: "1"}
			response, err := h.Run(context.Background(), Batch{Records: []Message{{ID: "item", Body: `{"user":"user","item_id":"item","feed_id":"feed","reprocess":true,"published_ts":"` + domain.Timestamp(now) + `"}`}}})
			if err != nil || (len(response.Failures) > 0) != test.failed || vectors.calls != 0 {
				t.Fatalf("%#v %v index calls=%d", response, err, vectors.calls)
			}
		})
	}
}

type deadlineItemStore struct {
	fakeItemStore
	t *testing.T
}

func (s *deadlineItemStore) ItemByIdentity(ctx context.Context, _, itemID string) (domain.Item, error) {
	deadline, ok := ctx.Deadline()
	if !ok || time.Until(deadline) > itemTimeout {
		s.t.Error("item lookup has no bounded deadline")
	}
	if itemID == "slow" {
		<-ctx.Done()
		return domain.Item{}, ctx.Err()
	}
	return domain.Item{ItemID: itemID}, nil
}

func TestItemDeadlineReportsOnlyExpiredMessage(t *testing.T) {
	var deadlineEvents atomic.Int32
	h := &Processor{Store: &deadlineItemStore{t: t}, Emit: func(metrics map[string]float64, fields map[string]string) {
		if metrics["ItemDeadlineExceeded"] == 1 {
			deadlineEvents.Add(1)
			if fields["feed_id"] != "feed" || fields["item_id"] != "slow" {
				t.Errorf("deadline attribution = %#v", fields)
			}
		}
	}}
	body := func(id string) string {
		return `{"user":"user","feed_id":"feed","item_id":"` + id + `","published_ts":"` + domain.Timestamp(time.Now()) + `"}`
	}
	// Exercise an actual per-item timer without waiting for the production budget.
	if _, err := h.processWithinDeadline(context.Background(), body("slow"), time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("per-item timeout = %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	response, err := h.Run(ctx, Batch{Records: []Message{
		{ID: "slow-message", Body: body("slow")},
		{ID: "healthy-message", Body: body("healthy")},
	}})
	if err != nil || len(response.Failures) != 1 || response.Failures[0].ID != "slow-message" {
		t.Fatalf("batch response = %#v, error %v", response, err)
	}
	if deadlineEvents.Load() != 2 {
		t.Fatalf("deadline events = %d, want 2", deadlineEvents.Load())
	}
}

func TestProcessDropsItemFromDeletedFeed(t *testing.T) {
	repository := &fakeItemStore{feedErr: store.ErrNotFound}
	h := &Processor{Store: repository}
	body := `{"user":"user","feed_id":"removed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(time.Now()) + `"}`
	records, err := h.process(context.Background(), body)
	if err != nil || records != nil {
		t.Fatalf("records = %#v, err = %v", records, err)
	}
}

// blockingMedia stands in for publishers that never answer: every fetch waits
// for its context to expire.
type blockingMedia struct {
	leadCalls, bodyCalls atomic.Int32
}

func (m *blockingMedia) wait(ctx context.Context) error {
	<-ctx.Done()
	return ctx.Err()
}
func (m *blockingMedia) FetchLead(ctx context.Context, _ []string) (media.Lead, error) {
	m.leadCalls.Add(1)
	return media.Lead{}, m.wait(ctx)
}
func (m *blockingMedia) FetchVideoLead(ctx context.Context, _ []string) (media.Lead, error) {
	return media.Lead{}, m.wait(ctx)
}
func (m *blockingMedia) FetchEmbed(ctx context.Context, _ string) (media.Image, error) {
	return media.Image{}, m.wait(ctx)
}
func (m *blockingMedia) FetchBodyImage(ctx context.Context, _ string) (media.Image, error) {
	m.bodyCalls.Add(1)
	return media.Image{}, m.wait(ctx)
}

type recordingItemStore struct {
	fakeItemStore
	contentKeys []string
	items       []domain.Item
}

func (s *recordingItemStore) PutContent(_ context.Context, key, _ string, _ []byte) error {
	s.contentKeys = append(s.contentKeys, key)
	return nil
}
func (s *recordingItemStore) PutItem(_ context.Context, item domain.Item) (bool, error) {
	s.items = append(s.items, item)
	return true, nil
}

func TestExhaustedMediaBudgetStillPersistsItem(t *testing.T) {
	repository := &recordingItemStore{}
	processor := &blockingMedia{}
	h := &Processor{Store: repository, Media: processor, Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{}}
	raw := `<p>A first factual paragraph about the subject that runs long enough to count as an article body.</p>` +
		`<img src="https://publisher.example/lead.jpg"><p>A second paragraph adds more detail for the extractor.</p>`
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","content_raw":` + strconv.Quote(raw) +
		`,"published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`
	// Leave the lead stage a sliver beyond the reserve so it blocks, then
	// expect body images to be skipped and the item to be written anyway.
	spare := 200 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), completionReserve+spare)
	defer cancel()
	started := time.Now()
	vectors, err := h.process(ctx, body)
	elapsed := time.Since(started)
	if err != nil || vectors == nil {
		t.Fatalf("process = %#v, %v", vectors, err)
	}
	if elapsed > spare+2*time.Second {
		t.Fatalf("media stages ran %v past their budget", elapsed)
	}
	if processor.leadCalls.Load() != 1 || processor.bodyCalls.Load() != 0 {
		t.Fatalf("lead calls = %d, body image calls = %d", processor.leadCalls.Load(), processor.bodyCalls.Load())
	}
	if len(repository.items) != 1 || !repository.items[0].HasBody || repository.items[0].MediaKey != "" {
		t.Fatalf("written items = %#v", repository.items)
	}
	if !slices.Contains(repository.contentKeys, store.BodyKey("user", "item")) {
		t.Fatalf("body was not stored: %v", repository.contentKeys)
	}
}

// readyMedia returns a lead immediately; uploads are where time goes.
type readyMedia struct{ blockingMedia }

func (*readyMedia) FetchLead(context.Context, []string) (media.Lead, error) {
	image := media.Image{Bytes: []byte("jpeg"), ContentType: "image/jpeg", Extension: ".jpg", Width: 1280, Height: 720}
	return media.Lead{Image: image, Variants: []media.Image{image}}, nil
}

// blockingUploadStore stalls media uploads until their context expires while
// every other write succeeds.
type blockingUploadStore struct {
	recordingItemStore
	mediaUploads atomic.Int32
}

func (s *blockingUploadStore) PutContent(ctx context.Context, key, contentType string, body []byte) error {
	if strings.HasPrefix(key, "media/") {
		s.mediaUploads.Add(1)
		<-ctx.Done()
		return ctx.Err()
	}
	return s.recordingItemStore.PutContent(ctx, key, contentType, body)
}

func TestSlowLeadUploadYieldsToCompletionReserve(t *testing.T) {
	repository := &blockingUploadStore{}
	h := &Processor{Store: repository, Media: &readyMedia{}, Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{}}
	raw := `<p>A first factual paragraph about the subject that runs long enough to count as an article body.</p>` +
		`<img src="https://publisher.example/lead.jpg"><p>A second paragraph adds more detail for the extractor.</p>`
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","content_raw":` + strconv.Quote(raw) +
		`,"published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`
	spare := 200 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), completionReserve+spare)
	defer cancel()
	started := time.Now()
	vectors, err := h.process(ctx, body)
	elapsed := time.Since(started)
	if err != nil || vectors == nil {
		t.Fatalf("process = %#v, %v", vectors, err)
	}
	if elapsed > spare+2*time.Second {
		t.Fatalf("lead upload ran %v past its budget", elapsed)
	}
	if repository.mediaUploads.Load() == 0 {
		t.Fatal("lead upload was never attempted")
	}
	if len(repository.items) != 1 || !repository.items[0].HasBody || repository.items[0].MediaKey != "" || len(repository.items[0].MediaVariants) != 0 {
		t.Fatalf("written items = %#v", repository.items)
	}
	if !slices.Contains(repository.contentKeys, store.BodyKey("user", "item")) {
		t.Fatalf("body was not stored: %v", repository.contentKeys)
	}
}

type linkItemStore struct {
	recordingItemStore
	feed domain.Feed
}

func (s *linkItemStore) Feed(context.Context, string, string) (domain.Feed, error) {
	return s.feed, nil
}
func (s *linkItemStore) PutItem(ctx context.Context, item domain.Item) (bool, error) {
	s.feed.ItemCount++
	if !item.HasBody {
		if item.LinkItem {
			s.feed.LinkItemCount++
		} else if item.MediaType != "video" {
			s.feed.ExtractionFailures++
		}
	}
	if item.RecordBodyOutcome {
		s.feed.BodyOutcomes = domain.AppendBodyOutcome(s.feed.BodyOutcomes, item.HasBody)
	}
	return s.recordingItemStore.PutItem(ctx, item)
}

type failedLeadMedia struct{ blockingMedia }

func (*failedLeadMedia) FetchLead(context.Context, []string) (media.Lead, error) {
	return media.Lead{}, errors.New("image unavailable")
}

func TestLinkItemAccountingAndRollingFeedHistory(t *testing.T) {
	for _, test := range []struct {
		name, connector, url, history string
		flag, hasBody, wantLink       bool
	}{
		{name: "reddit image", connector: domain.ConnectorReddit, flag: true, wantLink: true},
		{name: "reddit link", connector: domain.ConnectorReddit, history: strings.Repeat("0", 50)},
		{name: "bluesky post", url: "https://bsky.app/profile/user/rss", flag: true, wantLink: true},
		{name: "bluesky external link", url: "https://bsky.app/profile/user/rss", history: strings.Repeat("0", 50)},
		{name: "rss link feed", history: strings.Repeat("0", 45) + strings.Repeat("1", 5), wantLink: true},
		{name: "rss too young", history: strings.Repeat("0", 49)},
		{name: "rss recovered", history: strings.Repeat("0", 44) + strings.Repeat("1", 6)},
		{name: "link item with body", flag: true, hasBody: true, wantLink: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			repository := &linkItemStore{feed: domain.Feed{Connector: test.connector, URL: test.url, BodyOutcomes: test.history}}
			totals := map[string]float64{}
			h := &Processor{Store: repository, Media: &failedLeadMedia{}, Embedder: stubEmbedder{}, ScoringVersion: "1",
				Extraction: extractionStage(func(ExtractionInput) (extract.Result, error) {
					if test.hasBody {
						return extract.Result{HTML: "<p>Article body</p>", Text: "Article body", Quality: 0.9}, nil
					}
					return extract.Result{}, nil
				}),
				Emit: func(metrics map[string]float64, _ map[string]string) {
					for k, v := range metrics {
						totals[k] += v
					}
				},
			}
			body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","link_item":` + strconv.FormatBool(test.flag) + `,"enclosure_urls":[{"url":"https://example.com/image.jpg","type":"image/jpeg"}],"published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`
			if _, err := h.process(context.Background(), body); err != nil {
				t.Fatal(err)
			}
			if len(repository.items) != 1 || repository.items[0].LinkItem != test.wantLink {
				t.Fatalf("items=%+v", repository.items)
			}
			missingLink := test.wantLink && !test.hasBody
			if (totals["LinkItems"] == 1) != missingLink || (repository.feed.LinkItemCount == 1) != missingLink || (totals["ExtractionFailed"] == 1) != (!test.wantLink && !test.hasBody) || repository.feed.ItemCount != 1 || totals["MediaFailed"] != 1 {
				t.Fatalf("feed=%+v metrics=%v", repository.feed, totals)
			}
		})
	}
	// Successful bodies roll a Link Feed out of the class; the next no-body item fails extraction again.
	repository := &linkItemStore{feed: domain.Feed{BodyOutcomes: strings.Repeat("0", 50)}}
	h := &Processor{Store: repository, Media: media.New(nil), Embedder: stubEmbedder{}, ScoringVersion: "1", Extraction: extractionStage(func(ExtractionInput) (extract.Result, error) {
		return extract.Result{HTML: "<p>Recovered article</p>", Text: "Recovered article", Quality: 0.9}, nil
	})}
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`
	for range 6 {
		if _, err := h.process(context.Background(), body); err != nil {
			t.Fatal(err)
		}
	}
	if domain.IsLinkFeed(repository.feed) {
		t.Fatal("feed did not leave Link Feed class")
	}
	h.Extraction = extractionStage(func(ExtractionInput) (extract.Result, error) { return extract.Result{}, nil })
	if _, err := h.process(context.Background(), body); err != nil {
		t.Fatal(err)
	}
	if repository.feed.ExtractionFailures != 1 || repository.feed.LinkItemCount != 0 {
		t.Fatalf("recovered feed=%+v", repository.feed)
	}
}

type privacyMedia struct {
	readyMedia
	fail       bool
	embedCalls int
}

func (m *privacyMedia) FetchVideoLead(ctx context.Context, urls []string) (media.Lead, error) {
	return m.FetchLead(ctx, urls)
}
func (m *privacyMedia) FetchEmbed(_ context.Context, source string) (media.Image, error) {
	m.embedCalls++
	if m.fail {
		return media.Image{}, errors.New("thumbnail unavailable")
	}
	return media.Image{Bytes: []byte("cached thumbnail"), ContentType: "image/jpeg", Extension: ".jpg"}, nil
}

type privacyStore struct {
	recordingItemStore
	bodies []string
}

func (s *privacyStore) ContentURL(key string) string { return "/media/" + key }
func (s *privacyStore) PutContent(_ context.Context, key, contentType string, body []byte) error {
	if strings.HasPrefix(contentType, "text/html") {
		s.bodies = append(s.bodies, string(body))
	}
	s.contentKeys = append(s.contentKeys, key)
	return nil
}

func TestStoredYouTubeCardsOnlyUseCachedThumbnails(t *testing.T) {
	for _, failure := range []bool{false, true} {
		t.Run(strconv.FormatBool(failure), func(t *testing.T) {
			repository := &privacyStore{}
			resolver := &privacyMedia{fail: failure}
			h := &Processor{Store: repository, Media: resolver, Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{}}
			raw := `<p>` + strings.Repeat("This article explains a useful video in detail. ", 40) + `</p><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>`
			message := `{"user":"user","feed_id":"feed","item_id":"privacy","title":"Article","content_raw":` + strconv.Quote(raw) + `,"published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`
			if _, err := h.process(context.Background(), message); err != nil {
				t.Fatal(err)
			}
			if resolver.embedCalls != 1 || len(repository.bodies) != 1 {
				t.Fatalf("embed calls=%d bodies=%v", resolver.embedCalls, repository.bodies)
			}
			body := repository.bodies[0]
			if strings.Contains(body, "ytimg.com") || strings.Contains(body, "data-thumbnail-url") {
				t.Fatalf("remote thumbnail survived: %s", body)
			}
			if !strings.Contains(body, `class="media-card"`) {
				t.Fatalf("missing card: %s", body)
			}
			if failure && strings.Contains(body, "<img") {
				t.Fatalf("failed thumbnail survived: %s", body)
			}
			if !failure && (!strings.Contains(body, `src="/media/`) || !strings.Contains(body, `referrerpolicy="no-referrer"`)) {
				t.Fatalf("cached thumbnail missing: %s", body)
			}
		})
	}
}

// vimeoTransport answers as Vimeo does: oEmbed names a 295-pixel thumbnail
// unless the request asks for a width, and never one wider than widest.
type vimeoTransport struct {
	widest  int
	queries []string // as sent, still escaped
}

func (v *vimeoTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	recorder := httptest.NewRecorder()
	size, isThumbnail := strings.CutPrefix(request.URL.Path, "/video/98765-")
	switch {
	case request.URL.Host == "vimeo.com" && request.URL.Path == "/api/oembed.json":
		v.queries = append(v.queries, request.URL.RawQuery)
		query, err := url.ParseQuery(request.URL.RawQuery)
		if err != nil {
			return nil, err
		}
		width := 295
		if query.Has("width") {
			if width, err = strconv.Atoi(query.Get("width")); err != nil {
				return nil, err
			}
		}
		fmt.Fprintf(recorder, `{"thumbnail_url":"https://i.vimeocdn.com/video/98765-%d"}`, min(width, v.widest))
	case request.URL.Host == "i.vimeocdn.com" && isThumbnail:
		width, err := strconv.Atoi(size)
		if err != nil {
			return nil, err
		}
		recorder.Header().Set("Content-Type", "image/jpeg")
		if err := jpeg.Encode(recorder, image.NewRGBA(image.Rect(0, 0, width, width*9/16)), nil); err != nil {
			return nil, err
		}
	default:
		recorder.WriteHeader(http.StatusNotFound)
	}
	response := recorder.Result()
	response.Request = request
	return response, nil
}

// processVimeoEmbed ingests an Item whose body embeds a Vimeo video and returns
// what was stored and the metrics emitted.
func processVimeoEmbed(t *testing.T, vimeo *vimeoTransport) (*privacyStore, map[string]float64) {
	t.Helper()
	repository := &privacyStore{}
	totals := map[string]float64{}
	client := httpx.New(time.Second, media.MaxDownloadBytes).WithTransport(vimeo)
	h := &Processor{Store: repository, HTTP: client, Media: media.New(client), Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{},
		Emit: func(metrics map[string]float64, _ map[string]string) {
			for name, value := range metrics {
				totals[name] += value
			}
		},
	}
	raw := `<p>` + strings.Repeat("This article explains a useful video in detail. ", 40) + `</p><iframe src="https://player.vimeo.com/video/98765"></iframe>`
	message := `{"user":"user","feed_id":"feed","item_id":"item","title":"Article","content_raw":` + strconv.Quote(raw) + `,"published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`
	if _, err := h.process(context.Background(), message); err != nil {
		t.Fatal(err)
	}
	if len(repository.items) != 1 || !repository.items[0].HasBody || len(repository.bodies) != 1 || !strings.Contains(repository.bodies[0], `data-provider="Vimeo"`) {
		t.Fatalf("items = %#v, bodies = %v", repository.items, repository.bodies)
	}
	return repository, totals
}

func TestVimeoCardStoresAThumbnailLargeEnoughToShow(t *testing.T) {
	vimeo := &vimeoTransport{widest: 1920}
	repository, metrics := processVimeoEmbed(t, vimeo)
	if len(vimeo.queries) != 1 {
		t.Fatalf("oEmbed queries = %q, want one", vimeo.queries)
	}
	query, err := url.ParseQuery(vimeo.queries[0])
	want := url.Values{"url": {"https://vimeo.com/98765"}, "width": {"1280"}}
	if err != nil || !reflect.DeepEqual(query, want) {
		t.Errorf("oEmbed query = %v, %v, want %v", query, err, want)
	}
	// This URL parses the same unescaped, so check the escaping on its own.
	if !strings.Contains(vimeo.queries[0], "url=https%3A%2F%2Fvimeo.com%2F98765") {
		t.Errorf("oEmbed query %q does not escape the video's URL", vimeo.queries[0])
	}
	if key := store.EmbedMediaKey("user", "item", 0); !slices.Contains(repository.contentKeys, key) {
		t.Errorf("thumbnail %q was not stored: %v", key, repository.contentKeys)
	}
	if !strings.Contains(repository.bodies[0], `<img src="/media/`) || metrics["EmbedMediaSucceeded"] != 1 || metrics["EmbedMediaFailed"] != 0 {
		t.Errorf("metrics = %v, body = %s", metrics, repository.bodies[0])
	}
}

func TestVimeoCardStaysCompactWhenTheThumbnailIsStillTooSmall(t *testing.T) {
	var logs strings.Builder
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	defer slog.SetDefault(previous)
	repository, metrics := processVimeoEmbed(t, &vimeoTransport{widest: 299})
	if strings.Contains(repository.bodies[0], "<img") || metrics["EmbedMediaSucceeded"] != 0 || metrics["EmbedMediaFailed"] != 1 {
		t.Errorf("metrics = %v, body = %s", metrics, repository.bodies[0])
	}
	if !strings.Contains(logs.String(), `"msg":"embed thumbnail failed"`) || !strings.Contains(logs.String(), "image width 299 is below 300 pixels") {
		t.Errorf("logs = %s", logs.String())
	}
}

func TestVideoItemNeverStoresBody(t *testing.T) {
	repository := &privacyStore{}
	resolver := &privacyMedia{}
	h := &Processor{Store: repository, Media: resolver, Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{}, Extraction: extractionStage(func(ExtractionInput) (extract.Result, error) {
		t.Fatal("video item must not extract a body")
		return extract.Result{}, nil
	})}
	message := `{"user":"user","feed_id":"feed","item_id":"video","title":"Video","video_id":"dQw4w9WgXcQ","url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","content_raw":"<p>Video description</p>","published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`
	if _, err := h.process(context.Background(), message); err != nil {
		t.Fatal(err)
	}
	if len(repository.bodies) != 0 || resolver.embedCalls != 0 || len(repository.items) != 1 || repository.items[0].BodyKey != "" {
		t.Fatalf("unexpected body: %+v", repository)
	}
}

// sourcedMedia returns a lead that remembers the origin URL it came from.
type sourcedMedia struct{ blockingMedia }

func (*sourcedMedia) FetchLead(context.Context, []string) (media.Lead, error) {
	image := media.Image{Bytes: []byte("jpeg"), ContentType: "image/jpeg", Extension: ".jpg", SourceURL: "https://publisher.example/lead.jpg", Width: 1280, Height: 720}
	return media.Lead{Image: image, Variants: []media.Image{image}}, nil
}

func TestProcessStoresTheLeadImageOriginURL(t *testing.T) {
	repository := &recordingItemStore{}
	h := &Processor{Store: repository, Media: &sourcedMedia{}, Embedder: stubEmbedder{}, ScoringVersion: "1", Vectors: &stubVectorBatchStore{}}
	raw := `<p>A first factual paragraph about the subject that runs long enough to count as an article body.</p>`
	body := `{"user":"user","feed_id":"feed","item_id":"item","title":"Title","content_raw":` + strconv.Quote(raw) +
		`,"published_ts":"` + domain.Timestamp(time.Now().UTC()) + `"}`

	if _, err := h.process(context.Background(), body); err != nil {
		t.Fatal(err)
	}
	if len(repository.items) != 1 || repository.items[0].MediaSourceURL != "https://publisher.example/lead.jpg" {
		t.Fatalf("written items = %#v", repository.items)
	}
}
