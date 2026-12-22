package rescore

import (
	"context"
	"errors"
	"fmt"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"math"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/score"
)

type fakeRepository struct {
	beforeWrite    func(*fakeRepository)
	writes         int
	model          domain.Model
	signals        []domain.Signal
	feeds          []domain.Feed
	items          []domain.Item
	recomputed     bool
	replacements   []domain.Item
	stories        []domain.Cluster
	storedStories  []domain.Cluster
	deletedStories []string
	clearedItems   []string
}

func (f *fakeRepository) Model(context.Context, string) (domain.Model, error) {
	if f.model.SK == "" {
		return domain.Model{}, score.ErrModelNotFound
	}
	return f.model, nil
}
func (f *fakeRepository) PutModelIfUnchanged(_ context.Context, model domain.Model, previous string) error {
	f.writes++
	if f.beforeWrite != nil {
		f.beforeWrite(f)
	}
	if previous != f.model.ComputedAt {
		return &types.ConditionalCheckFailedException{}
	}
	f.model = model
	return nil
}
func (f *fakeRepository) RecomputeModel(_ context.Context, userID, version, imageVersion string) (domain.Model, error) {
	f.recomputed = true
	f.model = score.BuildModel(userID, f.signals, nil, time.Date(2026, 8, 23, 9, 0, 0, 0, time.UTC), version, imageVersion)
	return f.model, nil
}
func (f *fakeRepository) Signals(context.Context, string) ([]domain.Signal, error) {
	return f.signals, nil
}
func (f *fakeRepository) Feeds(context.Context, string) ([]domain.Feed, error) {
	return f.feeds, nil
}
func (f *fakeRepository) LiveItems(context.Context, string) ([]domain.Item, error) {
	return append([]domain.Item(nil), f.items...), nil
}
func (*fakeRepository) LoadItemVectors(context.Context, string, []domain.Item) error { return nil }
func (f *fakeRepository) UpdateItemRankings(_ context.Context, items []domain.Item) error {
	f.replacements = append([]domain.Item(nil), items...)
	return nil
}
func (f *fakeRepository) Clusters(context.Context, string) ([]domain.Cluster, error) {
	return append([]domain.Cluster(nil), f.stories...), nil
}
func (f *fakeRepository) ReplaceCluster(_ context.Context, _, row domain.Cluster) (bool, error) {
	f.storedStories = append(f.storedStories, row)
	return true, nil
}
func (f *fakeRepository) DeleteCluster(_ context.Context, row domain.Cluster) (bool, error) {
	f.deletedStories = append(f.deletedStories, row.StoryID)
	return true, nil
}
func (f *fakeRepository) SetItemCluster(_ context.Context, item domain.Item, storyID string) (bool, error) {
	if storyID == "" {
		f.clearedItems = append(f.clearedItems, item.ItemID)
	}
	return true, nil
}

func TestGoldenRescoreUpdatesScoreSizeAndWhy(t *testing.T) {
	now := time.Date(2026, 8, 23, 9, 0, 0, 0, time.UTC)
	vector := score.EncodeVector([]float32{1, 0})
	signals := make([]domain.Signal, 10)
	for index := range signals {
		signals[index] = domain.Signal{
			ItemID: string(rune('a' + index)), Value: 1, Vector: vector, Title: "Liked story",
			FeedID: "feed", CreatedAt: domain.Timestamp(now), ModelVersion: "v",
		}
	}
	repository := &fakeRepository{
		model:   domain.Model{PK: "U#user", SK: "MODEL", Version: "v"},
		signals: signals,
		feeds:   []domain.Feed{{FeedID: "feed", Title: "Example Feed"}},
		items: []domain.Item{{
			PK: "U#user", SK: domain.ItemSK(now, "new"), ItemID: "new", FeedID: "feed", FeedTitle: "Example Feed",
			PublishedTS: domain.Timestamp(now), Vector: vector, Score: 0.1, Size: "S", TTL: now.Add(time.Hour).Unix(),
		}},
	}
	engine := Engine{Repository: repository, Version: "v", Now: func() time.Time { return now }}
	result, err := engine.RunUser(context.Background(), "user", true)
	if err != nil {
		t.Fatal(err)
	}
	if result.ItemsRescored != 1 || len(repository.replacements) != 1 {
		t.Fatalf("result = %#v, items = %#v", result, repository.replacements)
	}
	item := repository.replacements[0]
	if item.Score < 0.99 || item.Size != "L" || item.Why == nil || item.Why.Title != "Liked story" {
		t.Fatalf("rescored item = %#v", item)
	}
}

