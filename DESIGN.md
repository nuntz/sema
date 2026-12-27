---
name: Sema
description: Triage your feeds at a glance.
colors:
  marker-lime: "#d6f24b"
  marker-lime-hover: "#c8e63c"
  marker-lime-active: "#b9d72f"
  deep-marker: "#546b0b"
  marker-ink: "#12160a"
  bone: "#e8e6e1"
  bone-deep: "#4a4339"
  alarm: "#ff5f6d"
  alarm-deep: "#bb2c39"
  darkroom: "#0b0c0e"
  darkroom-base: "#060708"
  darkroom-sunken: "#101113"
  darkroom-raised: "#17181a"
  darkroom-hover: "#1f2124"
  darkroom-selected: "#2a2c30"
  darkroom-control-border: "#323335"
  darkroom-hairline: "#1c1d1f"
  chrome-on-paper: "#14161a"
  print-white: "#f4f2ee"
  print-grey: "#c7ccd3"
  print-mid: "#a8aeb6"
  print-faint: "#8b8f96"
  print-disabled: "#47494d"
  proof-paper: "#edebe6"
  proof-paper-sunken: "#e3e0d9"
  proof-paper-raised: "#ffffff"
  paper-ink: "#14161a"
  paper-ink-secondary: "#3d434b"
  paper-ink-tertiary: "#5c6169"
  paper-ink-faint: "#656a71"
  paper-control-border: "#c9c5bc"
  paper-hairline: "#dcd8d0"
typography:
  display:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "2.75rem"
    fontWeight: 500
    lineHeight: 1.14
    letterSpacing: "-0.02em"
  cell-lead:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1.6875rem"
    fontWeight: 600
    lineHeight: 1.12
    letterSpacing: "-0.018em"
  cell-l:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1.6875rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  cell-m-photo:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.012em"
  cell-m:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 500
    lineHeight: 1.25
  cell-s:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 500
    lineHeight: 1.25
  cell-headline:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.84375rem"
    fontWeight: 500
    lineHeight: 1.3
  body:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.45
  reading:
    fontFamily: "Newsreader, Georgia, serif"
    fontSize: "1.3125rem"
    fontWeight: 300
    lineHeight: 1.66
  reading-heading:
    fontFamily: "Newsreader, Georgia, serif"
    fontSize: "1.8125rem"
    fontWeight: 400
    lineHeight: 1.25
  wordmark:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    letterSpacing: "-0.02em"
  label:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "0.01em"
  label-regular:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1
rounded:
  hairline: "2px"
  xs: "4px"
  sm: "6px"
  control: "7px"
  md: "8px"
  cell: "10px"
  pill: "11px"
  sheet: "14px"
  dot: "50%"
spacing:
  cell-inset: "7px"
  phone-gap: "8px"
  phone-edge: "12px"
  desktop-gap: "16px"
  control-pad: "10px"
  header-pad: "20px"
  group-gap: "21px"
components:
  button-primary:
    backgroundColor: "{colors.marker-lime}"
    textColor: "{colors.marker-ink}"
    rounded: "{rounded.control}"
    padding: "0 15px"
    height: "34px"
  button-primary-hover:
    backgroundColor: "{colors.marker-lime-hover}"
  button-primary-active:
    backgroundColor: "{colors.marker-lime-active}"
  segmented:
    backgroundColor: "{colors.darkroom-raised}"
    textColor: "{colors.print-mid}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: "30px"
    padding: "0 14px"
  segmented-active:
    backgroundColor: "{colors.marker-lime}"
    textColor: "{colors.marker-ink}"
  tag-chip:
    textColor: "{colors.print-mid}"
    typography: "{typography.label-regular}"
    rounded: "{rounded.pill}"
    height: "22px"
    padding: "0 9px"
  grid-cell:
    backgroundColor: "{colors.darkroom-raised}"
    rounded: "{rounded.cell}"
  cell-label:
    textColor: "{colors.print-grey}"
    typography: "{typography.label-regular}"
    rounded: "{rounded.xs}"
    padding: "4px 7px"
  action-sheet:
    rounded: "{rounded.sheet}"
    padding: "7px 16px 12px"
