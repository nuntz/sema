# Sema

A triage-first feed reader. Items arrive from subscribed feeds, live for a short window in a ranked grid, and disappear unless the user keeps them.

## Language

### Feeds

**Feed**:
One user's subscription to a source, together with their settings for it: tags, custom title, and mute state. Every Feed belongs to exactly one user, even when two users follow the same source.
_Avoid_: Subscription, source, channel, subreddit

**Connector**:
The kind of source a Feed reads: RSS (covering Atom and JSON Feed) or YouTube. Sema read Reddit until November 2026; Items Kept from Reddit stay in the Archive.
_Avoid_: Transport, provider, adapter, type

**Tag**:
A user-chosen label on a Feed. Tag views show only Items from Feeds carrying that Tag, and each Tag has its own Size cutoffs.
_Avoid_: Folder, category, group, label

**Mute**:
Stopping a Feed without removing it. A muted Feed is not fetched and its live Items disappear from every view until it is unmuted.
_Avoid_: Pause, disable, snooze, hide

**Feed Status**:
How a Feed is doing: ok, slowed after a fetch error, broken after repeated errors or after a day of being Refused, or muted. A Feed broken by refusals keeps being retried on the Refused schedule: when the source says to come back, otherwise after its Cadence or six hours, whichever is sooner.
_Avoid_: Health, state

**Refused**:
A fetch the source turned away because of who is asking or how often, not because the Feed is gone. A Refused fetch never slows a Feed and is simply tried again; only a Feed refused continuously for a day becomes broken.
_Avoid_: Rate limited, throttled, blocked, error

**Failing Connector**:
A Connector whose every non-muted Feed has failed its last two fetches or been Refused for six hours, which alerts the operator. It trips well before its Feeds turn broken, because one source going dark for everyone should be caught within hours, and it stays failing while those Feeds back off to a daily fetch.
_Avoid_: Dead connector, unhealthy connector, outage

**Cadence**:
How often Sema checks a Feed for new Items: hourly, every three or six hours, or daily. Cadence follows how often the Feed actually publishes unless the user pins it.
_Avoid_: Interval, poll rate, frequency, schedule

**Link Item**:
An Item that points at something Sema is not meant to extract, so having no body is normal and not a failure. A Bluesky post without an external link is a Link Item, and so is every Item of a Link Feed.
_Avoid_: Pointer, stub, headline-only item

**Link Feed**:
A Feed whose Items are all Link Items, judged from its recent history when the source cannot say per Item, such as an RSS feed of image posts. A Feed leaves the class when it starts carrying articles again.
_Avoid_: Aggregator, no-body feed, link aggregator

### Items

**Item**:
One post from one Feed. The same article arriving through two Feeds is two Items, which then form a Story.
_Avoid_: Entry, article, post, card

