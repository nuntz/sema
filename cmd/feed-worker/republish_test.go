package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"reflect"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/connector"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/ingest"
	"github.com/nuntz/sema/internal/store"
)

const articleLink = "https://example.com/article"

func article(guid, link string) domain.Entry {
	return domain.Entry{GUID: guid, URL: link, Title: "Title of " + guid, Published: time.Now().UTC()}
}

// fetchResult is what one fetch did with its entries.
type fetchResult struct {
	queued   []string
	messages []domain.ItemMessage
	// logged and counted are the Item IDs of the entries skipped because of
	// their link, from the log lines and from the metric.
	logged, counted []string
}

func fetchEntries(t *testing.T, h *handler, feedID string, entries ...domain.Entry) fetchResult {
	t.Helper()
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	defer slog.SetDefault(previous)
	queue := &fakeItemsQueue{}
	result := fetchResult{}
	h.connectors = map[string]connector.Connector{
		domain.ConnectorRSS:     resultConnector{result: domain.FetchResult{Entries: entries}},
		domain.ConnectorYouTube: resultConnector{result: domain.FetchResult{Entries: entries}},
	}
	h.queue, h.itemsURL = queue, "items"
	h.emit = func(metrics map[string]float64, fields map[string]string) {
		if metrics["RepublishedByLink"] == 0 {
			return
		}
		if metrics["RepublishedByLink"] != 1 || fields["FeedID"] != feedID {
			t.Errorf("link skip metric = %v, %v", metrics, fields)
		}
		result.counted = append(result.counted, fields["ItemID"])
	}
	if err := h.process(context.Background(), `{"user":"user","feed_id":"`+feedID+`"}`); err != nil {
		t.Fatal(err)
	}
	for _, message := range queue.messages {
		result.queued = append(result.queued, message.ItemID)
		result.messages = append(result.messages, message)
	}
	for _, line := range bytes.Split(bytes.TrimSpace(logs.Bytes()), []byte("\n")) {
		var record struct {
			Msg    string `json:"msg"`
			FeedID string `json:"feed_id"`
			ItemID string `json:"item_id"`
		}
		if err := json.Unmarshal(line, &record); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		if record.Msg == "republished entry skipped by its link" {
			if record.FeedID != feedID {
				t.Errorf("link skip logged for Feed %q", record.FeedID)
			}
			result.logged = append(result.logged, record.ItemID)
		}
	}
	return result
}

func itemIDs(guids ...string) []string {
	var ids []string
	for _, guid := range guids {
		ids = append(ids, domain.ItemID("feed", guid, ""))
	}
	return ids
}

func rssFeed() domain.Feed {
	return domain.Feed{PK: "U#user", SK: "F#feed", FeedID: "feed", Connector: domain.ConnectorRSS}
}

func TestOnlyAnEntrySkippedForItsLinkIsReported(t *testing.T) {
	store := &fakeFeedStore{
		feed: rssFeed(), links: map[string]bool{articleLink: true}, known: map[string]bool{itemIDs("known")[0]: true},
	}
	got := fetchEntries(t, &handler{store: store}, "feed",
		article("known", articleLink), article("renamed", articleLink), article("new", "https://example.com/new"))
	want := fetchResult{queued: itemIDs("new"), logged: itemIDs("renamed"), counted: itemIDs("renamed")}
	if got.messages = nil; !reflect.DeepEqual(got, want) {
		t.Fatalf("fetch = %+v, want %+v", got, want)
	}
}

func TestOneLinkTwiceInAFetchQueuesTheFirstEntry(t *testing.T) {
	got := fetchEntries(t, &handler{store: &fakeFeedStore{feed: rssFeed()}}, "feed",
		article("first", articleLink), article("second", articleLink),
		article("v1", articleLink+"#v1"), article("v2", articleLink+"#v2"),
		article("no link", ""), article("no link either", ""))
	want := fetchResult{
		queued: itemIDs("first", "v1", "v2", "no link", "no link either"),
		logged: itemIDs("second"), counted: itemIDs("second"),
	}
	if got.messages = nil; !reflect.DeepEqual(got, want) {
		t.Fatalf("fetch = %+v, want %+v", got, want)
	}
}

