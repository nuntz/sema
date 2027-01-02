package feedstatus

import (
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/connector"
	"github.com/nuntz/sema/internal/domain"
)

func TestRefusalHonorsRetryAfter(t *testing.T) {
	started := time.Date(2026, 8, 23, 14, 20, 0, 0, time.UTC)
	feed := domain.Feed{PK: "U#user", FeedID: "feed", ErrorCount: 1}
	headers := make(http.Header)
	headers.Set("Retry-After", "120")

	next, rateLimited := nextFetchAfterError(feed, started, &connector.HTTPStatusError{StatusCode: http.StatusTooManyRequests, Header: headers})
	want := started.Add(2 * time.Minute)
	if !rateLimited || next != want || next.Before(started.Add(2*time.Minute)) {
		t.Fatalf("next = %s, rate limited = %v, want %s", next, rateLimited, want)
	}
}

func TestRateLimitAcceptsHTTPDateAndFallsBackWhenInvalid(t *testing.T) {
	started := time.Date(2026, 8, 23, 14, 20, 0, 0, time.UTC)
	feed := domain.Feed{PK: "U#user", FeedID: "feed", ErrorCount: 4}
	jitter := domain.StableOffset(ScheduleKey(feed), refusalJitterWindow)

	headers := make(http.Header)
	headers.Set("Retry-After", started.Add(7*time.Minute).Format(http.TimeFormat))
	next, rateLimited := nextFetchAfterError(feed, started, &connector.HTTPStatusError{StatusCode: http.StatusTooManyRequests, Header: headers})
	if !rateLimited || next != started.Add(7*time.Minute) {
		t.Fatalf("HTTP-date next = %s, rate limited = %v", next, rateLimited)
	}

	headers.Set("Retry-After", "not-a-date")
	next, rateLimited = nextFetchAfterError(feed, started, &connector.HTTPStatusError{StatusCode: http.StatusTooManyRequests, Header: headers})
	if !rateLimited || next != started.Add(time.Hour).Add(jitter) {
		t.Fatalf("fallback next = %s, rate limited = %v", next, rateLimited)
	}
}

func TestNonRateLimitKeepsExponentialBackoff(t *testing.T) {
	started := time.Date(2026, 8, 23, 14, 20, 0, 0, time.UTC)
	feed := domain.Feed{ErrorCount: 3}

	next, rateLimited := nextFetchAfterError(feed, started, &connector.HTTPStatusError{StatusCode: http.StatusServiceUnavailable})
	if rateLimited || next != started.Add(8*time.Hour) {
		t.Fatalf("next = %s, rate limited = %v", next, rateLimited)
	}
}

func TestErrorBackoffCapsAtTwentyFourHours(t *testing.T) {
	started := time.Date(2026, 8, 23, 14, 20, 0, 0, time.UTC)
	feed := domain.Feed{ErrorCount: 12, FetchIntervalH: 24}
	next, rateLimited := nextFetchAfterError(feed, started, errors.New("offline"))
	if rateLimited || next != started.Add(24*time.Hour) {
		t.Fatalf("next = %s, rate limited = %v", next, rateLimited)
	}
}

func TestFeedStatusTransitions(t *testing.T) {
	now := time.Date(2026, 9, 17, 0, 0, 0, 0, time.UTC)
	feed := domain.Feed{FeedID: "feed"}
	for _, want := range []string{"slowed", "slowed", "broken"} {
		feed, _ = AfterFetch(feed, domain.FetchResult{}, errors.New("offline"), now)
		if Status(feed) != want {
			t.Fatalf("status=%s want=%s", Status(feed), want)
		}
	}
	feed = Mute(feed)
	if Status(feed) != "muted" || Retry(feed, now).LastStatus != feed.LastStatus {
		t.Fatal("muted retry changed feed")
	}
	feed = Unmute(feed, now)
	if feed.Muted || feed.NextFetchAt != domain.Timestamp(now) {
		t.Fatal("unmute did not queue")
	}
	feed = Retry(feed, now)
	if Status(feed) != "ok" || feed.LastError != "" {
		t.Fatal("retry did not reset errors")
	}
	for _, modified := range []bool{true, false} {
		got, _ := AfterFetch(domain.Feed{ErrorCount: 4, LastError: "offline"}, domain.FetchResult{NotModified: modified}, nil, now)
		if Status(got) != "ok" || got.LastError != "" || got.NextFetchAt == "" {
			t.Fatal("success did not reset errors and schedule fetch")
		}
	}
}