func TestRescoreUsesImageVectorsForScoreAndWhy(t *testing.T) {
	now := time.Date(2026, 8, 23, 9, 0, 0, 0, time.UTC)
	text := score.EncodeVector([]float32{0, 1})
	image := score.EncodeVector([]float32{1, 0})
	signals := make([]domain.Signal, 10)
	for index := range signals {
		signals[index] = domain.Signal{
			ItemID: string(rune('a' + index)), Value: 1, Vector: text, ImageVector: image,
			Title: "Kept photo", FeedID: "feed", CreatedAt: domain.Timestamp(now), ModelVersion: "text-v1", ImageModelVersion: "image-v1",
		}
	}
	repository := &fakeRepository{
		model:   domain.Model{PK: "U#user", SK: "MODEL", Version: "text-v1", ImageVersion: "image-v1"},
		signals: signals,
		items: []domain.Item{{
			PK: "U#user", SK: domain.ItemSK(now, "new"), ItemID: "new", FeedID: "feed",
			PublishedTS: domain.Timestamp(now), Vector: score.EncodeVector([]float32{1, 0}), ImageVector: image, ImageModelVersion: "image-v1", TTL: now.Add(time.Hour).Unix(),
		}},
	}
	result, err := (&Engine{Repository: repository, Version: "text-v1", ImageVersion: "image-v1", Now: func() time.Time { return now }}).RunUser(context.Background(), "user", true)
	if err != nil {
		t.Fatal(err)
	}
	if result.ItemsRescored != 1 || len(repository.replacements) != 1 {
		t.Fatalf("result = %#v, items = %#v", result, repository.replacements)
	}
	item := repository.replacements[0]
	wantScore := 0.82 + repository.model.FeedPrior["feed"]
	if math.Abs(item.Score-wantScore) > 0.000001 || item.Why == nil || !item.Why.Image || item.Why.Title != "Kept photo" {
		t.Fatalf("image-rescored item = %#v", item)
	}
}

func TestNightlyGuardrailHonoursRecentReplay(t *testing.T) {
	now := time.Date(2026, 8, 23, 9, 0, 0, 0, time.UTC)
	repository := &fakeRepository{model: domain.Model{
		PK: "U#user", SK: "MODEL", Version: "old", ReplayTS: domain.Timestamp(now.Add(-30 * time.Minute)),
	}}
	engine := Engine{Repository: repository, Version: "new", Now: func() time.Time { return now }}
	_, err := engine.RunUser(context.Background(), "user", false)
	if !errors.Is(err, ErrReplayActive) || repository.recomputed {
		t.Fatalf("guard result = %v, recomputed %v", err, repository.recomputed)
	}
	if _, err := engine.RunUser(context.Background(), "user", true); err != nil {
		t.Fatalf("on-demand rescore was blocked: %v", err)
	}
}

func TestRescoreSkipsMissingItemEmbedding(t *testing.T) {
	now := time.Date(2026, 8, 29, 9, 0, 0, 0, time.UTC)
	vector := score.EncodeVector([]float32{1, 0})
	repository := &fakeRepository{
		model: domain.Model{PK: "U#user", SK: "MODEL", Version: "v"},
		items: []domain.Item{
			{
				PK: "U#user", SK: domain.ItemSK(now, "missing"), ItemID: "missing", FeedID: "feed",
				PublishedTS: domain.Timestamp(now), TTL: now.Add(time.Hour).Unix(),
			},
			{
				PK: "U#user", SK: domain.ItemSK(now, "normal"), ItemID: "normal", FeedID: "feed",
				PublishedTS: domain.Timestamp(now), Vector: vector, TTL: now.Add(time.Hour).Unix(),
			},
		},
	}
	engine := Engine{Repository: repository, Version: "v", Now: func() time.Time { return now }}
	result, err := engine.RunUser(context.Background(), "user", false)
	if err != nil {
		t.Fatal(err)
	}
	if result.ItemsRescored != 1 || result.ItemsSkippedNoVector != 1 {
		t.Fatalf("result = %#v, want one rescored and one skipped", result)
	}
	if len(repository.replacements) != 1 || repository.replacements[0].ItemID != "normal" {
		t.Fatalf("ranked items = %#v, want only normal item", repository.replacements)
	}
}

