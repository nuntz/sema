package main

import (
	"context"
	"encoding/json"
	"github.com/nuntz/sema/internal/domain"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestPatchCadencePinsAndAuto(t *testing.T) {
	for _, test := range []struct {
		body                string
		wantStatus, wantPin int
	}{
		{`{"fetch_interval_h":null}`, 200, 0},
		{`{"fetch_interval_h":3}`, 200, 3},
		{`{"fetch_interval_h":1}`, 200, 1},
		{`{"fetch_interval_h":5}`, 400, 24},
		{`{"fetch_interval_h":0}`, 400, 24},
		{`{"custom_title":"Retain my pin"}`, 200, 24},
	} {
		t.Run(test.body, func(t *testing.T) {
			feed := domain.Feed{PK: "U#user", SK: "F#feed", FeedID: "feed", Connector: domain.ConnectorRSS, FetchIntervalH: 24, HistoryStartedAt: domain.Timestamp(time.Now().Add(-8 * 24 * time.Hour))}
			db := &fakeAPIStore{feed: func(context.Context, string, string) (domain.Feed, error) { return feed, nil }}
			state := &fakeSnapshotStore{putFeed: func(_ context.Context, updated domain.Feed) error { feed = updated; return nil }}
			s := &server{store: db, snapshotStore: state}
			got := s.patchFeed(context.Background(), s.requestSnapshot("user"), "feed", test.body)
			if got.StatusCode != test.wantStatus || feed.FetchIntervalH != test.wantPin {
				t.Fatalf("response=%+v feed=%+v", got, feed)
			}
			if got.StatusCode == http.StatusOK {
				var public domain.Feed
				if err := json.Unmarshal([]byte(got.Body), &public); err != nil {
					t.Fatal(err)
				}
				if (public.CadencePin == nil) != (test.wantPin == 0) || public.EffectiveCadenceH != domain.FeedIntervalHours(feed) {
					t.Fatalf("public=%+v", public)
				}
			}
		})
	}
}

func TestFeedListExcludesLinkItemsAndExposesRefusals(t *testing.T) {
	since := domain.Timestamp(time.Now().Add(-25 * time.Hour))
	s := &server{store: &fakeAPIStore{}, snapshotStore: withFeeds([]domain.Feed{
		{FeedID: "mixed", EffectiveCadenceH: 6, RefusedSince: since, BodyOutcomes: strings.Repeat("0", 45) + strings.Repeat("1", 5), ItemCount: 60, ExtractionSample: 60, LinkItemCount: 50, ExtractionFailures: 2, ExtractionQualityTotal: 6},
		{FeedID: "links", ItemCount: 50, ExtractionSample: 50, LinkItemCount: 50},
	})}
	got := s.getFeeds(context.Background(), s.requestSnapshot("user"))
	var body struct {
		Feeds []domain.Feed `json:"feeds"`
	}
	if err := json.Unmarshal([]byte(got.Body), &body); err != nil || got.StatusCode != http.StatusOK {
		t.Fatalf("feeds = %d %s: %v", got.StatusCode, got.Body, err)
	}
	feeds := body.Feeds
	if len(feeds) != 2 || !feeds[0].LinkFeed || feeds[0].RefusedSince != since || feeds[0].Status != "broken" || feeds[0].CadencePin != nil || feeds[0].EffectiveCadenceH != 6 || feeds[0].ExtractionRate == nil || *feeds[0].ExtractionRate != 0.8 || feeds[1].ExtractionRate != nil {
		t.Fatalf("feeds=%+v", feeds)
	}
}

func TestPatchCadenceKeepsAYouTubeFeedOutOfTheNightly503s(t *testing.T) {
	// channel-13's daily slot is 02:00:17 UTC, whatever day the test runs.
	feed := domain.Feed{PK: "U#user", SK: "F#channel-13", FeedID: "channel-13", Connector: domain.ConnectorYouTube, FetchIntervalH: 1}
	s := &server{
		store:         &fakeAPIStore{feed: func(context.Context, string, string) (domain.Feed, error) { return feed, nil }},
		snapshotStore: &fakeSnapshotStore{putFeed: func(_ context.Context, saved domain.Feed) error { feed = saved; return nil }},
	}
	got := s.patchFeed(context.Background(), s.requestSnapshot("user"), "channel-13", `{"fetch_interval_h":24}`)
	if got.StatusCode != 200 {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	next, err := time.Parse(time.RFC3339Nano, feed.NextFetchAt)
	if err != nil {
		t.Fatal(err)
	}
	if clock := next.UTC().Format("15:04:05"); clock != "08:00:17" {
		t.Fatalf("next fetch = %s, want 08:00:17", next)
	}
}

func TestSubscribeCadenceDefaultsAndPins(t *testing.T) {
	for _, cadence := range []string{"", `,"fetch_interval_h":null`, `,"fetch_interval_h":6`, `,"fetch_interval_h":5`} {
		var saved domain.Feed
		state := &fakeSnapshotStore{putFeed: func(_ context.Context, feed domain.Feed) error { saved = feed; return nil }}
		s := &server{store: &fakeAPIStore{}, snapshotStore: state, queue: &apiQueue{}}
		got := s.addFeed(context.Background(), s.requestSnapshot("user"), `{"feed_url":"https://example.com/feed"`+cadence+`}`)
		if strings.Contains(cadence, ":5") {
			if got.StatusCode != 400 {
				t.Fatalf("invalid cadence=%+v", got)
			}
			continue
		}
		want := 0
		if strings.Contains(cadence, ":6") {
			want = 6
		}
		if got.StatusCode != 202 || saved.FetchIntervalH != want || saved.HistoryStartedAt == "" {
			t.Fatalf("response=%+v saved=%+v", got, saved)
		}
	}
}
