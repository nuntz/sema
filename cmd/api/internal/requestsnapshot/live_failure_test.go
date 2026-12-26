package requestsnapshot_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/nuntz/sema/cmd/api/internal/requestsnapshot"
	"github.com/nuntz/sema/internal/domain"
)

func (s *scriptedStore) LiveItemIndex(context.Context, string) ([]domain.LiveItemEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.live, s.liveErr
}

func (s *scriptedStore) UnreadItemIndex(context.Context, string) ([]domain.LiveItemEntry, error) {
	s.mu.Lock()
	unread, err, during := s.unread, s.unreadErr, s.duringTopUp
	s.duringTopUp = nil
	s.mu.Unlock()
	if during != nil {
		during()
	}
	return unread, err
}

// liveEntries are live Items from the Feed "news", unexpired by newClock.
func liveEntries(ids ...string) []domain.LiveItemEntry {
	entries := make([]domain.LiveItemEntry, 0, len(ids))
	for _, id := range ids {
		entries = append(entries, domain.LiveItemEntry{ItemID: id, FeedID: "news", TTL: newClock().Now().Add(time.Hour).Unix()})
	}
	return entries
}

func TestLiveIndexReloadErrorIsReturnedAndNotCached(t *testing.T) {
	db := &scriptedStore{live: liveEntries("a"), liveErr: errors.New("load failed")}
	db.scriptFeeds(1, scriptedFeed("news", "News"))
	cache := requestsnapshot.NewCache(db, newClock().Now)
	if _, err := cache.Snapshot("user").LiveItems(context.Background()); err == nil {
		t.Fatal("LiveItems hid the load error")
	}

	db.liveErr = nil

	wantLiveItems(t, cache.Snapshot("user"), "a")
}

// A failed top-up fails the request rather than serve counts that miss new
// Items, and leaves the copy for the next request to top up.
func TestLiveIndexTopUpErrorIsReturnedAndKeepsTheCopy(t *testing.T) {
	db := &scriptedStore{live: liveEntries("a")}
	db.scriptFeeds(1, scriptedFeed("news", "News"))
	cache := requestsnapshot.NewCache(db, newClock().Now)
	wantLiveItems(t, cache.Snapshot("user"), "a")
	db.unreadErr = errors.New("top-up failed")
	if _, err := cache.Snapshot("user").LiveItems(context.Background()); err == nil {
		t.Fatal("LiveItems hid the top-up error")
	}

	// Only a reload would see that a has gone.
	db.unreadErr, db.live, db.unread = nil, nil, liveEntries("b")

	wantLiveItems(t, cache.Snapshot("user"), "a", "b")
}

func TestConcurrentLiveIndexTopUpsKeepEachOthersArrivals(t *testing.T) {
	db := &scriptedStore{live: liveEntries("a")}
	db.scriptFeeds(1, scriptedFeed("news", "News"))
	cache := requestsnapshot.NewCache(db, newClock().Now)
	wantLiveItems(t, cache.Snapshot("user"), "a")
	db.unread = liveEntries("b")
	db.duringTopUp = func() {
		db.unread = liveEntries("c")
		wantLiveItems(t, cache.Snapshot("user"), "a", "c")
	}

	wantLiveItems(t, cache.Snapshot("user"), "a", "b")

	db.unread = nil
	wantLiveItems(t, cache.Snapshot("user"), "a", "c", "b")
}

func TestSnapshotLoadsLiveItemsOnceUnderConcurrency(t *testing.T) {
	db := &scriptedStore{live: liveEntries("a"), unread: liveEntries("b")}
	db.scriptFeeds(1, scriptedFeed("news", "News"))
	request := requestsnapshot.NewCache(db, newClock().Now).Snapshot("user")
	var wg sync.WaitGroup
	for range 16 {
		wg.Go(func() {
			rows, err := request.LiveItems(context.Background())
			// A second load would top up with b.
			if err != nil || len(rows) != 1 || rows[0].ItemID != "a" {
				t.Errorf("live Items = %v, %v, want only a", rows, err)
			}
		})
	}
	wg.Wait()
}
