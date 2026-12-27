package main

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/dynamotest"
	"github.com/nuntz/sema/internal/store"
)

// Feed counts for each Window are All and Unread live Items per current Feed:
// Expired Items, a removed Feed's Items and Items fetched outside the Window
// don't count, and an Item with a second row that identity reconciliation
// has not deleted yet counts once, in each Window either row falls in.
func TestFeedCountsCountEachWindowsLiveItemsPerFeed(t *testing.T) {
	db, table := dynamotest.NewTable(t)
	repository, now := store.New(db, nil, table, "", ""), time.Now().UTC()
	putCountsFeed(t, repository, "news")
	putCountsFeed(t, repository, "wire")
	putCountsFeed(t, repository, "gone")
	putLiveItem(t, repository, "news", "today-read", now.Add(-time.Hour), now.Add(time.Hour))
	putLiveItem(t, repository, "news", "today-unread", now.Add(-2*time.Hour), now.Add(time.Hour))
	putLiveItem(t, repository, "news", "today-expired", now.Add(-time.Hour), now.Add(-time.Minute))
	putLiveItem(t, repository, "news", "yesterday", now.Add(-26*time.Hour), now.Add(time.Hour))
	putLiveItem(t, repository, "news", "last-week", now.Add(-5*24*time.Hour), now.Add(time.Hour))
	putLiveItem(t, repository, "wire", "wire-today", now.Add(-time.Hour), now.Add(time.Hour))
	putLiveItem(t, repository, "gone", "gone-today", now.Add(-time.Hour), now.Add(time.Hour))
	if _, err := repository.DeleteFeed(context.Background(), "user", "gone"); err != nil {
		t.Fatal(err)
	}
	second, err := attributevalue.MarshalMap(domain.Item{
		PK: domain.UserPK("user"), SK: domain.ItemSK(now.Add(-3*time.Hour), "yesterday"), UnreadPK: domain.UserPK("user"),
		ItemID: "yesterday", FeedID: "news", FetchedTS: domain.Timestamp(now.Add(-3 * time.Hour)), TTL: now.Add(time.Hour).Unix(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.PutItem(context.Background(), &dynamodb.PutItemInput{TableName: aws.String(table), Item: second}); err != nil {
		t.Fatal(err)
	}
	s := &server{store: repository, snapshotStore: repository}
	mustOK(t, s, http.MethodPost, "/api/items/read-batch", nil, `{"ids":["today-read"]}`)

	for _, window := range []struct {
		name  string
		query map[string]string
		want  map[string]domain.FeedItemCount
	}{
		{"Today", fetchWindow(now.Add(-12*time.Hour), now.Add(12*time.Hour)), map[string]domain.FeedItemCount{
			"news": {All: 3, Unread: 2}, "wire": {All: 1, Unread: 1},
		}},
		{"Yesterday", fetchWindow(now.Add(-36*time.Hour), now.Add(-12*time.Hour)), map[string]domain.FeedItemCount{
			"news": {All: 1, Unread: 1},
		}},
		{"All", nil, map[string]domain.FeedItemCount{
			"news": {All: 4, Unread: 3}, "wire": {All: 1, Unread: 1},
		}},
	} {
		t.Run(window.name, func(t *testing.T) {
			if got, _ := feedCounts(t, s, window.query); !maps.Equal(got, window.want) {
				t.Fatalf("counts = %v, want %v", got, window.want)
			}
		})
	}
}

// The live Item index reloads in full when it is 10 minutes old, and until
// then each call only tops it up from the user's unread Items, which costs
// fewer read units than the reload while few Items are unread. An Item that
// arrives in between doesn't put the reload off.
func TestFeedCountsReloadTheLiveItemIndexEveryTenMinutes(t *testing.T) {
	db, table := dynamotest.NewTable(t)
	repository := store.New(dynamodb.New(db.Options(), measureConsumedCapacity), nil, table, "", "")
	now := time.Now().UTC()
	putCountsFeed(t, repository, "news")
	var read []string
	// About one Item in twenty is unread, as in production: the top-up reads whole
	// rows and the reload narrow ones, so a large unread share would cost more.
	for i := range 100 {
		id := fmt.Sprint("news-", i)
		putPaddedItem(t, repository, "news", id, now.Add(-time.Hour), now.Add(time.Hour))
		if i >= 5 {
			read = append(read, id)
		}
	}
	if _, err := repository.SetRead(context.Background(), "user", read, true); err != nil {
		t.Fatal(err)
	}
	clock := now
	s := &server{store: repository, snapshotStore: repository, now: func() time.Time { return clock }}

	_, first := feedCounts(t, s, nil)
	clock = now.Add(time.Second)
	counts, repeat := feedCounts(t, s, nil)
	putLiveItem(t, repository, "news", "arrival", now, now.Add(time.Hour))
	clock = now.Add(10*time.Minute - time.Second)
	arrived, lastTopUp := feedCounts(t, s, nil)
	clock = now.Add(10 * time.Minute)
	_, due := feedCounts(t, s, nil)

	if want := (domain.FeedItemCount{All: 100, Unread: 5}); counts["news"] != want {
		t.Fatalf("counts = %v, want news %v", counts, want)
	}
	if want := (domain.FeedItemCount{All: 101, Unread: 6}); arrived["news"] != want {
		t.Fatalf("counts after an arrival = %v, want news %v", arrived, want)
	}
	for _, call := range []struct {
		name  string
		event map[string]string
		want  string
	}{{"first", first, "reload"}, {"repeat", repeat, "top-up"}, {"last before 10 minutes", lastTopUp, "top-up"}, {"at 10 minutes", due, "reload"}} {
		if got := call.event["LiveIndex"]; got != call.want {
			t.Errorf("%s call LiveIndex = %q, want %q", call.name, got, call.want)
		}
	}
	// The due call finds the Read marker and Feed copies fresh, as the repeat
	// does, so only the index costs it more. The first call loads those too.
	for _, reload := range []struct {
		name  string
		event map[string]string
	}{{"first", first}, {"due", due}} {
		if reloaded, repeat := units(t, reload.event, "ReadUnits"), units(t, repeat, "ReadUnits"); repeat >= reloaded {
			t.Errorf("repeat call ReadUnits = %v, want fewer than the %s call's %v", repeat, reload.name, reloaded)
		}
	}
}

// Lambda serves a user's requests from separate warm instances, each holding
// its own live Item index. What the user does on one instance shows in the
// other's counts at once, even though neither index is due a reload.
func TestFeedCountsShowAnotherInstancesWritesAtOnce(t *testing.T) {
	repository, now := countsTable(t)
	putCountsFeed(t, repository, "news")
	putCountsFeed(t, repository, "wire")
	putLiveItem(t, repository, "news", "news-1", now.Add(-time.Hour), now.Add(time.Hour))
	putLiveItem(t, repository, "news", "news-2", now.Add(-time.Hour), now.Add(time.Hour))
	putLiveItem(t, repository, "wire", "wire-1", now.Add(-time.Hour), now.Add(time.Hour))
	writer, reader := &server{store: repository, snapshotStore: repository}, &server{store: repository, snapshotStore: repository}
	if got, _ := feedCounts(t, reader, nil); got["news"] != (domain.FeedItemCount{All: 2, Unread: 2}) || got["wire"].All != 1 {
		t.Fatalf("counts before = %v", got)
	}

	mustOK(t, writer, http.MethodPost, "/api/items/read-batch", nil, `{"ids":["news-1"]}`)
	if got, _ := feedCounts(t, reader, nil); got["news"] != (domain.FeedItemCount{All: 2, Unread: 1}) {
		t.Fatalf("news after a Read on another instance = %v, want All 2 and Unread 1", got["news"])
	}

	if got, _ := handleSignedIn(t, writer, http.MethodDelete, "/api/feeds/wire", nil); got.StatusCode != http.StatusNoContent {
		t.Fatalf("remove wire = %d: %s", got.StatusCode, got.Body)
	}
	if got, _ := feedCounts(t, reader, nil); len(got) != 1 || got["news"].All != 2 {
		t.Fatalf("counts after removing wire on another instance = %v, want only news", got)
	}
}

// An Item ingested after an instance loaded its index counts on the next
// call, from the unread top-up, without waiting for the reload.
func TestFeedCountsCountANewItemAtOnce(t *testing.T) {
	repository, now := countsTable(t)
	putCountsFeed(t, repository, "news")
	putLiveItem(t, repository, "news", "news-1", now.Add(-time.Hour), now.Add(time.Hour))
	s := &server{store: repository, snapshotStore: repository}
	feedCounts(t, s, nil)

	putLiveItem(t, repository, "news", "news-2", now, now.Add(time.Hour))

	got, event := feedCounts(t, s, nil)
	if got["news"] != (domain.FeedItemCount{All: 2, Unread: 2}) {
		t.Fatalf("news after a new Item = %v, want All 2 and Unread 2", got["news"])
	}
	if event["LiveIndex"] != "top-up" {
		t.Fatalf("LiveIndex = %q, want top-up: the new Item must count before the reload", event["LiveIndex"])
	}
	// The topped-up Item stays counted once it is Read.
	mustOK(t, s, http.MethodPost, "/api/items/read-batch", nil, `{"ids":["news-2"]}`)
	if got, _ := feedCounts(t, s, nil); got["news"] != (domain.FeedItemCount{All: 2, Unread: 1}) {
		t.Fatalf("news after Reading the new Item = %v, want All 2 and Unread 1", got["news"])
	}
}

// An Item stops counting the moment it Expires by the instance's clock, from
// a cached index.
func TestFeedCountsDropAnItemTheMomentItExpires(t *testing.T) {
	repository, now := countsTable(t)
	putCountsFeed(t, repository, "news")
	expires := now.Add(5 * time.Minute).Truncate(time.Second)
	putLiveItem(t, repository, "news", "expiring", now.Add(-time.Hour), expires)
	putLiveItem(t, repository, "news", "staying", now.Add(-time.Hour), now.Add(time.Hour))
	clock := now
	s := &server{store: repository, snapshotStore: repository, now: func() time.Time { return clock }}
	if got, _ := feedCounts(t, s, nil); got["news"].All != 2 {
		t.Fatalf("news before expiry = %v, want All 2", got["news"])
	}

	clock = expires.Add(-time.Second)
	if got, _ := feedCounts(t, s, nil); got["news"].All != 2 {
		t.Fatalf("news a second before expiry = %v, want All 2", got["news"])
	}
	clock = expires
	got, event := feedCounts(t, s, nil)
	if got["news"] != (domain.FeedItemCount{All: 1, Unread: 1}) {
		t.Fatalf("news at expiry = %v, want All 1 and Unread 1", got["news"])
	}
	if event["LiveIndex"] != "top-up" {
		t.Fatalf("LiveIndex = %q, want top-up: expiry must not wait for a reload", event["LiveIndex"])
	}
}

// countsTable returns a store on DynamoDB Local and the time its Items are
// placed around.
func countsTable(t *testing.T) (*store.Store, time.Time) {
	t.Helper()
	db, table := dynamotest.NewTable(t)
	return store.New(db, nil, table, "", ""), time.Now().UTC()
}

func putCountsFeed(t *testing.T, repository *store.Store, feedID string) {
	t.Helper()
	if err := repository.PutFeed(context.Background(), domain.Feed{
		PK: domain.UserPK("user"), SK: domain.FeedSK(feedID), FeedID: feedID,
		URL: "https://example.com/" + feedID, NextFetchAt: domain.Timestamp(time.Now()),
	}); err != nil {
		t.Fatalf("put feed %s: %v", feedID, err)
	}
}

// putLiveItem ingests an unread Item from feedID, fetched and Expiring when
// given.
func putLiveItem(t *testing.T, repository *store.Store, feedID, id string, fetched, expires time.Time) {
	t.Helper()
	putTitledItem(t, repository, feedID, id, id, fetched, expires)
}

// putPaddedItem is putLiveItem with a 1 KB title, so a page of Items costs
// read units in proportion to its length.
func putPaddedItem(t *testing.T, repository *store.Store, feedID, id string, fetched, expires time.Time) {
	t.Helper()
	putTitledItem(t, repository, feedID, id, strings.Repeat("t", 1024), fetched, expires)
}

func putTitledItem(t *testing.T, repository *store.Store, feedID, id, title string, fetched, expires time.Time) {
	t.Helper()
	written, err := repository.PutItem(context.Background(), domain.Item{
		PK: domain.UserPK("user"), SK: domain.ItemSK(fetched, id), FeedPK: "F#" + feedID, ItemID: id, FeedID: feedID,
		URL: "https://example.com/" + id, Title: title, PublishedTS: domain.Timestamp(fetched), FetchedTS: domain.Timestamp(fetched),
		Score: 1, Size: "M", TTL: expires.Unix(),
	})
	if err != nil || !written {
		t.Fatalf("put %s = %v, %v", id, written, err)
	}
}

func fetchWindow(from, before time.Time) map[string]string {
	return map[string]string{"fetched_from": from.Format(time.RFC3339Nano), "fetched_before": before.Format(time.RFC3339Nano)}
}

// feedCounts returns GET /feeds/counts for query, and the request event.
func feedCounts(t *testing.T, s *server, query map[string]string) (map[string]domain.FeedItemCount, map[string]string) {
	t.Helper()
	got, event := handleSignedIn(t, s, http.MethodGet, "/api/feeds/counts", query)
	if got.StatusCode != http.StatusOK {
		t.Fatalf("counts = %d: %s", got.StatusCode, got.Body)
	}
	var body struct {
		Feeds map[string]domain.FeedItemCount `json:"feeds"`
	}
	decodeJSONBody(t, got.Body, &body)
	return body.Feeds, event
}
