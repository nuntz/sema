# Coding Standards

Rules a reviewer applies to a diff. Mechanical rules live in tooling (`make check`, `make e2e`); what is here needs judgement, or is a contract whose test covers only part of it.

## UI contracts

UI code must follow `DESIGN.md`: its tokens, type roles and named rules. The contracts below are the parts with fixed measurements.

These hold for the grid and reader headers, the phone reader, the Peek, and grid cells. Rules marked _(e2e)_ are asserted by `web/e2e/header.e2e.ts` unless their section names another spec; check the rest by reading the diff, and extend that spec when a change touches a rule it doesn't cover.

### Desktop headers (724px and wider)

- Grid and reader headers sit on a 56px shell with 20px edge padding, a 60px brand slot, and a 2px bottom band. _(e2e: shell height, edge padding, band)_
- The reader read-progress gauge is 2px, inside the header band, centred on the article measure, and quiet by default. _(e2e: size and position)_
- At 1200px and wider, reader identity aligns to the 640px article measure; below 1200px the shim collapses. _(e2e: alignment, from 1280px)_

### Header text and icons

- The scrolled header title is the one sans-serif text in the header; all other header text stays mono. _(e2e)_
- Trailing icons navigate elsewhere; leading icons act on the current item.
- Under a coarse pointer every header control keeps its drawn size and takes a touch target of at least 44 by 44px that no neighbour's target covers: the icons, theme toggle, clear-Scope ×, Scope chip, filter summary, segments and Unread switch, from 431px up. Search and Feeds & settings, which end the icon run, reach outward over free space so the icons between them sit 7px apart. _(e2e: 431, 723 and 859px, and 1280px with and without a Scope)_
- The header, the Tag strip and the More sheet take `user-select: none` and `-webkit-touch-callout: none`, so a long press on a control selects nothing; the reader's text stays selectable. _(e2e: user-select)_

### Grid header below 860px

- It carries the active Scope chip and a filter summary, with a 52px tag strip under it. The strip collapses on scroll; the header never does. _(e2e: the collapse)_
- At 430px and below, the grid header is 44px.
- At 430px and below, the open Scope picker fills the header row in place of the header tools; its field and every option row are at least 44px, and a Tag stays on one line, ending in an ellipsis if it must. _(e2e)_
- The filter summary is the one raised control in the trailing group; Search and More are bare glyphs. _(e2e)_
- The filter summary names only what differs from the launch defaults (Front Page, All, unread only), so at the defaults it is its icon and count, and with Unread off it says "With read". When the row runs short, its words yield before the Scope chip shrinks, so at 320, 360 and 390px at least 10 characters of a Tag or Feed Scope's name show beside the icon and a three-digit count. _(e2e: `filter-summary.e2e.ts`)_
- In the Archive, a bone "Archive" control with a × takes the filter summary's slot below 860px (from 860px, the segments' slot) and gets no Scope cell; its × returns to the live grid and keeps the Scope. Its word yields before the Scope chip shrinks, down to the Archive icon and the ×, so the 10-character rule above holds beside it, and under a coarse pointer its × takes a 44px target at every width. _(e2e: `archive-control.e2e.ts`)_
- From 431 to 859px the first control after the brand slot starts the 24px brand-to-next gap past it, so the wordmark is never covered; with Search open the filter summary leaves the row and the field takes the room left, so no control overlaps another. _(e2e: 431, 723, 724 and 859px, with a Scope set and with Search open)_

### Phone reader and Peek

- The phone reader has a 44px translucent nav bar and a toolbar sharing one material, with 0.5px hairlines and content scrolling under both.
- The phone reader and Peek bars add 16px below the top inset to clear the system edge blur.
- Phone reader content starts 16px under the nav bar, the same air the bar leaves under the status blur. _(e2e)_
- The phone reader toolbar sits 12px into the home-indicator inset.
- The Peek is a media surface: its bars, controls and caption stay dark in both themes and at every width. _(e2e: `lightbox.e2e.ts`)_

### Grid cells