func TestFetchErrorTrimsWhitespace(t *testing.T) {
	feed, _ := AfterFetch(domain.Feed{}, domain.FetchResult{}, errors.New("  unavailable\n"), time.Now())
	if feed.LastStatus != "unavailable" || feed.LastError != "unavailable" {
		t.Fatalf("error text = %q / %q", feed.LastStatus, feed.LastError)
	}
}

func TestRefusalRetryAndOrdinaryError(t *testing.T) {
	now := time.Now().UTC()
	feed := domain.Feed{RefusedSince: domain.Timestamp(now.Add(-25 * time.Hour))}
	if got := Retry(feed, now); got.RefusedSince != "" || Status(got) != "ok" {
		t.Fatalf("retry=%+v", got)
	}
	got, refused := AfterFetch(feed, domain.FetchResult{}, &connector.HTTPStatusError{StatusCode: 500}, now)
	if refused || got.RefusedSince != "" || got.ErrorCount != 1 || Status(got) != "slowed" || got.NextFetchAt != domain.Timestamp(now.Add(2*time.Hour)) {
		t.Fatalf("ordinary error=%+v", got)
	}
}

// nextFetchClock is when AfterFetch scheduled feed's next fetch, to the second.
func nextFetchClock(t *testing.T, feed domain.Feed) string {
	t.Helper()
	next, err := time.Parse(time.RFC3339Nano, feed.NextFetchAt)
	if err != nil {
		t.Fatal(err)
	}
	return next.UTC().Format("2006-01-02 15:04:05")
}

func TestDailyYouTubeFeedIsNeverScheduledDuringTheNightly503s(t *testing.T) {
	fetched := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	// Each Feed ID was picked for its daily slot.
	for _, test := range []struct{ feedID, connector, want string }{
		{"channel-3999", domain.ConnectorYouTube, "2027-01-02 01:59:02"},
		{"channel-13", domain.ConnectorYouTube, "2027-01-02 08:00:17"},   // slot 02:00:17
		{"channel-3780", domain.ConnectorYouTube, "2027-01-02 08:59:29"}, // slot 07:59:29
		{"channel-1741", domain.ConnectorYouTube, "2027-01-02 08:00:13"},
		{"channel-13", domain.ConnectorRSS, "2027-01-02 02:00:17"},
		{"channel-13", "", "2027-01-02 02:00:17"},
	} {
		t.Run(test.feedID+" "+test.connector, func(t *testing.T) {
			feed := domain.Feed{PK: "U#user", FeedID: test.feedID, Connector: test.connector, FetchIntervalH: 24}
			got, _ := AfterFetch(feed, domain.FetchResult{}, nil, fetched)
			if next := nextFetchClock(t, got); next != test.want {
				t.Fatalf("next fetch = %s, want %s", next, test.want)
			}
		})
	}
}

