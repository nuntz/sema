package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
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
		{"a blank address", "  ", context.Background(), scriptedFetcher{status: http.StatusOK},
			"Enter the address of a site or feed.", "address_missing"},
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

// refusedConnection is the error a dial to a closed port returns.
func refusedConnection(t *testing.T) error {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	_, err = http.Get("http://" + address)
	if err == nil {
		t.Fatal("closed port answered")
	}
	return err
}

// untrustedCertificate is the error a request to a site whose certificate
// Sema doesn't trust returns.
func untrustedCertificate(t *testing.T) error {
	t.Helper()
	site := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	t.Cleanup(site.Close)
	_, err := http.Get(site.URL)
	if err == nil {
		t.Fatal("untrusted site answered")
	}
	return err
}

// DNS, TLS, a refused connection and a page that holds no feed each get a
// plain sentence and a stable kind; anything else a plain one too (#163).
func TestDiscoveryNetworkFailuresSayWhyInPlainWords(t *testing.T) {
	missingHost := fmt.Errorf("resolve nowhere.example: %w", &net.DNSError{Err: "no such host", Name: "nowhere.example", IsNotFound: true})
	cases := []struct {
		name, url string
		fetcher   scriptedFetcher
		want      string
		kind      string
	}{
		{"an unknown host", "https://nowhere.example", scriptedFetcher{err: missingHost},
			"Sema couldn't find that host.", "unknown_host"},
		{"an untrusted certificate", "https://self-signed.example", scriptedFetcher{err: untrustedCertificate(t)},
			"Sema couldn't make a secure connection to that address.", "insecure_connection"},
		{"a refused connection", "https://closed.example", scriptedFetcher{err: refusedConnection(t)},
			"Sema couldn't reach that address.", "unreachable"},
		{"a YouTube page that names no channel", "https://www.youtube.com/@nobody", scriptedFetcher{status: http.StatusOK},
			"That address didn't return a feed Sema can read.", "not_a_feed"},
		{"any other failure", "https://odd.example", scriptedFetcher{err: errors.New("stream error: stream ID 3; INTERNAL_ERROR")},
			"Sema couldn't read that address.", "discovery_failed"},
		{"an address with a password", "https://reader:secret@example.com/feed", scriptedFetcher{status: http.StatusOK},
			"Use an address without a username or password.", "address_has_credentials"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			server := &server{store: &fakeAPIStore{}, discover: discovery.New(test.fetcher, true)}
			body, _ := json.Marshal(map[string]string{"url": test.url})
			got := server.discoverFeeds(context.Background(), string(body))
			message, kind := discoveryFailure(t, got.StatusCode, got.Body)
			if message != test.want || kind != test.kind {
				t.Fatalf("error = %q, kind = %q; want %q, %q", message, kind, test.want, test.kind)
			}
		})
	}
}

// Add feed says truthfully why it refuses an address, a Tag or a title, each
// with a stable kind (#163).
func TestAddFeedRefusalsSayWhyInPlainWords(t *testing.T) {
	longTag := strings.Repeat("x", 33)
	eleven := make([]string, 11)
	for index := range eleven {
		eleven[index] = fmt.Sprintf("tag-%d", index)
	}
	elevenJSON, _ := json.Marshal(eleven)
	cases := []struct {
		name, body, want, kind string
	}{
		{"a username and password", `{"feed_url":"https://reader:secret@example.com/feed"}`,
			"Use an address without a username or password.", "address_has_credentials"},
		{"no site name", `{"feed_url":"https:///feed.xml"}`,
			"That address is missing its site name.", "address_missing_host"},
		{"a feed:// address", `{"feed_url":"feed://example.com/feed"}`,
			"Sema reads only web addresses (http or https).", "not_web_address"},
		{"a long Tag", `{"feed_url":"https://example.com/feed","tags":["` + longTag + `"]}`,
			"Keep a Tag to 32 characters.", "tag_too_long"},
		{"eleven Tags", `{"feed_url":"https://example.com/feed","tags":` + string(elevenJSON) + `}`,
			"A Feed carries up to 10 Tags.", "too_many_tags"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			saved := false
			state := &fakeSnapshotStore{putFeed: func(context.Context, domain.Feed) error { saved = true; return nil }}
			server := &server{store: &fakeAPIStore{}, snapshotStore: state, queue: &apiQueue{}}
			got := server.addFeed(context.Background(), server.requestSnapshot("user"), test.body)
			var payload struct {
				Error string `json:"error"`
				Kind  string `json:"kind"`
			}
			if err := json.Unmarshal([]byte(got.Body), &payload); err != nil {
				t.Fatal(err)
			}
			if got.StatusCode != http.StatusBadRequest || payload.Error != test.want || payload.Kind != test.kind {
				t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
			}
			if saved {
				t.Fatal("refused add saved a Feed")
			}
		})
	}
}

// A feed's own title over the limit is cut, not refused: the user never
// typed it.
func TestAddFeedCutsALongDiscoveredTitle(t *testing.T) {
	var saved domain.Feed
	state := &fakeSnapshotStore{putFeed: func(_ context.Context, feed domain.Feed) error { saved = feed; return nil }}
	server := &server{store: &fakeAPIStore{}, snapshotStore: state, queue: &apiQueue{}}
	body := `{"feed_url":"https://example.com/feed","title":"` + strings.Repeat("t", 250) + `"}`
	got := server.addFeed(context.Background(), server.requestSnapshot("user"), body)
	if got.StatusCode >= 300 {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	if saved.Title != strings.Repeat("t", 200) {
		t.Fatalf("title has %d characters", len(saved.Title))
	}
}