---

# Design System: Sema

## Overview

**Creative North Star: "The Contact Sheet"**

Sema is a photographer's proof sheet for the day's Feeds. Frames sit edge to edge on a justified grid, the important ones printed larger, and the user goes down the sheet with a grease pencil, marking what to keep and letting the rest go. Interest is told by Size and position, so the chrome never has to shout: it is the dark border of the sheet, printed in small mono type like the edge print on film, with one marker colour reserved for what needs a mark.

The system is dense and quiet. Images and titles carry the page; controls are small, mono-labelled and tightly grouped, and stay out of the way until a hand or key reaches for them. Reading happens in a serif, Newsreader, at a comfortable 640px measure. Light and dark themes share one structure: the page turns from Darkroom to Proof Paper, but the header, the Peek and every image surface stay dark, because they are the frame and the darkroom, not the paper. Only the phone reader's bars turn with the page, since there the article is the whole sheet.

Motion is short and mechanical (90–220ms), follows the input that caused it, and never decorates.

**Key Characteristics:**
- A justified grid of image and text cells, with three Sizes (small, medium, large) as the main hierarchy.
- Dark chrome and dark media surfaces in both themes.
- One accent, Marker Lime, spent only on state: unread, active, focus, the primary action.
- Three typefaces with fixed jobs: Instrument Sans for titles, IBM Plex Mono for metadata and chrome, Newsreader for reading.
- Flat at rest. Only Overlays, menus and toasts cast shadows.

## Colors

A near-black and warm-paper neutral pair, a bone white for Kept, and one acid-lime marker.

### Primary
- **Marker Lime** (`marker-lime`): the grease pencil. It fills the active segment in the header, the unread dot, the filter summary's departure dot, primary buttons, focus rings and the scope count. Hover and pressed states step down to `marker-lime-hover` and `marker-lime-active`. Text set on it is always `marker-ink`.
- **Deep Marker** (`deep-marker`): Marker Lime's stand-in wherever the accent is text or a line on Proof Paper. Pure lime has no contrast on paper. It is dark enough for body links and small accent text on every paper surface: 5.06:1 on the page, 4.57:1 on sunken wells, 6.03:1 on white.

### Secondary
- **Bone** (`bone`): the Keep colour. It's used for the Kept marker, the Keep wash, a pressed Keep in the grid and the reader, the header Scope chip, the header's Archive control and the Play glyph. On Proof Paper it darkens to `bone-deep`, except over a photo and on the dark chrome, where it stays `bone`. The reader lends it to nothing else: a reader control that isn't about Keep, such as Open original beside a missing body, takes a neutral raised fill.

### Tertiary
- **Alarm** (`alarm`): errors, and an Item about to Expire. On Proof Paper it deepens to `alarm-deep`, deep enough for small error text: 4.99:1 on the page, 4.51:1 on sunken wells, 5.95:1 on white. It's rare by design.