func TestYouTubeRetryAfterAnErrorSkipsTheNightly503s(t *testing.T) {
	unavailable := &connector.HTTPStatusError{StatusCode: http.StatusServiceUnavailable}
	// The first retry comes two hours after the failed fetch.
	for _, test := range []struct{ failed, feedID, connector, want string }{
		{"2027-01-01 23:59:59", "channel-13", domain.ConnectorYouTube, "2027-01-02 01:59:59"},
		{"2027-01-02 00:00:00", "channel-13", domain.ConnectorYouTube, "2027-01-02 08:00:17"},
		{"2027-01-02 03:58:00", "channel-13", domain.ConnectorYouTube, "2027-01-02 08:00:17"},
		{"2027-01-02 03:58:00", "channel-3780", domain.ConnectorYouTube, "2027-01-02 08:59:29"},
		{"2027-01-02 05:59:59", "channel-13", domain.ConnectorYouTube, "2027-01-02 08:00:17"},
		{"2027-01-02 06:00:00", "channel-13", domain.ConnectorYouTube, "2027-01-02 08:00:00"},
		{"2027-01-02 03:58:00", "channel-13", domain.ConnectorRSS, "2027-01-02 05:58:00"},
	} {
		t.Run(test.failed+" "+test.feedID+" "+test.connector, func(t *testing.T) {
			failed, err := time.Parse("2006-01-02 15:04:05", test.failed)
			if err != nil {
				t.Fatal(err)
			}
			feed := domain.Feed{PK: "U#user", FeedID: test.feedID, Connector: test.connector, FetchIntervalH: 24}
			got, _ := AfterFetch(feed, domain.FetchResult{}, unavailable, failed)
			if next := nextFetchClock(t, got); next != test.want {
				t.Fatalf("retry = %s, want %s", next, test.want)
			}
		})
	}
}

func TestRefusedYouTubeFeedKeepsTheRefusedScheduleAtNight(t *testing.T) {
	refused := &connector.HTTPStatusError{StatusCode: http.StatusInternalServerError, Header: http.Header{"Retry-After": {"3600"}}}
	feed := domain.Feed{PK: "U#user", FeedID: "channel-13", Connector: domain.ConnectorYouTube, FetchIntervalH: 24}
	got, _ := AfterFetch(feed, domain.FetchResult{}, refused, time.Date(2027, 1, 2, 3, 58, 0, 0, time.UTC))
	if next := nextFetchClock(t, got); next != "2027-01-02 04:58:00" {
		t.Fatalf("retry = %s, want the time Retry-After gave", next)
	}
}

// A fetch can also succeed during the night, after a manual retry. The Feed's
// slot may have passed by then, but the fetch it was moved to has not.
func TestNightFetchKeepsTheSameMorningsMovedFetch(t *testing.T) {
	for _, test := range []struct{ fetched, feedID, connector, want string }{
		{"2027-01-02 01:45:00", "channel-13", domain.ConnectorYouTube, "2027-01-02 08:00:17"}, // slot 02:00:17, too soon to use
		{"2027-01-02 04:00:00", "channel-13", domain.ConnectorYouTube, "2027-01-02 08:00:17"},
		{"2027-01-02 08:10:00", "channel-3780", domain.ConnectorYouTube, "2027-01-02 08:59:29"}, // slot 07:59:29
		{"2027-01-02 07:45:00", "channel-13", domain.ConnectorYouTube, "2027-01-03 08:00:17"},   // under 30 minutes away
		{"2027-01-02 08:00:20", "channel-13", domain.ConnectorYouTube, "2027-01-03 08:00:17"},
		{"2027-01-02 04:00:00", "channel-3999", domain.ConnectorYouTube, "2027-01-03 01:59:02"},
		{"2027-01-02 04:00:00", "channel-13", domain.ConnectorRSS, "2027-01-03 02:00:17"},
	} {
		t.Run(test.fetched+" "+test.feedID+" "+test.connector, func(t *testing.T) {
			fetched, err := time.Parse("2006-01-02 15:04:05", test.fetched)
			if err != nil {
				t.Fatal(err)
			}
			feed := domain.Feed{PK: "U#user", FeedID: test.feedID, Connector: test.connector, FetchIntervalH: 24}
			got, _ := AfterFetch(feed, domain.FetchResult{}, nil, fetched)
			if next := nextFetchClock(t, got); next != test.want {
				t.Fatalf("next fetch = %s, want %s", next, test.want)
			}
		})
	}
}