Front Page, Chrono, Scope and Archive cells share one anatomy (#48). Phone heights live in `web/src/layout/justified.ts`; _(e2e)_ here means `web/e2e/front-page.e2e.ts`.

- A phone is narrower than 724px, the one phone edge for the chrome and the grid (#86). A phone grid is a grid narrower than 724px (`phoneGridMaxWidth`), measured on the grid, not the viewport; the viewport's phone edge (`phoneViewportMaxWidth`), which the headers, reader, lightbox, Dock, sheets and type scale follow, has the same value but is measured on the viewport, so a classic scrollbar can leave a phone grid under desktop chrome in a 724–739px desktop window, which is accepted. Every `styles.css` width query is at that edge (723/724px) or a named step (430, 520, 859, 1199/1200px), and TypeScript builds its edge queries and `sizes=` hints from `phoneViewportQuery`, never a literal width. _(unit: styles.css viewport phone edge; e2e: the chrome and the grid switch together on a touch device)_ Grid computes `phone` once through `gridFrame`, hands it to `justify`, and sets `.mobile-refined-grid`, which the grid's phone CSS keys on; the Scope cell's copy takes `phone` from Grid too (#85). _(unit, e2e; unit: styles.css grid edge)_
- Phone rows sit 12px from each side with 8px gaps; desktop rows, 16px. Every L Item is a full-width 168px row; M and S Items sit two-up in equal widths, 150px when either is M and 124px for two S; a trailing single keeps half width. _(unit)_
- A phone L Story is a full-width 200px Lead plus a 52px strip per shown Headline; an M Story sits two-up like an M Item. An M Story's Source count ends its feed line on a phone and on desktop, since a narrow desktop M band has no room for it beside the Signal markers, the corner and the Peek (#87); an L Story shows it at the top left. `--story-strip-h` and `mobileStoryHeadlineHeight` state the same 52px. _(unit, e2e)_
- Desktop row geometry belongs to `justified.ts`: a cell change keeps its rows and the Story Lead's 126px image floor, so only measured copy grows a Story row. _(e2e: Story Lead floor)_
- An image cell is a media surface: the photo covers the cell, the title and feed name sit on the title scrim at the bottom, and the age and unread dot sit top right. Scrim, title, corner and the controls over the photo (Kept marker, Peek, actions, Signal markers) use media tokens in both themes, while a text-only cell's controls follow the page theme (#98). A Lead Image that fails to load, on an Item or a Story, is hidden over the dark media surface and keeps the cell's geometry (#96). _(e2e)_
- A text-only cell (no `media_url`) starts its title at the top, fits its summary to whole lines through `web/src/ui/summary-fit.ts`, and ends on one line of feed name, age and unread dot. It uses page surface tokens. _(e2e)_
- A cell reserves space for a control (the why-line, top-band clearance, a title clamp) only while that control shows, on every cell type. Key the rule on the control (`:has(...)`), not on the cell type, so moving the control frees its space: #84's text Stories kept band padding and a title clamp for a Source count that had moved to the feed line.
- Every part of a cell's feed line takes the feed name's type and colour, Signal states included. _(e2e: feed line type)_
- In All a Read cell keeps its look, and its feed line ends on "✓ read", image cells included. On a phone two-up cell or a desktop S the check glyph stands alone, so the feed name keeps its width, and the cell's Open label says "read" (#98). _(e2e)_
- On a phone grid a cell's feed name is plain text, since it lies inside the Open area; Scope by Feed is the long-press sheet's "Show only {Feed}" row. Desktop keeps the feed-name button (#97). _(e2e)_
- No top-band control (corner, markers, actions, Source count, Peek, a video's Play) covers copy, meets another control or leaves its cell, in any cell type and top-band state, at rest, under hover and under the keyboard Cursor, on the Front Page and in the Archive, at 320px, just below and at the phone edge on the viewport (723 and 724px viewports, from `phoneViewportMaxWidth`) and on the grid (723 and 724px grids, from `phoneGridMaxWidth`), and at 960 and 1440px. _(e2e: every top-band state)_
- A Boost or Bury shows as the top-left marker, plus the why-line on M and L cells; the corner holds only the age (or time-left marker) and the unread dot, under hover and the Cursor too (no cell shows a rank), and the cell's Open label speaks the Boost or Bury. On a desktop photo too narrow for the full action row (`fullActionRowWidth`), the marker is still the pressed Boost or Bury, with only the inactive actions moved into More (#96), and a Kept cell keeps its pressed Keep beside it, with no Kept marker of its own (#93). A desktop text-only cell as narrow, Item or Story, while its band holds the time-left marker, moves its actions into More the same way, and the marker stays under hover and the Cursor (#93). Where the band left of the corner (and of the Peek or a video's Play) can't hold that compact row, the row wraps under its first button, so More, and any pressed marker that doesn't fit, sits below rather than meeting the corner (#93). A desktop S cell's row holds no Keep, so its Kept marker sits under the row and stays under hover and the Cursor. An S cell, a phone two-up M cell, Item or Story, and a desktop M cell narrower than the full action row (`fullActionRowWidth`) use the compact time-left marker (`compactExpiry`: "2h", "now"; the full marker and the Open label keep the sentence), and its image-cell title drops to two lines while the Signal marker shows. On a phone a Kept cell's marker is the Kept chip, since Keeping always Boosts, so no Kept marker stacks under it; an Archive cell shows no Signal and keeps its lone Kept marker. _(e2e)_
- The Archive band: an Archive cell's Kept marker sits in the corner, then its kept age ("kept 12d") in one flow, so the Peek's offset moves both. Where the band is narrower, the age takes a fitted form, and these are the contract, not defects (#93): a cell that would take the compact time-left marker (`compactExpiry`) drops the word, "12d"; a text-only Archive cell's corner holds the marker alone, its age staying on the bottom line; a desktop S Archive video cell whose band holds the Play shows no age, only the marker. _(e2e: every top-band state)_
- A video's Play (48px, 40px on S, `--video-play-size`) is centred in the part of the photo between the top band and the title. Where that part is under the Play plus 8px of air either side (64px, 56px on S), as on a phone, the Play takes the Peek's place, top right, at the Peek's size, since a video cell has no Peek (#95). _(e2e: every top-band state; `grid-lightbox.e2e.ts`)_
- On a desktop text-only cell, the action row sits on a tray of the cell's own surface, so it covers the title's start only while visible. _(e2e)_
- The line under an Archive cell's title is the feed name alone, whatever Sema stored for the Item. _(e2e)_
- `?grid-images=off` is a memory experiment, not a reader setting: it keeps every cell's geometry, image boxes included. _(e2e: image-free grid)_

### Safe areas and the installed iOS app

- Every header adds the top safe-area inset above the heights above. _(e2e)_
- In the installed iOS app, the root background matches the bar on top, because iOS tints the status bar from it. _(e2e: standalone tint)_

## Web

- Every unread count shown while Reads are optimistic comes from `createUnreadCounts`' optimistic per-Feed counts; a count display never applies Read's adjustment itself, so the Scope cell, Tag chips and Scope picker can't disagree (#32).
- A class that skips an entrance with `animation: none` stays on for as long as its element is mounted: removing it restarts the keyframes, as a swipe once restarted the reader's slide-in under the finger. A setting that changes mid-visit, such as how a surface leaves, gets its own class (#88).
- Reader behaviour that App state decides, such as how the reader came in or how it leaves, is tested through the App, as the `openGrid` specs do; `web/src/e2e/header-fixture.tsx` passes the Reader fixed props, so its swipe specs can't see App state (#88). A fixture spec stands in only where the fixture builds that state as App does, as its input modality does for the reader's image lightbox; it covers Reader's wiring, not App's, so its PR names the App wiring left untested (#90).
- A change that must keep grid geometry is proven by a browser test measuring rendered rows, as in "desktop Story Leads keep master's image floor and Headline counts"; `justified.test.ts` injects measured heights, so it can't see a cell that reports a different one (#48).
- A CSS rule that sets a property on a cell element is checked against every other rule setting that property on that element, and its test covers the states those rules key on: #55's hover tray set the action row's `top` and lost to `:has(.expiry-pill)` rules no test held.
- A test of layout that switches at a width edge checks just below and at the edge, with widths built from the edge's constant (`phoneGridMaxWidth`, or `web/src/viewport.ts` for the viewport's edge and steps), plus the narrowest cells on each side; a grid edge is sized on the grid, since a scrollbar narrows it. A contract names the widths its test checks; `bun run lint` rejects a `width` compared to a literal (`web/biome-plugins/no-literal-width-edge.grit`). Fixed width lists missed #84's 620–723px band and #87's narrow desktop grid.
- A component prop that decides a documented rule, such as whether a surface may move, is required: an optional one lets a caller skip the rule silently, as the More sheet slid in by key while the filter sheet passed `mayAnimate` (#100).
- A surface placed against another reads that surface's own custom property for the size it clears, never a number copied from its rules: the "N new" pill's lift copied the Dock's and toasts' heights, so resizing either would have let the pill cover it again (#100).
- Behaviour that depends on the Window is tested in Today or Yesterday, with an Item fetched on a different day from the one it was published, as in `web/src/unread-counts.test.ts`: All holds every Item, and a same-day Item can't tell `fetched_ts` from `published_ts` (#46).

## Items

- Behaviour that changes when the Live Window ends (Republish, Read, Keep and Unkeep) is tested after the Item Expires as well as during its Live Window, by advancing the store's injected clock, as in `TestRepublishAfterTheLiveWindowIsIgnored`.

## API

- Each Lambda instance caches a user's Read markers, Feed lists and Stories, and concurrent requests land on different instances. That caching lives only in the Request snapshot (`cmd/api/internal/requestsnapshot`), which checks each cached kind against its version row (ADRs 0005–0007). New cached per-user state becomes another kind there, with no protocol code of its own. A store write to state a version guards (Read markers, user Feed edits, Signals, Keep state) runs inside `change` (`internal/store/version.go`), which bumps the version. A render the snapshot caches reads the state its versions cover strongly consistent, because an eventual read can return a value older than the version it is cached under; uncached handler reads may be eventual. Test a kind at the module's interface with two Caches over one DynamoDB Local table, aging entries only through the injected clock, as in `cmd/api/internal/requestsnapshot/read_test.go`, and add one two-server handler regression per bug, as in `cmd/api/read_instances_test.go`. A bug DynamoDB Local can't reproduce, such as a stale eventual read, instead gets a store test asserting `ConsistentRead` and a fake-store handler test asserting the render uses that read, as in `TestStoriesRenderFeedbackReadStrongly`.

## Flaky tests

- A change to how a test measures (garbage collection, waits, retries, settle loops, sampling) or to its bounds needs evidence in the PR that a deliberately injected bug still fails the test: the output of `scripts/expect-red.sh`, which fails unless the test ran and went red (#58). The plant breaks the behaviour the changed step guards, and its output shows the test failing at or after that step; a plant that fails an earlier assertion proves nothing about the change (#68). A change to when a script-driven animation's frames land, such as `animatePageScroll`'s clock, also needs the output of `scripts/load-compare.sh` against the code it replaces, because frame timing that passes one run at a time can fail on a busy machine (#63).
- A loop that waits for a value to settle fails with the readings it saw once it hits its cap.
- A test that resizes a rendered grid waits with `resizeGrid` (`web/e2e/grid-resize.ts`) before reading it, and a layout predicate fails on a detached or zero-size element, whose all-zero rects satisfy every `<=` (#57).
- A test that asserts a scroll lands exactly on a scroller's bottom, the grid's or the reader's, reads the extent with `settledScrollExtent` (`web/e2e/scroll-extent.ts`), since a height measured after the test's last wait, such as the grid's top slot, can still move it (#83).
- An e2e step proving something did not happen is followed by a step whose visible result would differ had it happened, including from every state the bug passes through; an assertion made straight after the action passes before the effect lands. It first polls for the trigger's visible result, so it can't pass on a run where the trigger never fired, and a plant that removes the trigger fails at that poll (#82: a remount test that never checked that the Lead's measurement had moved a row). For a video player, log its states with `logPlayerStates` (`web/e2e/youtube-stub.ts`, which says why) and check that none came before a later command's, such as a seek's buffering (3); when the app has no command to send, `seekPlayer` posts one from the page (#59, #60). A log proving a page made no requests is cleared only once the page before it has unloaded (`page.goto("about:blank")`), since a page being left still requests while the next one loads (#67). Fixed sleeps fail `bun run lint` (`web/biome-plugins/no-fixed-sleep.grit`).
- An element with an exit animation still matches its locator until it unmounts, so a check that it opened or stayed open asserts its open state, not its presence: the reader through `openReader` (`web/e2e/reader.ts`), which `bun run lint` enforces (`web/biome-plugins/no-closing-reader-visible.grit`). #69's test passed on the reader leaving after Escape, hiding for a hundred runs a click that opened nothing.
- A spec reads page state with `expect.poll(() => locator.evaluate(…))` rather than once; `bun run lint` rejects the inline `expect(await locator.evaluate(…))` form and any `expect(…)` reading `locator.boundingBox()` (`web/biome-plugins/no-one-shot-evaluate.grit`, #88), but not a read stored in a variable first or made inside a helper, so poll for the condition that makes such a value final. A poll that runs a side effect repeats it on each retry, so fire the effect once outside the poll. Before measuring something the app measures first, such as a Story row that grows when its Lead's height lands, wait for the app's marker (`data-lead-measured`, `data-layout-width`/`-height`) (#58).
- A settle poll observes the value it then checks, or waits with `animationsFinished` (`web/e2e/animations.ts`); a proxy that converges sooner, such as a 20px gap beside a 960px width, passes on an animation's tail. `SEMA_E2E_STRESS=animation` makes that fail on demand (#62).
- A step proving a surface moves in place holds the timeline (`animationTimeline`) and polls `startedAnimations` (`web/e2e/animations.ts`) for the whole list of what it started, with `except` naming only motion that isn't the surface's. Checking chosen properties covers the motion its author knew of: #89's first test missed the Lightbox chrome's CSS entrance, and the list then found the Dock's `bottom` transition still running on a key Dock that #88's test passed. The list holds only what the step renders, so the step shows the surface's optional parts, such as a caption, a counter or nav: #89's Peek spec opens on a lead image, which never has a caption, and passed while a key open faded the caption in (#90).
- A test that passes after using more than half its timeout fails with its duration and timeout (`maxTimeoutShare`, `web/e2e/test.ts`), so a creeping test fails in every run rather than as a timeout on a busy machine. Make it faster or split it; raising its timeout hides the next creep (#65).

## Docs and decisions

- `RUNBOOK.md`, `README.md` and ADRs describe what is in the tree. A doc that cites a package, stack or job the diff doesn't contain is ahead of the code: hold it back, or mark the ADR proposed.
- A `GLOSSARY.md` definition the diff relies on describes what the code does; when they disagree, the diff corrects whichever is wrong (#46).
- A new name for a domain concept uses its `GLOSSARY.md` term rather than one of its _Avoid_ synonyms, and a concept the glossary lacks gets an entry in the same diff. Names that ship outside the code (an index, metric, alarm or log field) cost a migration to rename, so check those hardest; #74 nearly named an index `feed-health` against Feed Status's _Avoid: Health_.
- A rule that changes in one doc changes everywhere it is stated, including code comments that restate it, which cite the issue that set the rule, so search for that number (`#84`) as well as the wording; AGENTS.md, RUNBOOK.md and README.md must not contradict each other.

## Fixes

- A fix to code that is duplicated elsewhere fixes every copy in the same diff, or folds the copies into one: search beyond the diff for the pattern it fixes. The pattern is the code's shape, whatever element or module it reads: #83 fixed a one-shot `maxTop` read on the grid, and both reviewers passed over the same read on the reader as not the grid. `3237796` backed off throttled keys in one of three copied BatchGetItem loops, and the other two kept retrying at once until GET /stories returned a 500 (#73).

## Deletions

- A deletion also removes the struct fields, flags and branches that only the deleted code wrote: trace each field the deleted code set to its remaining writers, and delete the field, with whatever forwards it, when none is left. `deadcode` in `make check` finds unreachable functions, not fields that are still read but never written; #79 left `domain.Entry.PostType` and `ExternalURL` forwarded empty by the feed worker after the Reddit Connector went. The same goes for reads: an attribute in a `ProjectionExpression` that only the deleted code read goes too, since nothing checks the string; #47 left `item_sk` in `ItemKnown`'s identity projection. A deleted CSS rule's selector is searched in every component first, since one selector can style markup elsewhere: #55 dropped `.cell-meta em` with the Archive tag, and it also styled Search's similarity chip.

## Backfills

- A backfill that deletes or rewrites rows names every reader of those rows and has a test per reader showing its output is the same after the run as before. For a Feed, that means the API's overlay (`domain.PresentWithFeed`), Send (`feedFields` in `internal/send/payload.go`), Search and ranking. Send's test is `TestItemPayloadOfAKeptItemIsUnchangedOnceItsFeedIsRemoved`. The #78 removal nearly dropped Send's `feed.url` and `tags`, which only the Feed row held (#75).

## Wizards

- In a `/wizard` script such as `scripts/setup-deploy.sh`, everything above the STAGES marker is the shared library: stages change, the library doesn't.