func TestAnEntryThatIsNotQueuedDoesNotClaimItsLink(t *testing.T) {
	expired := article("expired", articleLink)
	expired.Published = time.Now().Add(-domain.Retention - time.Hour)
	short := article("short", articleLink)
	short.VideoID = "short"
	hidesShorts := rssFeed()
	hidesShorts.Connector, hidesShorts.HideShorts = domain.ConnectorYouTube, true
	for _, test := range []struct {
		name  string
		store *fakeFeedStore
		first domain.Entry
	}{
		{"too old", &fakeFeedStore{feed: rssFeed()}, expired},
		// A rejected entry is known by its ID while its link has no marker.
		{"already known", &fakeFeedStore{feed: rssFeed(), known: map[string]bool{itemIDs("known")[0]: true}}, article("known", articleLink)},
		{"filtered Short", &fakeFeedStore{feed: hidesShorts}, short},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := fetchEntries(t, &handler{store: test.store, shorts: &fakeShortsDetector{short: true}}, "feed", test.first, article("current", articleLink))
			got.messages = nil
			if want := (fetchResult{queued: itemIDs("current")}); !reflect.DeepEqual(got, want) {
				t.Fatalf("fetch = %+v, want %+v", got, want)
			}
		})
	}
}

// fetchAndStore runs one fetch over a real store and stores what it queued, as
// the item worker does. It returns the titles of the entries queued.
func fetchAndStore(t *testing.T, repository *store.Store, feedID string, entries ...domain.Entry) []string {
	t.Helper()
	var titles []string
	for _, message := range fetchEntries(t, &handler{store: repository}, feedID, entries...).messages {
		now := time.Now()
		work, err := ingest.Plan(message, domain.Item{}, now, "", "")
		if err != nil {
			t.Fatal(err)
		}
		titles = append(titles, message.Title)
		if work.Message.Title == "" {
			if err := repository.PutItemFailure(context.Background(), message.User, message.ItemID, domain.LiveWindowTTL(work.Published)); err != nil {
				t.Fatal(err)
			}
			continue
		}
		item := ingest.Build(work, domain.Item{}, domain.Item{Title: work.Message.Title}, now, "", domain.Model{})
		if written, err := repository.PutItem(context.Background(), item); err != nil || !written {
			t.Fatalf("store %q = %v, %v", message.Title, written, err)
		}
	}
	return titles
}

func TestFetchesIgnoreALinkTheFeedHasServed(t *testing.T) {
	titled := func(guid, link, title string, published time.Time) domain.Entry {
		return domain.Entry{GUID: guid, URL: link, Title: title, Published: published}
	}
	now := time.Now().UTC()
	for _, test := range []struct {
		name         string
		first        domain.Entry
		secondFeed   string
		second       domain.Entry
		secondQueued bool
	}{
		{"new entry ID", titled("a", articleLink, "Headline", now), "feed", titled("b", articleLink, "Headline", now), false},
		{"new entry ID, title and time", titled("a", articleLink, "Headline", now.Add(-time.Hour)), "feed", titled("b", articleLink, "New headline", now), false},
		{"another Feed", titled("a", articleLink, "Headline", now), "other", titled("b", articleLink, "Headline", now), true},
		{"another fragment", titled("a", articleLink+"#v1", "Version 1", now), "feed", titled("b", articleLink+"#v2", "Version 2", now), true},
		{"first one rejected", titled("a", articleLink, "", now), "feed", titled("b", articleLink, "Headline", now), true},
	} {
		t.Run(test.name, func(t *testing.T) {
			db, table := dynamotest.NewTable(t)
			repository := store.New(db, nil, table, "", "")
			for _, feedID := range []string{"feed", "other"} {
				if err := repository.PutFeed(context.Background(), domain.Feed{
					PK: domain.UserPK("user"), SK: domain.FeedSK(feedID), FeedID: feedID, Connector: domain.ConnectorRSS, URL: "https://example.com/" + feedID,
					NextFetchAt: domain.Timestamp(now),
				}); err != nil {
					t.Fatal(err)
				}
			}
			if got := fetchAndStore(t, repository, "feed", test.first); len(got) != 1 {
				t.Fatalf("first fetch queued %q", got)
			}
			var want []string
			if test.secondQueued {
				want = []string{test.second.Title}
			}
			if got := fetchAndStore(t, repository, test.secondFeed, test.second); !reflect.DeepEqual(got, want) {
				t.Fatalf("second fetch queued %q, want %q", got, want)
			}
		})
	}
}