func TestRescoreDerivesCutoffsFromFreshScoresBeforeBucketing(t *testing.T) {
	now := time.Date(2026, 8, 23, 9, 0, 0, 0, time.UTC)
	vector := score.EncodeVector([]float32{1, 0})
	signals := make([]domain.Signal, 10)
	items := make([]domain.Item, 10)
	for index := range signals {
		signals[index] = domain.Signal{
			ItemID: string(rune('a' + index)), Value: 1, Vector: vector, FeedID: "feed",
			CreatedAt: domain.Timestamp(now), ModelVersion: "v",
		}
		published := now.Add(-time.Duration(index) * time.Hour)
		items[index] = domain.Item{
			PK: "U#user", SK: domain.ItemSK(published, string(rune('k'+index))), ItemID: string(rune('k' + index)),
			FeedID: "feed", PublishedTS: domain.Timestamp(published), Vector: vector, Score: 99, Size: "L",
		}
	}
	repository := &fakeRepository{
		model: domain.Model{PK: "U#user", SK: "MODEL", Version: "v"}, signals: signals, items: items,
	}
	engine := Engine{Repository: repository, Version: "v", Now: func() time.Time { return now }}
	if _, err := engine.RunUser(context.Background(), "user", true); err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	fresh := make([]float64, len(repository.replacements))
	for index, item := range repository.replacements {
		fresh[index] = item.Score
		counts[item.Size]++
	}
	want := score.QuantileCutoffs(fresh)
	got := repository.model.SizeCutoffs
	if got == nil || math.Abs(got.P60-want.P60) > 1e-12 || math.Abs(got.P90-want.P90) > 1e-12 {
		t.Fatalf("stored cutoffs = %#v, want %#v from fresh scores", got, want)
	}
	if counts["S"] != 6 || counts["M"] != 3 || counts["L"] != 1 {
		t.Fatalf("bucket counts = %#v, want S=6 M=3 L=1", counts)
	}
}

func TestRescoreBuildsCutoffsForTagsWithAtLeastTenScoredItems(t *testing.T) {
	now := time.Date(2026, 8, 23, 9, 0, 0, 0, time.UTC)
	vector := score.EncodeVector([]float32{1, 0})
	items := make([]domain.Item, 12)
	for index := range items {
		feedID := "enough"
		if index >= 10 {
			feedID = "few"
		}
		published := now.Add(-time.Duration(index) * time.Hour)
		items[index] = domain.Item{
			PK: "U#user", SK: domain.ItemSK(published, fmt.Sprintf("item-%d", index)), ItemID: fmt.Sprintf("item-%d", index),
			FeedID: feedID, PublishedTS: domain.Timestamp(published), Vector: vector,
		}
	}
	repository := &fakeRepository{
		model: domain.Model{PK: "U#user", SK: "MODEL", Version: "v"},
		feeds: []domain.Feed{
			{FeedID: "enough", Tags: []string{"shared", "enough"}},
			{FeedID: "few", Tags: []string{"shared", "few"}},
		},
		items: items,
	}
	if _, err := (&Engine{Repository: repository, Version: "v", Now: func() time.Time { return now }}).RunUser(context.Background(), "user", true); err != nil {
		t.Fatal(err)
	}

	allScores := make([]float64, 0, len(repository.replacements))
	enoughScores := make([]float64, 0, 10)
	for _, item := range repository.replacements {
		allScores = append(allScores, item.Score)
		if item.FeedID == "enough" {
			enoughScores = append(enoughScores, item.Score)
		}
	}
	assertCutoffs := func(name string, got, want *domain.SizeCutoffs) {
		t.Helper()
		if got == nil || want == nil || math.Abs(got.P60-want.P60) > 1e-12 || math.Abs(got.P90-want.P90) > 1e-12 {
			t.Errorf("%s cutoffs = %#v, want %#v", name, got, want)
		}
	}
	assertCutoffs("global", repository.model.SizeCutoffs, score.QuantileCutoffs(allScores))
	assertCutoffs("shared", repository.model.TagSizeCutoffs["shared"], score.QuantileCutoffs(allScores))
	assertCutoffs("enough", repository.model.TagSizeCutoffs["enough"], score.QuantileCutoffs(enoughScores))
	if _, ok := repository.model.TagSizeCutoffs["few"]; ok {
		t.Fatalf("undersized tag cutoffs = %#v", repository.model.TagSizeCutoffs["few"])
	}
}

func TestCentroidDrift(t *testing.T) {
	unitX := score.EncodeVector([]float32{1, 0})
	tests := []struct {
		name    string
		old     []byte
		current []byte
		want    float64
	}{
		{name: "empty", old: nil, current: unitX, want: 0},
		{name: "identical", old: unitX, current: unitX, want: 0},
		{name: "orthogonal", old: unitX, current: score.EncodeVector([]float32{0, 1}), want: 1},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := centroidDrift(test.old, test.current); math.Abs(got-test.want) > 1e-12 {
				t.Fatalf("centroidDrift() = %v, want %v", got, test.want)
			}
		})
	}
}