**Lead Image**:
The one image that stands for an Item: shown in its cell, at the top of its reader, and first in a Send. A Video Item's Lead Image is the frame YouTube publishes for it, which its Poster shows; ranking weighs every other Item's Lead Image.
_Avoid_: Lead (alone, which is a Story's), hero, cover, featured image, main image, thumbnail

**Original**:
The page an Item links to, at its source: the article, video or post Sema read the Item from.
_Avoid_: Source page, source (which is a Story's), article, link (for the page itself; its address, as copied or shared, is a link)

**Live Window**:
The seven days after publication during which an Item stays in the grid. An Item fetched late gets only what is left, and one published more than seven days ago never enters. Anything not kept by the end of the Live Window is gone.
_Avoid_: Retention period, queue, TTL

**Expire**:
What happens to an unkept Item at the end of its Live Window: it leaves the grid and is deleted. Removing a Feed makes its live Items vanish at once, while its Kept Items stay in the Archive.
_Avoid_: Purge, clean up, delete (as a user action)

**Republish**:
A Feed serving an Item that Sema already knows: the same entry ID again, or a new entry ID with a link that Feed has already served, even if the title or published time changed. The same link in two Feeds is two Items. A republished Item is ignored whether the original is live, kept, or has Expired, so an Item gets one Live Window and never returns to the grid.
_Avoid_: Duplicate, re-ingest, resurface

### Keeping

**Keep**:
The user action that makes an Item permanent. Keeping an Item always counts as a Boost; a Kept Item can never be Buried or neutral.
_Avoid_: Heart, favourite, save, star, archive (as a verb)

**Unkeep**:
The reverse of Keep. Unkeeping returns the Item to neutral feedback regardless of any Boost made before it was kept.
_Avoid_: Unheart, remove from archive

**Kept Item**:
An Item the user has kept. It survives the Live Window and cannot re-enter the grid if its feed republishes it.
_Avoid_: Hearted item, archived item, favourite

**Archive**:
The user's collection of Kept Items. Only a noun: the place Kept Items live, never the action of putting them there.
_Avoid_: Favourites, saved items, library

### Triage

**Read**:
The state of an Item the user is done with, whether they opened it or paged past it. Read never influences ranking and lapses with the Live Window.
_Avoid_: Seen, cleared, dismissed, skipped

**Clear**:
Emptying the grid of everything already loaded, so only what arrives afterwards shows. Clearing marks nothing Read by itself; marking the rest Read is a separate choice made with it. Dropping a Scope is not a Clear.
_Avoid_: Dismiss, hide, archive (as a verb), clear (for leaving a Scope)

**Reader**:
The full-screen view of one Item, which owns the keyboard and the back button until it closes. Opening an Item in the reader marks it Read. The reader is not an Overlay; Overlays open over it.
_Avoid_: Article view, detail view, viewer, modal

**Next**:
Moving the reader to the Item after the open one in grid order, Read Items included. In the Archive it walks Kept Items.
_Avoid_: Next unread, skip, forward

### Grid

**Front Page**:
The live grid in interest order, where Stories and single Items interleave by rank; a Tag Scope keeps its Stories. Chrono order and the Archive are plain Item lists and never contain Stories.
_Avoid_: Feed, timeline, home, grid (when Stories are meant)

**Chrono order**:
The live grid newest published first, labelled "Latest" in the UI. It never contains Stories.
_Avoid_: Newest first, chronological, timeline

**Scope**:
The one Tag or Feed the grid is currently restricted to, if any. A user has at most one Scope at a time, it is remembered between sessions until it is dropped (Show all feeds) or its Tag or Feed is gone, and a Feed Scope always shows Chrono order.
_Avoid_: Filter, tag view, feed view, selection, clear (for dropping a Scope)

**Window**:
The arrival range the grid shows: Items fetched Today, Yesterday, or at any time in the Live Window (All), whenever they were published. The Window is chosen per session and combines with Scope and with showing unread Items only.
_Avoid_: Date filter, range, period, Live Window (which is retention, not display)

**Filter**:
The order, Window and unread-only choices taken together, as the phone shows them in one summary and one sheet. A Scope is not part of the Filter.
_Avoid_: View, display settings, Filter (for a Scope)

**Departure**:
A Filter choice the user made away from the launch defaults (Front Page, All, unread only), such as Today or With read. The filter summary names only departures; a Feed Scope's forced Chrono order is not one, since the user didn't choose it.
_Avoid_: Change, override, non-default

**Size**:
The visual weight of a cell on the grid: small, medium, or large, cut at the 60th and 90th percentile of the user's scores. A Story is never small.
_Avoid_: Tier, rank, priority

**Cluster**:
A group of live Items that cover the same thing, joined by embedding similarity or a shared URL. An Item joins a Cluster when it is close enough to any existing Member published within 72 hours of it, so a Cluster can outlive that window by chaining. It brings in every other Item it is close enough to, and when those belong to several Clusters, they **merge** into the oldest.
_Avoid_: Story (until it has two Sources), group, thread, dedupe set; consolidate, combine (for merge)

**Loose Item**:
A live Item in no Cluster.
_Avoid_: Unclustered, orphan, single, stray

**Judge**:
What decides whether a Loose Item reports the same event as a Nearby Cluster, when the two are too far apart for the Item to join by itself.
_Avoid_: Model, classifier, LLM, matcher

**Nearby Cluster**:
A Cluster the Judge considers for a Loose Item: it has at least two live Members, and one of them is among the Item's 20 most similar Items, was published within 72 hours of it, and has a similarity of 60 or more but too low for the Item to join.
_Avoid_: Candidate, similar Cluster, match

**Shown Member**:
A Member of a Nearby Cluster that the Judge's questions list: every live Member when there are 5 or fewer, and otherwise the oldest and the 4 newest.
_Avoid_: Sample, representative, displayed Item

**Verdict**:
The Judge's answer for one Loose Item and one Cluster.
_Avoid_: Decision, match, score, rating

**Rule**:
One of the three ways being compared, A, B and C, to decide from an Item's Verdicts which Cluster it would join, if any. Each decision is only logged.
_Avoid_: Policy, mode, strategy

**Verdict log**:
The records of what the Judge found and answered and what each Rule would decide, one for each Loose Item with a Nearby Cluster, kept for 14 days. Nothing in Sema reads them.
_Avoid_: Judge log, history, audit log

**Story**:
A Cluster with two or more Sources. Only Stories appear on the Front Page; a single-Source Cluster shows as separate Items.
_Avoid_: Cluster (once it qualifies), topic, event, bundle

**Member**:
An Item that belongs to a Cluster. Marking a Story read marks every Member. Opening a Story, from its cell or by its Lead's Source in a reader's "Also covered by" line, marks it read; opening a Headline, from either place, marks only that Member read (#123).
_Avoid_: Child, entry, duplicate

**Lead**:
The Member that stands for its Story: highest score, then media, then extraction quality. Boost, Bury, Keep, and Open on a Story act on the Lead only.
_Avoid_: Primary, representative, head, founder

**Headline**:
A Member other than the Lead, shown under it as a title line.
_Avoid_: Sibling, related, secondary

**Shelf**:
The full-width strip under a desktop grid row holding the Headlines an L Story's cell doesn't show, opened by the cell's "+N more". The grid has one Shelf open at a time; a phone has none, and lists the Headlines in the cell (#241).
_Avoid_: Drawer (which is the Feeds drawer), panel, tray (which holds a text cell's actions), expanded cell

**Source**:
A distinct feed among a Cluster's Members. Source count decides whether a Cluster is a Story and lifts a Story's rank.
_Avoid_: Feed (in this sense), outlet, publisher

**Cursor**:
The Item or Story the grid's keys act on. Moving the mouse over a cell moves the Cursor there; a cell that scrolls under a resting mouse doesn't take it.
Its **Cursor ID** is the Item ID, or `story:<id>` for a Story (`web/src/cursor.ts`); the grid also mounts its cells by Cursor ID (#82).
_Avoid_: Focus, selection, highlight, active cell

### Search

**Match**:
An Item whose title or summary contains every word of the query.
_Avoid_: Hit, result (for this group)

**Near Match**:
An Item Search finds by the meaning of the query, or by a picture the query describes, without its words.
_Avoid_: Related, semantic result, fuzzy match

### Overlays

**Overlay**:
A surface opened over the grid or reader that owns the keyboard and the back button while it is on top. An Overlay closes with Escape and with the key that opened it, except an Overlay holding a text input, which closes with Escape only.
_Avoid_: Modal, dialog, sheet, popup, panel

**Peek**:
An Overlay that shows an Item's images over the grid or its reader, or Plays a Video Item over the grid, without marking the Item Read. Only a Peek over the grid can Flip. A Peek on a Story acts on the Lead.
_Avoid_: Lightbox, preview, image viewer, gallery, player overlay

**Similar**:
An Overlay listing the Items closest to one Item in meaning or image, live or Kept, leaving out that Item's own Story. Opening one of them leaves it.
_Avoid_: Related, related items, related coverage, neighbours, panel

**Flip**:
Leaving a Peek for the reader of the same Item. Flipping a playing Video Item keeps its playback position.
_Avoid_: Open, expand, go to article

### Feedback

**Feedback**:
The user's current Keep, Boost, or Bury choice for an Item. Keeping always implies a Boost; Unkeep returns the Item to neutral. Story feedback acts on its Lead only.
_Avoid_: Rating, vote, reaction

**Signal**:
Explicit feedback the user gives on an Item: a Boost, a Bury, or a Keep. A Signal on an Item always outweighs any Behaviour on the same Item.
_Avoid_: Explicit feedback, vote, rating

**Behaviour**:
Implicit feedback inferred from what the user does with an Item: opening it, dwelling on it, clicking through, or sharing. Behaviour only ever counts in an Item's favour.
_Avoid_: Events, reading behaviour, implicit feedback, engagement

**Boost**:
Explicit feedback that the user wants more Items like this one. A Kept Item is always Boosted.
_Avoid_: Like, upvote, heart, +1

**Bury**:
Explicit feedback that the user wants fewer Items like this one. Never applies to a Kept Item.
_Avoid_: Dislike, downvote, hide, -1

**Feed Lean**:
How far a Feed's Items start ahead of or behind other Items in ranking, learned from the Signals on its recent Items.
_Avoid_: Prior, feed score, weight, bias, boost

**Reason**:
Why Sema ranked an Item high on the Front Page: the Boosted Item it most resembles, or its Feed's Lean. An Item with a Signal has no Reason; its Signal speaks for it.
_Avoid_: Why, explanation, hint, because-line

### Video

**Video Item**:
An Item whose link is a YouTube video, whichever Feed it came from. A Reddit post that links to YouTube is a Video Item; a Reddit-hosted video is not.
_Avoid_: Video, YouTube item, clip, embed

**Poster**:
The thumbnail card that stands in for a Video Item's player until the user Plays it.
_Avoid_: Facade, placeholder, thumbnail, preview

**Play**:
The user action that starts a Video Item's video inside Sema in place of its Poster. Playing is Behaviour, counted like a click-through. Pausing and resuming a Played video are not Plays and are never Behaviour.
_Avoid_: Watch, embed, autoplay, open

**Dock**:
The small corner frame where a Video Item keeps playing after its Peek or reader goes away. At most one Video Item is Docked at a time, a Dock is not an Overlay, and Docking never changes whether the Item is Read. While an Overlay is open, the Dock answers only to its own buttons, and using them never closes that Overlay.
_Avoid_: Mini player, picture-in-picture, PiP, float, popover, corner player

**Expand**:
Leaving the Dock for the surface the Video Item was Docked from: its Peek or its reader. While another Item's reader is open, Expand opens the Docked Item's reader in its place instead.
_Avoid_: Restore, maximise, un-dock, reopen

### Sending

**Send**:
The user action that pushes one Item to their Destination, on demand. Sending counts as Behaviour, like sharing, and never Keeps the Item. A Send on a Story acts on its Lead. Sending the same Item again is allowed.
_Avoid_: Forward, push, export, share (for this action), webhook (as a verb)

**Destination**:
The single address a user has chosen to Send Items to, with its signing secret and button label. Each user has at most one Destination, and Sema says nothing about what the Destination does with an Item.
_Avoid_: Webhook, target, integration, endpoint, receiver
