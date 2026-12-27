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
// the user's rows from the sparse unread index. Both reads go through a table
// index, which lags the Item rows, usually by well under a second. Its
// staleness contract:
//
//   - User writes always show: Read state comes from the Read snapshot and
//     Feeds from the Feed snapshot, never from the index, and Expiry is
//     checked against the Snapshot's clock on every use.
//   - Unread is never wrong, apart from that lag: every new Item is unread, so
//     the top-up adds it at once. A reload skips the top-up, so it can miss an
//     Item written just before it, which the next use's top-up adds.
//   - All can miss an Item that was Read before a reload or top-up here saw
//     it, until the next reload: for at most liveTTL.
//     Stories still show such an Item: story.Renderable allows for it (#169).
//   - An Item row that identity reconciliation deletes can linger until the
//     first reload after the table index drops it, so until then its Item can
//     count in that row's Window.
//
// Live Item rows leave only by Expiry and identity reconciliation: Keep
// leaves the live row in place, and removing a Feed deletes only the Feed
// row. So the bounded staleness affects ingestion, never the user's own
// actions.
type liveIndex struct {
	// rows are oldest fetched first as reloaded, then top-up arrivals.
	rows []domain.LiveItemEntry
	// ids are the Item IDs rows hold.
	ids map[string]bool
}

// withRows returns index with rows added, skipping rows of Items index
// already holds and rows with no Feed, or index itself when that leaves none.
func (index *liveIndex) withRows(rows []domain.LiveItemEntry) *liveIndex {
	var arrived []domain.LiveItemEntry
	for _, row := range rows {
		if row.FeedID != "" && !index.ids[row.ItemID] {
			arrived = append(arrived, row)
		}
	}
	if len(arrived) == 0 {
		return index
	}
	next := &liveIndex{rows: slices.Concat(index.rows, arrived), ids: maps.Clone(index.ids)}
	for _, row := range arrived {
		next.ids[row.ItemID] = true
	}
	return next
}

// LiveItems returns the user's live Item rows that have not Expired by the
// Snapshot's clock and come from a Feed in the request's Feed snapshot. An
// Item can have a second row that identity reconciliation has not deleted yet,
// so callers count each Item ID once. They load once per request from the instance's
// live Item index; see liveIndex for how stale they can be. The load takes
// feedMu while holding liveMu. The list is shared: callers must not change
// it.
func (s *Snapshot) LiveItems(ctx context.Context) ([]domain.LiveItemEntry, error) {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	if s.live != nil {
		return s.live, nil
	}
	index, err := s.loadLiveIndex(ctx)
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

// loadLiveIndex returns the instance's index for the user, reloaded in full
// when it has none or its copy is liveTTL old, and topped up from the unread
// index otherwise. A full reload reads every live row, unread ones included, so
// it skips the top-up. The caller holds liveMu.
func (s *Snapshot) loadLiveIndex(ctx context.Context) (*liveIndex, error) {
	cache := s.cache
	reloaded := false
	index, err := cache.live.load(s.userID, struct{}{}, cache.now(), func(outcome string) {
		reloaded = outcome != outcomeHit
		if reloaded {
			s.record("LiveIndex", liveReload)
		} else {
			s.record("LiveIndex", liveTopUp)
		}
	}, func() (*liveIndex, error) {
		rows, err := cache.store.LiveItemIndex(ctx, s.userID)
		if err != nil {
			return nil, err
		}
		return (&liveIndex{ids: map[string]bool{}}).withRows(rows), nil
	})
	if err != nil || reloaded {
		return index, err
	}
	unread, err := cache.store.UnreadItemIndex(ctx, s.userID)
	if err != nil {
		return nil, err
	}
	toppedUp := index.withRows(unread)
	if toppedUp == index {
		return index, nil
	}
	// Keep the copy's load time, so the top-up never puts off its reload, and
	// add to whatever copy is there now, so concurrent top-ups keep each
	// other's arrivals.
	cache.live.update(s.userID, func(current entry[struct{}, *liveIndex]) (entry[struct{}, *liveIndex], bool) {
		current.value = current.value.withRows(unread)
		return current, true
	})
	return toppedUp, nil
}
