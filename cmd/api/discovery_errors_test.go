package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/discovery"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/httpx"
)

// scriptedFetcher answers every request with the same response or error.
type scriptedFetcher struct {
	status int
	err    error
}

func (f scriptedFetcher) Get(ctx context.Context, _ string, _ http.Header) (httpx.Response, error) {
	if f.err != nil {
		return httpx.Response{}, f.err
	}
	if err := ctx.Err(); err != nil {
		return httpx.Response{}, err
	}
	return httpx.Response{StatusCode: f.status}, nil
}

// clientTimeout is the error net/http returns when a client's own timeout
// passes before the site answers, as httpx's per-request timeout does.
func clientTimeout(t *testing.T) error {
	t.Helper()
	release := make(chan struct{})
	site := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	t.Cleanup(site.Close)
	t.Cleanup(func() { close(release) })
	_, err := (&http.Client{Timeout: 10 * time.Millisecond}).Get(site.URL)
	if err == nil {
		t.Fatal("slow site answered")
	}
	return err
}

func discoveryFailure(t *testing.T, got int, body string) (string, string) {
	t.Helper()
	var payload struct {
		Error string `json:"error"`
		Kind  string `json:"kind"`
	}
	if err := json.Unmarshal([]byte(body), &payload); err != nil {
		t.Fatalf("body = %s: %v", body, err)
	}
	if got != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, body = %s", got, body)
	}
	return payload.Error, payload.Kind
}

// A failed discovery says why in plain words, with a stable kind, rather than
// the Go error that caused it (#163).
func TestDiscoveryFailuresSayWhyInPlainWords(t *testing.T) {
	expired, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	cases := []struct {
		name, url string
		ctx       context.Context
		fetcher   scriptedFetcher
		want      string
		kind      string
	}{
		{"404", "https://example.com/missing", context.Background(), scriptedFetcher{status: http.StatusNotFound},
			"That address answered 404 Not Found.", "http_status"},
		{"410 on a YouTube channel", "https://www.youtube.com/@gone", context.Background(), scriptedFetcher{status: http.StatusGone},
			"That address answered 410 Gone.", "http_status"},
		{"ftp", "ftp://example.com/feed", context.Background(), scriptedFetcher{status: http.StatusOK},
			"Sema reads only web addresses (http or https).", "not_web_address"},
		{"a request that times out", "https://slow.example", context.Background(), scriptedFetcher{err: clientTimeout(t)},
			"The site didn't answer within 4 seconds.", "timeout"},
		{"discovery that runs out of time", "https://slow.example", expired, scriptedFetcher{status: http.StatusOK},
			"The site didn't answer within 14 seconds.", "timeout"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			server := &server{store: &fakeAPIStore{}, discover: discovery.New(test.fetcher, true)}
			body, _ := json.Marshal(map[string]string{"url": test.url})
			got := server.discoverFeeds(test.ctx, string(body))
			message, kind := discoveryFailure(t, got.StatusCode, got.Body)
			if message != test.want || kind != test.kind {
				t.Fatalf("error = %q, kind = %q; want %q, %q", message, kind, test.want, test.kind)
			}
		})
	}
}

// A status code with no reason phrase is named by its code alone, and a
// discovery the caller gave up on is not reported as the site timing out.
func TestDiscoveryFailureNamesAnUnknownStatusAndIgnoresACancel(t *testing.T) {
	unknown := &server{store: &fakeAPIStore{}, discover: discovery.New(scriptedFetcher{status: 520}, true)}
	got := unknown.discoverFeeds(context.Background(), `{"url":"https://example.com"}`)
	message, kind := discoveryFailure(t, got.StatusCode, got.Body)
	if message != "That address answered 520." || kind != "http_status" {
		t.Fatalf("error = %q, kind = %q", message, kind)
	}

	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	steady := &server{store: &fakeAPIStore{}, discover: discovery.New(scriptedFetcher{status: http.StatusOK}, true)}
	got = steady.discoverFeeds(canceled, `{"url":"https://example.com"}`)
	message, kind = discoveryFailure(t, got.StatusCode, got.Body)
	if kind == "timeout" || strings.Contains(message, "seconds") {
		t.Fatalf("a canceled discovery reads as a timeout: %q, %q", message, kind)
	}
}

// Entering a feed address directly that isn't a web address is refused in
// the same plain words as discovery (#163).
func TestAddFeedRefusesANonWebAddressInPlainWords(t *testing.T) {
	saved := false
	state := &fakeSnapshotStore{putFeed: func(context.Context, domain.Feed) error { saved = true; return nil }}
	server := &server{store: &fakeAPIStore{}, snapshotStore: state, queue: &apiQueue{}}
	got := server.addFeed(context.Background(), server.requestSnapshot("user"), `{"feed_url":"ftp://example.com/feed"}`)
	var payload struct {
		Error string `json:"error"`
		Kind  string `json:"kind"`
	}
	if err := json.Unmarshal([]byte(got.Body), &payload); err != nil {
		t.Fatal(err)
	}
	if got.StatusCode != http.StatusBadRequest || payload.Error != "Sema reads only web addresses (http or https)." || payload.Kind != "not_web_address" {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	if saved {
		t.Fatal("refused add saved a Feed")
	}
}
