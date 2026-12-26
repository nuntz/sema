---
status: accepted
---

# Clusters merge when an Item arrives, and the absorbed one stays as a pointer

An arriving Item joined only its single best match. Other Items it matched stayed outside any Cluster, and when it matched Members of two Clusters, both stayed. In five days of production data (5,688 Items, December 2026) that left 28 matched Items loose and split two Stories in two, one of them the Zelda movie trailer. The nightly rescore only pruned Clusters, so nothing repaired either.

## Decision

An arriving Item brings every Item it matches into its Cluster, and merges the Clusters it matches. A match is the rule for joining, unchanged: close enough in embedding similarity, or a shared URL, within the Story window, among the 20 most similar Items. There is no size limit; at the 80 threshold the largest Story in that sample would have had 11 Members.

The oldest Cluster survives and keeps its ID, with ties broken by ID. A Cluster's age never changes, so two workers merging the same pair choose the same survivor.

One transaction adds the Members to the survivor and turns the absorbed row into a pointer: no Members, and the survivor's ID. Stories render from Cluster rows, so no Item shows twice. A worker about to add to the absorbed Cluster follows the pointer.

The Cluster row decides who its Members are. The Cluster an Item names is a copy that can lag a merge, so an Item whose Cluster is gone or doesn't list it counts as loose, and a worker changes that name only if it is still the one it read. A replay leaves the name to the same rule, since its Item can be placed while it runs.

The Item joins its best Cluster first. A merge that fails is logged and counted, leaves the Item where it joined, and doesn't stop the others.

The nightly rescore writes or deletes a Cluster only if it hasn't changed since it was read, or it could restore an absorbed Cluster. It also leaves one that changed in the last five minutes, because an Item joins its Cluster before it is stored. It corrects Items that still name an absorbed Cluster, then removes each pointer no live Item needs to reach its Cluster.

`backfill-stories` follows the same rule and uses the same transaction.

## Consequences

- A merge can't be undone: nothing records which Members came from which Cluster.
- An absorbed Story's Cursor ID goes with it, so its cell leaves the grid at the next refresh.
- A Read Story that takes in an unread Member shows in Unread again, as it does when an Item joins it, and a merge can bring back several Read Members at once.
- Two matching Items processed within seconds of each other can still miss each other, since neither is in the vector index yet: about 10 of the 51 separated pairs in the sample. A later Item that matches both joins them.
- One wrong match can now join two Stories, not just add one Item, so lowering the threshold carries more risk than before.

## Considered Options

- **Deleting the absorbed row.** Rejected: the item worker's role can't delete rows, and a worker holding the old ID would have nowhere to go.
- **Merging in the nightly rescore.** Rejected for now: a Story could stay split for a day. It could be added later for the Items that miss each other on arrival.
- **Keeping the largest Cluster.** Rejected: it disturbs the grid less, but sizes change, so two workers could merge the same pair in opposite directions.
- **Bringing in loose Items without merging Clusters.** Rejected: simpler, and it covers most of the gap, but the trailer would still show as two Stories.