func TestRescoreConsolidatesAndDeletesStories(t *testing.T) {
	now := time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC)
	vector := score.EncodeVector([]float32{1, 0})
	repository := &fakeRepository{
		model: domain.Model{PK: "U#user", SK: "MODEL", Version: "v"},
		items: []domain.Item{
			{ItemID: "a", StoryID: "keep", FeedID: "one", PublishedTS: domain.Timestamp(now), Vector: vector, TTL: now.Add(time.Hour).Unix()},
			{ItemID: "b", StoryID: "keep", FeedID: "two", PublishedTS: domain.Timestamp(now), Vector: vector, TTL: now.Add(2 * time.Hour).Unix()},
			{ItemID: "only", StoryID: "delete", FeedID: "one", PublishedTS: domain.Timestamp(now), Vector: vector, TTL: now.Add(time.Hour).Unix()},
		},
		stories: []domain.Cluster{
			{StoryID: "keep", MemberIDs: []string{"a", "expired", "b"}, CreatedAt: domain.Timestamp(now.Add(-time.Hour))},
			{StoryID: "delete", MemberIDs: []string{"only", "gone"}},
		},
	}
	result, err := (&Engine{Repository: repository, Version: "v", Now: func() time.Time { return now }}).RunUser(context.Background(), "user", true)
	if err != nil {
		t.Fatal(err)
	}
	if result.StoriesConsolidated != 1 || result.StoriesDeleted != 1 {
		t.Fatalf("result = %#v", result)
	}
	if len(repository.storedStories) != 1 || len(repository.storedStories[0].MemberIDs) != 2 || repository.storedStories[0].TTL != now.Add(2*time.Hour).Unix() {
		t.Fatalf("stored stories = %#v", repository.storedStories)
	}
	if len(repository.deletedStories) != 1 || repository.deletedStories[0] != "delete" || len(repository.clearedItems) != 1 || repository.clearedItems[0] != "only" {
		t.Fatalf("deleted = %#v, cleared = %#v", repository.deletedStories, repository.clearedItems)
	}
}

func TestRescoreSkipsBadTimestamp(t *testing.T) {
	now := time.Now().UTC()
	repository := &fakeRepository{items: []domain.Item{
		{ItemID: "bad", PublishedTS: "garbage", Vector: score.EncodeVector([]float32{1})},
		{ItemID: "good", PublishedTS: domain.Timestamp(now), Vector: score.EncodeVector([]float32{1})},
	}}
	result, err := (&Engine{Repository: repository, Version: "v"}).RunUser(context.Background(), "user", true)
	if err != nil || result.ItemsSkippedBadTimestamp != 1 || result.ItemsRescored != 1 || len(repository.replacements) != 1 || repository.replacements[0].ItemID != "good" {
		t.Fatalf("result = %#v, err = %v", result, err)
	}
}

func TestRescorePreservesConcurrentExplicitUpdate(t *testing.T) {
	for _, repeated := range []bool{false, true} {
		t.Run(fmt.Sprint(repeated), func(t *testing.T) {
			repository := &fakeRepository{feeds: []domain.Feed{{FeedID: "feed", Tags: []string{"tech"}}}}
			for i := 0; i < 10; i++ {
				repository.items = append(repository.items, domain.Item{ItemID: fmt.Sprint(i), FeedID: "feed", PublishedTS: domain.Timestamp(time.Now()), Vector: score.EncodeVector([]float32{1})})
			}
			repository.beforeWrite = func(f *fakeRepository) {
				if f.writes == 1 || repeated {
					f.model.ComputedAt = fmt.Sprint("concurrent-", f.writes)
					f.model.LikedCount = 42
					f.model.ReplayTS, f.model.ReplayVersion = "replay", "v"
				}
			}
			result, err := (&Engine{Repository: repository, Version: "v"}).RunUser(context.Background(), "user", true)
			if repository.writes != 2 {
				t.Fatalf("writes = %d", repository.writes)
			}
			if repeated {
				if err == nil {
					t.Fatal("expected conflict")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if result.Model.LikedCount != 42 || repository.model.SizeCutoffs == nil || repository.model.TagSizeCutoffs["tech"] == nil || repository.model.ReplayTS != "" || repository.model.ReplayVersion != "" || repository.model.ComputedAt == "concurrent-1" {
				t.Fatalf("model = %#v", repository.model)
			}
		})
	}
}
