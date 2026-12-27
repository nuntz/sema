package story

import "github.com/nuntz/sema/internal/domain"

// Renderable returns the clusters that can render as Stories, in order, so a
// caller resolves only their Members and gives Render only them. A Cluster
// can when its live Members in window and allowed span two or more Sources
// and, for unreadOnly, one of those is unread.
//
// live is the user's live Item index, which can miss an Item that was Read
// before it saw it. A Read marker Expires with its Item, so a Member that read
// holds and live doesn't is taken for one more Source, and Render decides. So
// this can return a Cluster that Render won't show, such as one with a Read
// Member from a removed Feed. It leaves out one that Render would show only
// for a Member in neither: an unread Item that the eventually consistent table
// index live was read from doesn't list yet, or one Read elsewhere between the
// request's reads of read and live.
func Renderable(clusters []domain.Cluster, live []domain.LiveItemEntry, read map[string]bool, window domain.FetchWindow, allowed map[string]bool, unreadOnly bool) []domain.Cluster {
	indexed := make(map[string]bool, len(live))
	visible := make(map[string]string, len(live)) // Feed by Item ID
	for _, entry := range live {
		indexed[entry.ItemID] = true
		if window.Contains(entry.FetchedTS) && (allowed == nil || allowed[entry.FeedID]) {
			visible[entry.ItemID] = entry.FeedID
		}
	}
	renderable := make([]domain.Cluster, 0, len(clusters))
	for _, cluster := range clusters {
		sources := make(map[string]bool)
		missed, hasUnread := 0, false
		for _, id := range cluster.MemberIDs {
			if feedID, ok := visible[id]; ok {
				sources[feedID] = true
				hasUnread = hasUnread || !read[id]
			} else if read[id] && !indexed[id] {
				missed++
			}
		}
		if len(sources)+missed >= 2 && (hasUnread || !unreadOnly) {
			renderable = append(renderable, cluster)
		}
	}
	return renderable
}
