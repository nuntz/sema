# Known Items are remembered forever in a marker separate from their identity

An Item gets one Live Window: a Republish is ignored even after the original Expires, whether or not it was Read. Before this, the `D#` identity row expired with the Item, so a feed that re-dated an entry, or left it undated so it took the fetch time, brought it back as a new unread Item once the Live Window ended.

`D#` can't carry this memory. Readers treat its expiry as "this Item is live", and a `D#` with no expiry already means a Kept Item pointing at its `A#` row. So a separate known marker, `KNOWN#<item-id>`, which never expires, is written in the same transaction as the Item, and dedupe tests that marker. `D#` keeps its meaning and its Live Window expiry. Unkeep, which deletes `D#` once the Live Window has passed, writes the marker in the same transaction, so a Kept Item never leaves without one.

Some publishers send an article again under a new entry ID, and the Item ID is a hash of the Feed and the entry ID (or the link, for an entry without an ID), so the known marker alone let it in as a second Item. In nine days of data, two Feeds did this to 123 articles (#236). A second marker, the link marker `KNOWNLINK#<hash of Feed ID and link>`, therefore remembers each link a Feed has served. It is written in the same transaction as the Item and never expires either, and an entry is ignored when its Item ID or its link is known. The link is the one the Feed gave, fragment included, so changelog entries at `page#v1` and `page#v2` with their own entry IDs stay two Items (without entry IDs they share an Item ID, which leaves the fragment out), and the same link in two Feeds stays two Items. An entry without a link has no link marker and is matched by Item ID alone.

The item worker writes the marker after the fetch, so the feed worker also skips the second of two entries with one link in the same fetch. Only an entry it queues claims a link. If two still reach the item worker, the transaction refuses the second.

A changed published time does not let such an entry through, and neither does a changed title.

## Considered Options

- **A fixed lifetime** such as 30 days after first ingest. Rejected: an undated entry that a feed keeps listing passes the age gate on every fetch, so it would come back after every lapse.
- **A sliding lifetime** renewed whenever a fetch still lists the entry. Rejected: the feed worker would write on every dedupe for as long as Sema runs, and an entry that dropped out of the feed for longer than the grace period would come back. Storage for markers that never expire is negligible at this scale.
- **Extending `D#` instead of adding a marker.** Rejected: every reader that treats `D#`'s expiry as liveness, plus Unkeep and identity reconciliation, would have to change meaning.
- **Ignoring a known link only while the published time is unchanged.** Rejected: Feeds re-date entries, which is why this ADR exists, so it would reopen that case. It would also have left 47 of the 123 articles unfixed.
- **Changing the Item ID formula**, to the link or to the entry ID without its suffix. Rejected: every entry that Feeds still list would come back as a new Item, and one of the two Feeds uses random entry IDs, which have no suffix to strip.

## Consequences

- Known markers and link markers stay when a Feed is removed and when an Item is Unkept. Re-adding a Feed shows only entries Sema does not know.
- Items written before known markers existed have none. For 7 days after the deploy (2026-11-14 02:54 UTC), the feed worker's dedupe check wrote one when it found a live `D#` without a marker. This was a temporary, bounded exception to the rejection of writes while deduping, and it was removed on 2026-11-21 (#47): by then every non-Kept Item from before the change had Expired, and Kept ones get their marker at Unkeep. The fill could not cover an entry the dedupe check never saw during those 7 days, such as one in a feed that answers 304 Not Modified throughout, or one dated older than the Live Window until after its original Expires. Such an entry can still come back once. Dedupe still treats a live `D#` as known, which covers a Kept Item from before the change until it is Unkept.
- An Item keeps the first headline and the first stored body when its article is sent again under a new entry ID, as it already did when a headline changed under the same one.
- A Feed that gives every entry one link keeps only its first entry. Each entry the feed worker skips because of its link is logged and counted per Feed, and the `republished-by-link` saved query reports both the skips and the distinct entries.
- Items written before the link marker (#236) have none, and there was no backfill. An article from before that deploy can come back once under a new entry ID. For a Kept Item that can happen at any time, including after Unkeep, which writes the known marker but not the link marker.
- Rejected entries are not covered: they never became Items, and they are retried after their failure identity expires. They are remembered by entry ID only, so one that comes back under a new entry ID is retried at once.
