package requestsnapshot_test

import (
	"context"
	"testing"
	"time"

	"github.com/nuntz/sema/cmd/api/internal/requestsnapshot"
)

// wantLiveItems asserts which Items snapshot's live Items are, in order.
func wantLiveItems(t *testing.T, snapshot *requestsnapshot.Snapshot, want ...string) {
	t.Helper()
	rows, err := snapshot.LiveItems(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got := make([]string, 0, len(rows))
	for _, row := range rows {
		got = append(got, row.ItemID)
	}
	if len(got) != len(want) {
		t.Fatalf("live Items = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("live Items = %v, want %v", got, want)
		}
	}
}

// An Item another instance Read before this one saw it has left the unread
// index, so the top-up can't add it: the one miss the index allows, until the
// reload.
func TestAnItemReadElsewhereFirstIsMissingOnlyUntilTheReload(t *testing.T) {
	tb := newTable(t)
	tb.putLiveItems(t, "user", "a")
	clock := newClock()
	self, other := requestsnapshot.NewCache(tb.store, clock.Now), requestsnapshot.NewCache(tb.store, clock.Now)
	wantLiveItems(t, self.Snapshot("user"), "a")

	tb.putLiveItems(t, "user", "b")
	setRead(t, other.Snapshot("user"), true, "b")

	clock.Advance(10*time.Minute - time.Second)
	wantLiveItems(t, self.Snapshot("user"), "a")
	clock.Advance(time.Second)
	wantLiveItems(t, self.Snapshot("user"), "a", "b")
}
