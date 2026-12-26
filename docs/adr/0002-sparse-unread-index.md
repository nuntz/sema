# Unread pages query a sparse index fed by a derived `unread_pk`

Read state lives in `R#` markers. Unread interest pages used to read Items in score order and throw away the ones already Read, which costs more as the share of Read Items grows. Now a live Item carries `unread_pk`, a derived copy of its unread status. Only unread Items have one, so only they appear in the sparse `unread-by-score` index, and the unread lists named below query that index directly.

## Which lists read it

- **Interest order, unread only**, with or without a Scope: pages follow the index's own order.
- **Chrono order, unread only, with a Tag or Feed Scope** (#172): walking live Items newest first costs more queries the more Read Items there are (scoped Chrono requests, which may include some with Read Items, took up to 93), and its page budget could stop short of an unread Item. The index is in score order, so each request reads the user's whole unread set, however many index pages that takes, then filters, sorts by SK and applies the cursor. The unread set is small (59 Items when this was decided). An index in published order would save that read, but not enough to justify its writes and rollout.

Chrono unread lists without a Scope still walk live Items, because they can stop as soon as a page is full. Lists that include Read Items can't use the index.

Read markers still filter every page, because the index can briefly hold an Item that was just Read. No Read Item belongs in the index, so a scoped Chrono unread list returns no `read_anchor`; the empty state relies on `has_read`, which comes from the markers.

## Consistency

A marker and `unread_pk` change together in one transaction, conditioned on the live row existing. If they were separate writes, concurrent read and unread requests could interleave and leave an unread Item out of the index, where it would never show on unread pages.

The index is eventually consistent, so an Item just marked unread can be briefly missing from it. The UI keeps its optimistic state instead of reloading to confirm, because a reload could make the Item flicker out.

## Audit

A dry run of `cmd/backfill-unread-pk` audits index membership. With `--apply` it repairs any drift.
