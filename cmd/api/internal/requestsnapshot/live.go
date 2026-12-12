package requestsnapshot

import (
	"context"
	"maps"
	"slices"
	"time"

	"github.com/nuntz/sema/internal/domain"
)

// liveTTL is how long a live Item index copy serves before it reloads in
// full.
const liveTTL = 10 * time.Minute

// Live Item index outcomes, recorded once per request as LiveIndex.
const (
	liveReload = "reload" // the index loaded every live Item row
	liveTopUp  = "top-up" // a copy served, topped up from the unread index
)

// liveIndex is one user's live Item index on an instance: an entry per live
// Item row, for counting and filtering without reading Item rows. It is never
// changed once built: a top-up replaces it.
//
// It has no version row, on purpose (#190). Ingest moves no version, because
// Items arrive about once a minute and a version would rarely hit, so the
// index reloads in full every liveTTL and, on every use in between, merges in
// the user's rows from the sparse unread index. Its staleness contract:
//
//   - User writes always show: Read state comes from the Read snapshot and
//     Feeds from the Feed snapshot, never from the index, and Expiry is
//     checked against the Snapshot's clock on every use.
//   - Unread is never wrong: every new Item is unread, so the top-up adds it
//     at once, and an unread Item is never missing.
//   - All can miss an Item that was ingested and then Read on another
//     instance before this instance saw it, for at most liveTTL.
//   - An Item row that identity reconciliation deletes can linger for at
//     most liveTTL.
//
// Live Item rows leave only by Expiry and identity reconciliation: Keep
// leaves the live row in place, and removing a Feed deletes only the Feed
// row. So the bounded staleness affects ingestion, never the user's own
// actions.
type liveIndex struct {
	// rows are oldest published first as reloaded, then top-up arrivals.
	rows []domain.LiveItemEntry
	// ids are the Item IDs rows hold.
	ids map[string]bool
}

// indexed returns index with rows added, skipping rows of Items index
// already holds and rows with no Feed. index is nil on a reload.
func indexed(index *liveIndex, rows []domain.LiveItemEntry) *liveIndex {
	next := &liveIndex{ids: map[string]bool{}}
	if index != nil {
		next.rows, next.ids = slices.Clone(index.rows), maps.Clone(index.ids)
	}
	for _, row := range rows {
		if row.FeedID == "" || (index != nil && index.ids[row.ItemID]) {
			continue
		}
		next.rows = append(next.rows, row)
		next.ids[row.ItemID] = true
	}
	return next
}

// LiveItems returns the user's live Item rows that have not Expired by the
// Snapshot's clock and come from a Feed in the request's Feed snapshot. An
// Item has two rows until identity reconciliation deletes one, so callers
// count each Item ID once. They load once per request from the instance's
// live Item index; see liveIndex for how stale they can be. The load takes
// feedMu while holding liveMu. The list is shared: callers must not change
// it.
func (s *Snapshot) LiveItems(ctx context.Context) ([]domain.LiveItemEntry, error) {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	if s.live != nil {
		return s.live, nil
	}
	index, err := s.liveIndex(ctx)
	if err != nil {
		return nil, err
	}
	feeds, _, err := s.Feeds(ctx)
	if err != nil {
		return nil, err
	}
	current := make(map[string]bool, len(feeds))
	for _, feed := range feeds {
		current[feed.FeedID] = true
	}
	now := s.cache.now().Unix()
	live := make([]domain.LiveItemEntry, 0, len(index.rows))
	for _, row := range index.rows {
		if row.TTL > now && current[row.FeedID] {
			live = append(live, row)
		}
	}
	s.live = live
	return live, nil
}

// liveIndex returns the instance's index for the user, reloaded in full when
// it has none or its copy is liveTTL old, and topped up from the unread index
// otherwise. A full reload already holds every unread row, so it skips the
// top-up. The caller holds liveMu.
func (s *Snapshot) liveIndex(ctx context.Context) (*liveIndex, error) {
	cache := s.cache
	var cached bool
	index, err := cache.live.load(s.userID, struct{}{}, cache.now(), func(outcome string) {
		cached = outcome == outcomeHit
		if cached {
			s.record("LiveIndex", liveTopUp)
		} else {
			s.record("LiveIndex", liveReload)
		}
	}, func() (*liveIndex, error) {
		rows, err := cache.store.LiveItemIndex(ctx, s.userID)
		if err != nil {
			return nil, err
		}
		return indexed(nil, rows), nil
	})
	if err != nil || !cached {
		return index, err
	}
	unread, err := cache.store.UnreadItemIndex(ctx, s.userID)
	if err != nil {
		return nil, err
	}
	var arrived []domain.LiveItemEntry
	for _, row := range unread {
		if !index.ids[row.ItemID] {
			arrived = append(arrived, row)
		}
	}
	if len(arrived) == 0 {
		return index, nil
	}
	toppedUp := indexed(index, arrived)
	// Keep the copy's load time, so the top-up never puts off its reload. A
	// copy another request replaced meanwhile gets the arrivals too.
	cache.live.update(s.userID, func(cached entry[struct{}, *liveIndex]) (entry[struct{}, *liveIndex], bool) {
		if cached.value == index {
			cached.value = toppedUp
		} else {
			cached.value = indexed(cached.value, arrived)
		}
		return cached, true
	})
	return toppedUp, nil
}