### Neutral
- **Darkroom** (`darkroom`): the dark page, and the chrome in the dark theme. Tonal steps lift from it for wells (`darkroom-sunken`), cells and controls (`darkroom-raised`), hover (`darkroom-hover`) and selection (`darkroom-selected`). **Darkroom Base** (`darkroom-base`), a step below it, is the opaque base the image and video Peek sit on (The Dark Frame Rule).
- **Chrome on Paper** (`chrome-on-paper`): the grid header and the desktop reader header in the light theme. They stay dark over Proof Paper; the phone reader's bars are page material instead (The Dark Frame Rule).
- **Print White → Print Disabled** (`print-white`, `print-grey`, `print-mid`, `print-faint`, `print-disabled`): a five-step text ladder on dark. White is for titles; grey and mid are for summaries, metadata and Read titles; faint is for quiet labels.
- **Proof Paper** (`proof-paper`): the light-theme page, warm off-white. Cells and sheets sit on `proof-paper-raised` (white), and wells use `proof-paper-sunken`.
- **Paper Ink** (`paper-ink` → `paper-ink-faint`): the same four-step text ladder on Proof Paper. `paper-ink-faint` is for quiet labels on the page (4.57:1), on white cells, sheets and menus (5.45:1) and on a menu's highlighted option (4.95:1). It is too light for small text on sunken wells (4.13:1), on selected fills (3.98:1), or on the page under a wash or a scrim, so text there, such as a key hint or the phone reader's More sheet, takes `paper-ink-tertiary` (#165).
- **Rules**: rules are hairlines. On dark they are white at 5–18% alpha (the `--line-*` family), plus `darkroom-hairline` and `darkroom-control-border`. On paper they are `paper-hairline` and `paper-control-border`.

### Named Rules
**The Grease Pencil Rule.** Marker Lime marks state and nothing else: unread, active, focused, or the one primary action. If removing the lime would lose no information, it doesn't belong there.

**The Dark Frame Rule.** The grid header, the desktop reader header, the Peek, media scrims, cell labels and controls over images, and the Dock stay dark in both themes. The image Peek and the video Peek sit on an opaque Darkroom Base (`darkroom-base`, `--lb-scrim`), so nothing of the page shows through and they composite the same pixels in both themes. Only the page and the surfaces that sit on it follow the theme. The one exception is the phone reader: its nav bar, toolbar and More sheet are page material, translucent over the article, so a light article reads as one sheet of paper from edge to edge. In the installed app the status bar takes its tint from that material.

## Typography

**Display Font:** Instrument Sans (with system-ui, sans-serif)
**Body Font:** Instrument Sans for interface copy; Newsreader (with Georgia, serif) for article bodies
**Label/Mono Font:** IBM Plex Mono (with monospace)

**Character:** A plain, slightly condensed grotesque does the talking, mono does the bookkeeping, and a quiet text serif takes over once the user settles in to read.

### Hierarchy
- **Display** (500, 2.75rem / 1.875rem, 1.14 / 1.2, −0.02em): the article title in the reader, 44px on desktop and 30px on a phone. Nowhere else.
- **Cell titles** take one role each, from the `--type-cell-*` tokens in `web/src/styles.css`. Desktop sizes and line-heights come first, with the phone's after, at the default root size; a phone grid takes the phone scale even in a wider viewport. These are the values the grid renders (#93). Each title clamps to whole lines, from two to four by Size and cell type.
  - **Cell Lead** (600, 1.6875rem / 1.375rem, 1.12 / 1.18): the Lead title of an L Story, photo or text, 27px on desktop and 22px on a phone.
  - **Cell L** (600, 1.6875rem / 1.1875rem; 1.12 over a photo and 1.15 on a text cell, 1.2 on a phone): an L Item's title, photo or text, 27px or 19px.
  - **Cell M photo** (600, 1.1875rem, 1.2; 500 at 0.9375rem, 1.25, on a phone): the title of an M image cell, M Stories included, 19px or 15px.
  - **Cell M** (500, 1.0625rem / 0.9375rem, 1.25): an M text-only cell's title, 17px or 15px.
  - **Cell S** (500, 0.9375rem, 1.25): an S cell's title, 15px on both.
  - **Cell Headline** (500, 0.84375rem / 0.875rem, 1.3): a Story's Headline titles, under its Lead.
- **Cell meta** (IBM Plex Mono 400, 12px, 1.2; `--type-cell-meta`): a grid cell's feed line, and the Signal line under it, which shares its size (#181).
- **Body** (400, 0.9375rem, 1.45): cell summaries, settings copy and sheet rows.
- **Reading** (300 on dark / 400 on paper, 1.3125rem / 1.1875rem, 1.66): article bodies at a 640px measure at every width, 21px on desktop and 19px on a phone. The reading roles (the title, body, quotes, headings, byline, summary and captions) are sized in rem, so the reader's text size reaches them. Each body block runs in its own direction (`unicode-bidi: plaintext`) and aligns to its start. Bold and table headers sit 200 above it, 500 on dark / 600 on paper. Quotes are set italic 300 at 1.375rem (1.25rem on a phone) with a 2px accent rule that ends with the last line; a quote nested past three levels keeps its rule but indents no further. Tables leave the paragraph spacing below them.
- **Reading Heading** (Newsreader 400, 1.8125rem, 1.25): headings inside article bodies. The same serif at 1.1875–2rem titles empty states and the end of the feed.
- **Wordmark** (600, 17px on desktop and 18px on a phone, −0.02em): "Sema" beside the mark in the brand slot. It is the logotype, so it keeps its drawn size at any text size the reader sets, and at 200% text still ends inside the brand-to-next gap (#198).
- **Label** (IBM Plex Mono 500/400, 0.8125rem, line-height 1, 0.01em): feed names, ages, counts, chips, the header's segmented controls and crumbs. All chrome text is label type. Label text that can wrap, such as a Story's other Sources under the reader's byline, takes line-height 1.5.

### Named Rules
**The Edge Print Rule.** Anything that is bookkeeping is mono: a feed name, an age, a count, a Tag, a control label. Anything that is content is sans or serif. In the header, the scrolled reader title is the only sans text.

**The Three Faces Rule.** Instrument Sans, IBM Plex Mono and Newsreader cover every role. Don't add a fourth face or a new weight outside 300–600.

## Layout

The grid is a justified grid whose row geometry belongs to `web/src/layout/justified.ts`. A cell's Size (small, medium, large) sets its share of a row, so the grid itself is the ranking.

- **Desktop** (724px and wider): rows sit 16px apart, and Story Leads keep a 126px image floor. The header is a 56px shell with 20px edge padding, a 60px brand slot and a 2px bottom band.
- **Phone** (narrower than 724px, measured on the grid for the grid and on the viewport for chrome): rows sit 12px from each side with 8px gaps.
  - Every L Item is a full-width 168px row.
  - M and S Items pair two-up at 150px (124px for two S).
  - An L Story is a 200px Lead plus a 52px strip per shown Headline.
  - At 430px and below the grid header drops to 44px, with a 52px Tag strip under it that collapses on scroll.
- **Reader:** the article runs at a 640px measure. At 1200px and wider, the reader's identity aligns to that measure.
- **Controls** are 30px tall on desktop with 44px touch targets at every width. Groups use 7px inner gaps and 21px outer gaps.
- **Safe areas:** every header adds the top safe-area inset above these heights.

The exact contracts, with their e2e coverage, are in `CODING_STANDARDS.md` under "UI contracts". That file is the authority for chrome geometry, and this section summarises it.

## Elevation & Depth

Surfaces lie flat on the sheet; only what floats above it casts a shadow. In the dark theme cells and controls have no shadow at all (`--shadow-raised: none`), and depth comes from the tonal steps from Darkroom up to Selected plus 1px hairlines. The light theme gives raised controls a single hairline shadow so white reads against Proof Paper. Real shadows are deep and soft, and belong only to things over the grid: menus and popovers (6–10px offsets), toasts, the action sheet (−18px, upward; the reader's More sheet has none, like the bars it opens from), the Feeds drawer and the Similar Overlay (−18px, sideways), and dialogs (24px). Each comes with its own scrim, from 46% for sheets to 76% for modals.

### Shadow Vocabulary
- **Raised** (`--shadow-raised`): none on dark; `0 1px 2px` at 7% on paper. Used for segmented controls and raised controls.
- **Menu / Popover** (`--shadow-menu`, `--shadow-popover`): `0 6–10px 18–24px` at 45% black.
- **Sheet** (`--shadow-action-sheet`): `0 -18px 50px` at 42%. The phone action sheet rises from the bottom.
- **Drawer** (`--shadow-drawer`): `-18px 0 50px` at 45%. The Feeds drawer comes in from the right.
- **Dialog** (`--shadow-dialog`): `0 24px 70px` at 55%.

### Named Rules
**The Flat Sheet Rule.** Nothing that lives in the grid or the header casts a shadow at rest. A shadow means the thing is floating above the sheet and will go away.

## Shapes

Corners are small and get bigger with the size of the object. Labels and age pills use 4–5px, controls 7px, the segmented track and media frames 8px, grid cells 10px, and the action sheet's top corners 14px (7px for the reader's More sheet, which is drawn like the phone bars). Tag chips are 11px capsules, and unread dots are circles. Images are clipped to their cell and covered edge to edge, with no inner padding. Every cell has a 1px hairline border.

## Components

### Buttons
Instrument-quiet: small, firm and rare.
- **Shape:** 7px radius (`rounded.control`), 34px tall (38px for "Open original" in the reader).
- **Primary:** Marker Lime fill, Marker Ink text, weight 600 at 0.8125rem, 0 15px padding. Use one per surface, for the action that moves the user on.
- **Hover / Focus:** hover steps to `marker-lime-hover` and pressed to `marker-lime-active`. Focus is a 2px ring with no outline: Print White around lime fills, Marker Lime around everything else.
- **Destructive:** quiet on purpose. A raised dark fill, a control border and lime text, rather than red, because removing a Feed is routine.
- **Disabled:** 38% opacity.

### Segmented controls
The header's main switches: Front Page or Chrono, and the Window (Today, Yesterday, All, plus unread only).
- **Style:** a 30px track on `darkroom-raised` with an 8px radius. Items are label-type mono with 14px side padding.
- **State:** the active item gets a Marker Lime fill inset 3px, with Marker Ink text. Inactive items are `print-mid` and turn Print White on hover.
- **Locked:** while a Feed Scope locks the order to Latest, only Front Page is disabled, its label at the disabled opacity; Latest keeps its active fill. Front Page's Tooltip says why.
- **Tooltips:** each segment's Tooltip names it and its key ("Front Page · t", "Today · g → t").
- **Press:** under touch a pressed control steps its background once (a segment's fill, a chip part its bone stepped 14% toward Marker Ink (`--header-chip-pressed-bg`), the active segment to `marker-lime-active`), 80ms after the finger lands as a cell's press does, with no scale.

### Chips
- **Tag chip:** a 22px capsule (11px radius) with a strong hairline border and mono 0.8125rem text, `print-mid`.
- **Header Scope chip:** a Bone fill with Marker Ink text. The active Scope is the one bone object in the live grid's header.
- **Filter summary:** below 860px, the control after the Scope chip: the Filter icon, the departures the user chose from the launch defaults, and the count. Its words yield before the Scope's name; while that hides a departure, a 7px Marker Lime dot sits on the icon's top right, ringed in the header's surface. The dot marks state, so the Grease Pencil Rule allows it.
- **Archive control:** in the Archive, a chip drawn like the Scope chip, "Archive" with a × that returns to the live grid, takes the slot of the live-only controls: the segments from 860px, the filter summary below 860px, where it leads with the Archive icon. Bone is the Keep colour, and the Archive holds the Kept Items.
- **Cell labels** (age, Source count): 4px radius on a dark 62% scrim, mono label type in `print-grey`. They stay dark in both themes.

### Grid cells
The signature component: the frames on the sheet.
- **Image cell:** the photo covers the cell. The title and feed name sit on a bottom scrim that fades from 95% black, and the age and unread dot sit top right. Every colour inside comes from the media tokens and stays dark in both themes: the scrim, title and corner, and the controls over the photo (the Kept marker, the Peek and its glyph, the hover actions and the Signal markers). A photo that fails to load leaves the dark media surface (`--media-surface`) in its place.
- **Text-only cell:** a page-surface cell with the title at the top and a summary fitted to whole lines. It ends on one mono line holding the feed name, the age and the unread dot. Its controls follow the page theme.
- **Video cell:** an image cell whose Play (48px, 40px on S) sits centred in the photo between the top band and the title. Where that gap is under 64px (56px on S), as on a phone, the Play moves to the top right in the Peek's place and size, since a video cell has no Peek.
- **Story cell:** the Lead cell with its Headlines listed under it as single title lines, each with its Source badge on desktop. A Read one is dimmed in the Unread view, and "Also covered by", which marks a repeat of the Lead, stays no louder than a title. The Source count sits top left on L and at the end of the feed line on M.
- **Shelf:** on desktop, an L Story's "+N more" opens the rest of its Headlines on a page-surface strip across the grid, 10px under its row, and the cells beside it keep their size. One `--border-control` outline runs around the cell, across the gap and around the Shelf, with the cell's bottom corners squared and a concave corner where each side meets the Shelf's top edge; at the row's end it runs straight down. Headlines sit in 72px strips with hairlines between them, up to five columns, and the Cursor's ring is inset 3px. The cell's footer turns into "Show less", and a Shelf too tall to show beside that button ends on a "Show less" line of its own. One leftover Headline shows in the cell in the footer's place instead (#241).
- **Signal states:** Boost adds a lime wash and a top-left marker. Bury desaturates the media to 62% opacity, one media treatment in both themes, and quietens the ink, which on a text cell follows the page. Kept shows a Bone marker or chip.
- **Read** looks different in each of the grid's two contexts. With Unread on, a Read cell stays where it was, dimmed: its surface steps down, its photo fades and its title drops to `print-mid` (`paper-ink-tertiary` on paper, `print-grey` over a photo). In All, a Read cell keeps its look and loses its unread dot. In both, its feed line ends on "✓ read", on image cells too. Wherever the word would cut the feed name, at any width, the check glyph stands alone so the feed name keeps its width, and the cell's Open label says "read".
- **Bottom line:** it fits rather than truncates. Under hover and the Cursor, an M or L Front Page Item's Reason (why Sema ranked it high, in Boost's words: "Because you Boosted: X", "You often Boost {Feed}") takes the feed line's place in the line's own type, whole or not at all, until the pointer reaches the feed name, which shows the feed line again so it can be clicked; no S cell shows one, a Story shows no Reason, and under touch the Reason is the long-press sheet's first line. A Signal line under the feed line, set in its size from the copy's inset, reads "More like this from tomorrow" or "Fewer like this · undo" where that fits and "More like this" or "Fewer · undo" where it doesn't. Neither ends in an ellipsis.
- **Hover actions:** 26px squares (24px on S cells) in a row from a 7px inset: Boost, Bury, Keep and More, or on an S cell Boost, Bury and More, shown under hover and the keyboard Cursor, for a pointer that hovers (`(hover: hover) and (pointer: fine)`, one gate for the row, its tray and the Reason). Under touch no row shows at any width; a long press opens the action sheet instead. On text cells they sit on a tray of the cell's own surface. The corner keeps the age (or time-left marker) under hover and the Cursor; no cell shows a rank, since Size and position are the ranking. The row follows its measured band, the room left of the corner (and of the Peek or a video's Play) on any cell type at any width: where that band can't hold the full row (on an S text cell, the full row and the Kept marker that follows it on its line), the cell keeps only its pressed Boost or Bury and pressed Keep beside More, and where even that row would meet the corner it wraps, More dropping under the markers, or drops a line whole where the corner leaves its line no room. The corner never gives way, and a time-left marker moves the row only through its band. A hover fades the row, its tray, the Peek and what gives way to them in over 120ms ease-out; a key that moves the Cursor shows and hides them in place, on the cell it leaves and the one it reaches, since a sitting moves it hundreds of times (#183).
- **Peek:** a 30px pill in a 44px target, top right on an image cell or a Story Lead's photo, with the corner beside it. A pointer that hovers sees it under hover and the Cursor, as the action row, since hovering moves the Cursor; under touch it always shows.
- **Press:** under touch a held cell scales to .97 in 120ms ease-out, 80ms after the finger lands so a scroll doesn't flash it. A mouse press shows nothing, since hover already answered it.

### Unread dot
A 7px Marker Lime circle. It enters in 100ms and leaves with a 140ms scale-and-fade when an Item is marked Read.

### Navigation
- **Header:** a 56px dark shell. The brand mark sits left, then the segmented switches; Filter, Search, Archive, Theme and Settings icons trail on the right (icons that navigate elsewhere trail; icons that act on the current Item lead). Icons are Lucide at 14–24px, with stroke 2–2.5 depending on size.
- **Header fit:** from 860px the grid header gives up space in a fixed order until every control fits: while Search is open the segmented switches and Unread leave the row, then the Scope's name shrinks to no fewer than 10 characters, then Theme, Archive and Settings move into More, in that order, so the controls used most stay longest. Search, More and the Scope control never leave. With room to spare the Scope's name runs to 32 characters. From 431 to 859px the same order holds without the first step, the filter summary's words yielding before the name, and an open Search takes the row after the brand until it closes.
- **More:** shows only once something has moved into it, at the row's end with the phone's More icon. From 724px it opens a menu under its button on the raised surface with the menu shadow; its rows are 32px with their keys set right, as a Tooltip names them, and under a coarse pointer 44px with no keys. Below 724px it is the action sheet.
- **Phone:** a 44px translucent nav bar with a toolbar in the same material and 0.5px hairlines, and content scrolling under both. In the reader both are page material and follow the theme (The Dark Frame Rule).
- **Tag strip:** 52px, holding 36px chips, under the phone grid header. It moves only when a hand moved the grid: a key collapses and returns it in place, a wheel or a finger slides it. It keeps its scroll across a Scope change.

### Overlays
- **Action sheet** (phone): rises from the bottom on the panel surface, with 14px top corners, a 34×4px grabber and 48px rows. Scrim at 46%. The reader's More sheet shares the phone bars' material instead: translucent page, 7px top corners and no shadow, so it reads as the toolbar opening rather than a card over it.
- **Feeds drawer:** 420px wide, entering from the right, with a 46% scrim; below 724px a bottom sheet rising from the bottom.
- **Bottom notice stack:** what reports on the user's own actions sits in fixed slots from the bottom edge up, 8px apart: the page loader, the Undo toast, the toast, then the Signal hint. It clears the home indicator, and the "N new" pill and the Dock sit above it at every width. Two persistent live regions speak for it: a polite one for every message, and an assertive one for errors. A member fades and rises in over 140ms for touch or a pointer and fades out over 180ms ease-out; for a key it appears and leaves in place.
- **Update notice:** a 44px card on the raised surface with the toast shadow, floating 8px under the header (under the Tag strip while it shows) at the grid's right inset. It never pushes the grid, and from 860px never covers a cell. It is no member of the notice stack, since it reports on the app rather than the user's action. Reload and × take 44px targets.
- **Peek:** a media surface. Its bars, controls and caption stay dark in both themes. While zoomed, the image lies behind the bars, so their backing strengthens (`--lb-control` at 86%) until their text reaches 4.5:1 over any image; idle dimming counts as hidden. An image never shows above its natural size, and on a desktop it sits between the top bar and the strip or caption. On a phone the bars lie over the image, held upright or on its side: a touch screen at most 500px high takes the phone's layout at any width, because the desktop's bars leave the image too little of so short a screen. A long caption shows two lines until a tap or click opens the rest.
- **Video Peek and Dock:** one stage, with a strip above the 16:9 frame: the Item title in Instrument Sans, then Flip and Close in the Peek, or Expand (Lucide `shrink`) and Close in the Dock. A phone's Dock drops the title, which has no room to be read there. Every Peek and Dock control names itself and its key in a Tooltip ("Close · Esc", "Expand · d", "Close the Dock · Shift+D"), opening toward the middle so none leaves the screen or the Dock; none shows under a coarse pointer.
- **Motion:** sheets and drawers enter in 180ms ease-out. The reader slides on `cubic-bezier(.2, .75, .2, 1)` at 200–220ms, and phone toolbars on `cubic-bezier(.32, .72, 0, 1)`. What moves follows the last input (`web/src/input-modality.ts`, #88), where a wheel or a trackpad counts as the mouse, a pen as touch, and Enter on a focused button as a key (#195): the reader slides only for touch, where the slide is how its swipe lands, and the grid under it moves only with that slide; the phone reader's toolbar collapses and expands as the Tag strip does, in place for a key (PageDown, Space, a key Next) and with motion for a wheel or a finger, while its crumb and scrolled title crossfade for any input (#206); the grid's Peeks, the reader's Peek and the Dock move for any pointer; and nothing slides for a key. A pointer grows a Peek from its cell in 180ms and flies one that doesn't Dock back to it in 140ms, ending as it lands (#220). An image Peek grows from the crop its cell shows, scaling evenly and uncovering the rest, and returns to it; its scrim keeps the image's curve, `cubic-bezier(.2, .8, .25, 1)`, its controls fade in over the last 60ms, and the counter, Previous, Next and the filmstrip come in together as the image lands, clear of it. What arrives in an open Peek never moves or resizes the image it shows: a Peek that opens before its images are known keeps a filmstrip's room. With no image yet to show, the empty frame's flight bends to its first image's place at the speed it has, over 180ms (#226). A close takes each part from where it is. Reduced motion fades the image and scrim over 90ms and shows the rest at once. A pointer also moves the Dock in 220ms, reversing from wherever it is, and fades it out over 140ms on Close; a key opens, zooms, Docks and closes them in place (#135). The grid's Cursor reveals its cell's actions in place for a key and fades them in for a hover (#183). Similar moves like the Peek: it slides in and out in 180ms for a pointer or a finger, and opens and closes in place for a key (#151). The Feeds drawer and Add feed move only for a pointer or a finger: from 724px the drawer slides in from the right and Add feed rises a little as it fades in, below 724px both rise from the bottom, each over 180ms ease-out, and a pointer close fades them out over 140ms; a key opens and closes them in place (#157). A Story's Shelf fades in and drops 6px over 180ms ease-out for a pointer, appears in place for a key, and closes in place for any input; reduced motion drops the animation, and the rows below move at once (#241).

## Voice

Copy is plain and exact, in the glossary's words (`GLOSSARY.md`, PRODUCT.md's Voice).

### Named Rules
**The Glossary Case Rule.** Running copy capitalises the glossary's nouns: Item, Kept Item, Feed, Story ("You cleared 14 Items", "Kept Items can't be buried"). Buttons keep verbs and states lowercase ("Mark the rest read & clear"). Copy says what an action does in the glossary's terms: Clear marks nothing Read by itself, so the finish card reads "This marks the rest Read and Clears the grid. New Items show as they arrive."

**The Named State Rule.** A cell's Boost, Bury and Keep name their key and their state, as the tooltip and the accessible name: "Boost (+)" then "Boosted (+ to undo)", "Bury (−)" then "Buried (− to undo)", "Keep (f)" then "Kept (f to unkeep)".

## Do's and Don'ts

### Do:
- **Do** spend Marker Lime (#d6f24b) only on state: unread, active, focus, or the single primary action (The Grease Pencil Rule).
- **Do** switch accent text and lines to Deep Marker (#546b0b) on Proof Paper; lime stays a fill there.
- **Do** keep the grid header, the desktop reader header, the Peek (its `?` card included), media scrims, cell labels and controls over images, and the Dock dark in both themes, one scrim and one set of media tokens for both, and let the phone reader's bars follow the page (The Dark Frame Rule).
- **Do** set every bookkeeping string (feed name, age, count, Tag, control label) in IBM Plex Mono (The Edge Print Rule).
- **Do** take chrome heights, insets and the 724px phone edge from `CODING_STANDARDS.md`, and extend its e2e specs when a change touches a measured rule.
- **Do** gate motion on the input behind it: the reader slides for touch only, the grid's Peeks, the reader's Peek and the Dock move for any pointer, and a key moves nothing.
- **Do** let touch input decide gestures and touch sizes, and width decide layout: a touch screen swipes, pinches and gets 44px Dock buttons at any width, while the phone bars follow the 724px edge. The image Peek alone also takes its phone layout on a touch screen at most 500px high (see Peek above).

### Don't:
- **Don't** set Marker Lime as text on Proof Paper or on white; it fails contrast.
- **Don't** give cells, the header or controls a shadow at rest (The Flat Sheet Rule).
- **Don't** add a fourth typeface or weights outside 300–600 (The Three Faces Rule).
- **Don't** show interest with badges, scores or colour; Size and position already show it.
- **Don't** let a top-band control (corner, markers, actions, Source count, Peek, a video's Play) cover a cell's copy or meet another control.
