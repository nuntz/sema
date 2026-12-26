package main

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nuntz/sema/internal/domain"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(request *http.Request) (*http.Response, error) { return f(request) }

// processSlowFeed runs the worker, on a fake clock, for a Feed whose site takes
// delay to answer. It returns the saved Feed, the Items queued and how long the
// worker took.
func processSlowFeed(t *testing.T, delay time.Duration) (domain.Feed, []domain.ItemMessage, time.Duration) {
	t.Helper()
	started := time.Now()
	body := `<rss version="2.0"><channel><title>Slow</title><item><guid>one</guid><title>One</title>` +
		`<link>https://slow.example/one</link><pubDate>` + started.UTC().Format(time.RFC1123Z) + `</pubDate></item></channel></rss>`
	site := transportFunc(func(request *http.Request) (*http.Response, error) {
		select {
		case <-time.After(delay):
		case <-request.Context().Done():
			return nil, request.Context().Err()
		}
		return &http.Response{
			StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/rss+xml"}},
			Body: io.NopCloser(strings.NewReader(body)), Request: request,
		}, nil
	})
	repository := &fakeFeedStore{feed: domain.Feed{PK: "U#user", SK: "F#feed", FeedID: "feed", URL: "https://slow.example/feed"}}
	queue := &fakeItemsQueue{}
	h := &handler{store: repository, queue: queue, connectors: registeredConnectors(newFeedClient().WithTransport(site))}
	if err := h.process(context.Background(), `{"user":"user","feed_id":"feed"}`); err != nil {
		t.Fatal(err)
	}
	if len(repository.putFeeds) != 1 {
		t.Fatalf("Feed saved %d times, want once", len(repository.putFeeds))
	}
	return repository.putFeeds[0], queue.messages, time.Since(started)
}

func TestAFeedThatAnswersAfterTwentySecondsIsFetched(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		feed, items, _ := processSlowFeed(t, 20*time.Second)
		if feed.ErrorCount != 0 || feed.LastError != "" || len(items) != 1 {
			t.Fatalf("errors = %d (%q), Items queued = %d, want a clean fetch of 1 Item", feed.ErrorCount, feed.LastError, len(items))
		}
	})
}

func TestAFeedThatNeverAnswersBacksOffAfterTwentyFiveSeconds(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		feed, items, took := processSlowFeed(t, time.Hour)
		if feed.ErrorCount != 1 || feed.LastError == "" || len(items) != 0 {
			t.Fatalf("errors = %d (%q), Items queued = %d, want one failed fetch", feed.ErrorCount, feed.LastError, len(items))
		}
		if took != 25*time.Second {
			t.Fatalf("gave up after %v, want 25s", took)
		}
	})
}
