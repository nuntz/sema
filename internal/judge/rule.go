package judge

import (
	"time"

	"github.com/nuntz/sema/internal/domain"
)

// followUpLimit is the gap at which Rule C stops accepting a FOLLOW_UP.
const followUpLimit = 24 * time.Hour

// Rule is whether a Loose Item would join a Cluster that passed both checks,
// given its grade as Read returns it and the gap between the two.
type Rule func(grade string, gap time.Duration) bool

// Rules are the ones being compared. Every record has what each would decide,
// and nothing acts on it (ADR 0011).
var Rules = map[string]Rule{
	"A": func(grade string, _ time.Duration) bool { return grade == "SAME_REPORT" || grade == "FOLLOW_UP" },
	"B": func(grade string, _ time.Duration) bool { return grade == "SAME_REPORT" },
	"C": func(grade string, gap time.Duration) bool {
		return grade == "SAME_REPORT" || grade == "FOLLOW_UP" && gap < followUpLimit
	},
}

// NewsCheck passes when the Item and more than half of the Shown Members are
// news. It takes their answers as Read returns them.
func NewsCheck(item string, shown []string) bool {
	news := 0
	for _, member := range shown {
		if member == "NEWS" {
			news++
		}
	}
	return item == "NEWS" && 2*news > len(shown)
}

// OneEventCheck passes when a Cluster's Members report one event. It takes the
// answer as Read returns it.
func OneEventCheck(group string) bool { return group == "ONE_EVENT" }

// Gap runs from the publication of the oldest of members to that of item. It is
// negative when item is older than all of them.
func Gap(item domain.Item, members []domain.Item) time.Duration {
	return published(item).Sub(published(byPublication(members)[0]))
}
