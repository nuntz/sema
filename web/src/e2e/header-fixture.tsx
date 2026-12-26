// biome-ignore-all lint/a11y/useSemanticElements: The fixture mirrors the required button-based radio controls.

import { createSignal, For, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { APIClient } from "../api/client";
import { AppHeader } from "../components/AppHeader";
import { Icon } from "../components/Icon";
import { Tooltip } from "../components/Tooltip";
import { HOUR } from "../expiry";
import { createInputModality } from "../input-modality";
import { ITEM_WINDOWS } from "../item-view";
import { createMediaQuery } from "../media-query";
import type { Item, Story } from "../types";
import { pushOverlay } from "../ui/overlay-history";
import { Reader } from "../ui/Reader";
import { otherSources } from "../ui/story-layout";
import "../styles.css";
import {
  compactHeaderMaxWidth,
  narrowerThan,
  smallPhoneMaxWidth,
} from "../viewport";

/*
 * The page behind `/e2e/header-fixture.html`, for header and reader specs.
 *
 * Query parameters:
 * - `view=reader` renders the Reader; otherwise the grid header.
 * - `media=video` makes the reader Item a YouTube Video Item; any other value an image Item.
 * - `reddit=link|image` makes it a Reddit post; with `media=video`, one linking to YouTube.
 * - `lightbox` opens the reader as an Overlay and adds a 2000px image variant.
 * - `font=loaded` stands a local font in for IBM Plex Mono.
 * - `long=1` gives the Item a one-word title, summary and author, each wider than a phone.
 * - `feed=long` names the Item's Feed with 47 characters, too wide for the 724–859px crumb.
 * - `rtl=feed` gives the Item an Arabic title, summary and feed name; `rtl=author` an Arabic author too.
 * - `expiring=1` publishes the Item 165 hours ago, so it Expires in about 3 hours; otherwise it
 *   was published two hours ago, so it shows no time-left pill.
 * - `send=1` gives the user a Destination, so the reader shows Send with this label, as App does.
 * - `last=1` makes the Item the grid's last, so there is no Next.
 * - `body=none` gives the Item no stored body, as when extraction failed; `body=link` makes it a
 *   Link Item without one; `body=titles` an Item of a titles-only Feed.
 * - `story=N` (1–5) makes the Item a Front Page Story's Lead with N other Sources.
 * Every Item loads its body from `/e2e/reader-body.html`; route that URL to swap the body.
 *
 * Counters on `<body>` appear with their first event, so assert a missing one, not "0":
 * - `data-opened-member` holds the Item ID of the last Member opened from the byline's Sources.
 * - `data-plays` counts `onOriginal`: each Play, and each Open original.
 * - `data-dwell` holds the last dwell report, in ms.
 * - `data-retries` counts `onRetry`, the server re-extraction.
 *
 * The content is short: the video reader scrolls about 515px at 1280×500, so a spec that pages
 * past the player appends its own spacer. Reader chrome differs by width; the first "More actions"
 * button is hidden at 1280px.
 */
const parameters = new URLSearchParams(window.location.search);
if (parameters.get("font") === "loaded") {
  const font = document.createElement("style");
  font.textContent = `@font-face {
    font-family: "IBM Plex Mono";
    src: local("DejaVu Sans Mono");
    font-weight: 400 600;
  }`;
  document.head.append(font);
}

// The Item is fresh against the real clock, so only `expiring=1` shows the
// time-left pill (#120).
const twoHoursAgo = new Date(Date.now() - 2 * HOUR).toISOString();
/** The label of the user's Destination, as `/api/me` names it. */
const sendLabel = parameters.has("send") ? "Send to reading list" : undefined;
const item: Item = {
  item_id: "header-fixture",
  feed_id: "fixture-feed",
  feed_title: "top scoring links",
  connector: "rss",
  url: "https://example.com/original",
  title:
    "Undersea cable repairs are taking three times longer than a decade ago",
  summary: "A compact summary used by the header acceptance fixture.",
  summary_source: "feed",
  published_ts: twoHoursAgo,
  fetched_ts: twoHoursAgo,
  display_date: twoHoursAgo,
  body_url: "/e2e/reader-body.html",
  has_body: true,
  extract_quality: 1,
  score: 1,
  size: "L",
  read: false,
  signal: 0,
  hearted: false,
  ...(parameters.has("long") && {
    title: "Pneumonoultramicroscopicsilicovolcanoconiosis",
    summary: "Antidisestablishmentarianism".repeat(3),
    author: "Hubert-Blaine-Wolfeschlegelsteinhausenbergerdorff",
  }),
  ...(parameters.get("feed") === "long" && {
    feed_title: "Daily reports from a very long publication name",
  }),
  ...(parameters.has("rtl") && {
    title: "إصلاح الكابلات البحرية يستغرق ثلاثة أضعاف ما كان عليه قبل عقد",
    summary: "ملخص قصير يستخدمه اختبار القارئ.",
    feed_title: "أخبار الشبكة",
  }),
  ...(parameters.get("rtl") === "author" && { author: "أحمد منصور" }),
  ...(parameters.has("expiring") && {
    published_ts: new Date(Date.now() - 165 * HOUR).toISOString(),
  }),
  ...(parameters.get("body") === "none" && { has_body: false }),
  ...(parameters.get("body") === "link" && {
    has_body: false,
    link_item: true,
  }),
  ...(parameters.get("body") === "titles" && {
    has_body: false,
    summary: "",
    extract_quality: 0,
  }),
};

/** `story=N`: the Item leads a Front Page Story with N other Sources, named as
 * App names them, through `otherSources`. */
const storySourceNames = [
  "The Wire Service",
  "Morning Ledger",
  "Coastal Gazette",
  "Harbour Notes",
  "Evening Post",
];
const story: Story = {
  story_id: "fixture-story",
  source_count: 1 + Number(parameters.get("story") ?? 0),
  order_key: 1,
  size: "L",
  items: [
    { ...item, story_id: "fixture-story" },
    ...storySourceNames
      .slice(0, Number(parameters.get("story") ?? 0))
      .map((feedTitle, index) => ({
        ...item,
        item_id: `member-${index + 1}`,
        story_id: "fixture-story",
        feed_id: `member-feed-${index + 1}`,
        feed_title: feedTitle,
        title: `${feedTitle} covers the cable repairs`,
      })),
  ],
};

function GridHeaderFixture() {
  const phone = createMediaQuery(narrowerThan(smallPhoneMaxWidth));
  const compactDisplayControls = createMediaQuery(
    narrowerThan(compactHeaderMaxWidth),
  );
  return (
    <AppHeader view="grid" onHome={() => undefined}>
      <div class="header-display-controls">
        <div class="header-segments">
          <div class="segmented" role="radiogroup" aria-label="Item order">
            <button
              type="button"
              class="segmented__item"
              role="radio"
              aria-checked="true"
            >
              <span>Front Page</span>
            </button>
            <button
              type="button"
              class="segmented__item"
              role="radio"
              aria-checked="false"
            >
              <span>Latest</span>
            </button>
          </div>
          <div class="segmented" role="radiogroup" aria-label="Window">
            <For each={ITEM_WINDOWS}>
              {(option) => (
                <button
                  type="button"
                  class="segmented__item"
                  role="radio"
                  aria-checked={option.value === "all"}
                >
                  <span>{option.label}</span>
                </button>
              )}
            </For>
          </div>
          <Tooltip name="Unread" shortcut="g → u · a">
            <button
              type="button"
              class="chrome-btn chrome-btn--on"
              role="switch"
              aria-checked="true"
            >
              <Icon name="check" />
              Unread
            </button>
          </Tooltip>
        </div>
      </div>
      <span class="header-spacer" />
      <div class="chrome-group chrome-group--icons">
        <button
          type="button"
          class="chrome-icon"
          classList={{ "is-hidden": compactDisplayControls() }}
          aria-label="Scope to a tag or feed"
        >
          <Icon name="hash" />
        </button>
        <button
          type="button"
          class="chrome-btn filter-button header-filter-summary"
          classList={{ "is-hidden": !compactDisplayControls() }}
          aria-haspopup="dialog"
          aria-label="Filter: Front Page, Window: All, Unread only, 183 items"
        >
          <Icon name="filter" size={15} />
          <span class="scope-count">183</span>
          <Icon name="chevron-down" size={13} />
        </button>
        <button
          type="button"
          class="chrome-icon header-icon-button search-trigger"
          aria-label="Search"
        >
          <Icon name="search" />
        </button>
        <button
          type="button"
          class="chrome-icon archive-toggle"
          aria-label="Archive"
        >
          <Icon name="archive" />
        </button>
      </div>
      <span class="chrome-divider header-tools-divider" aria-hidden="true" />
      <button
        type="button"
        class="chrome-icon settings-trigger"
        aria-label="Settings"
      >
        <Icon name="settings" />
      </button>
      <button
        type="button"
        class="chrome-icon header-icon-button grid-overflow-trigger"
        classList={{ "is-hidden": !phone() }}
        aria-label="More"
      >
        <Icon name="menu" />
      </button>
    </AppHeader>
  );
}

function ReaderFixture() {
  const [open, setOpen] = createSignal(true);
  // The reader's Peek follows the app's motion policy, as under App.
  const inputModality = createInputModality();
  onCleanup(() => inputModality.dispose());
  if (parameters.has("lightbox")) pushOverlay("reader", () => setOpen(false));
  const media = parameters.get("media");
  const reddit = parameters.get("reddit");
  const mediaItem = (index: number): Item => ({
    ...item,
    item_id: `reader-media-${index}`,
    title: `Reader media item ${index}`,
    summary: `Summary for reader media item ${index}.`,
    media_type: media === "video" ? "video" : "image",
    video_id: media === "video" ? "dQw4w9WgXcQ" : undefined,
    description: "0:00 Introduction\n1:30 Middle\n3:45 Ending",
    connector: media === "video" ? "youtube" : item.connector,
    media_url: `/media/e2e/reader-media/${index}.svg`,
    media_variants: [
      {
        url: `/media/e2e/reader-media/${index}-320.svg`,
        width: 320,
        height: 180,
      },
      {
        url: `/media/e2e/reader-media/${index}-768.svg`,
        width: 768,
        height: 432,
      },
      ...(parameters.has("lightbox")
        ? [
            {
              url: `/media/e2e/reader-media/${index}-2000.svg`,
              width: 2000,
              height: 1125,
            },
          ]
        : []),
    ],
    media_w: 640,
    media_h: 360,
  });
  const [readerItem, setReaderItem] = createSignal<Item>(
    reddit
      ? {
          ...mediaItem(0),
          connector: "reddit",
          post_type: reddit === "link" ? "link" : "image",
          external_url:
            media === "video"
              ? "https://youtu.be/dQw4w9WgXcQ"
              : "https://i.redd.it/fixture.png",
          url: "https://www.reddit.com/r/pics/comments/fixture/image/",
        }
      : media
        ? mediaItem(0)
        : item,
  );
  return (
    <Show when={open()}>
      <Reader
        loadBody={(url, signal) => new APIClient().body(url, signal)}
        item={readerItem()}
        active={true}
        focusKey={0}
        archive={false}
        hearted={readerItem().hearted}
        linkActionActive={false}
        canPrevious={true}
        canNext={!parameters.has("last")}
        closing={false}
        enteredInPlace={false}
        leavesInPlace={false}
        lightboxMayAnimate={inputModality.movesOccasionalSurface}
        sheetMayAnimate={inputModality.movesOccasionalSurface}
        toolbarMayAnimate={inputModality.movesOccasionalSurface}
        onClose={() => {
          if (parameters.has("lightbox")) setOpen(false);
        }}
        onReveal={() => undefined}
        onHome={() => undefined}
        onPrevious={() => undefined}
        onNext={() => {
          if (media) setReaderItem(mediaItem(1));
          else if (parameters.has("lightbox"))
            setReaderItem({
              ...item,
              item_id: "next-reader-fixture",
              title: "Next fixture article",
            });
        }}
        onSignal={(signal) =>
          setReaderItem((current) => ({ ...current, signal }))
        }
        onHeart={() =>
          setReaderItem((current) => ({
            ...current,
            hearted: !current.hearted,
          }))
        }
        onCopy={() => undefined}
        sendLabel={sendLabel}
        sending={false}
        onSend={() => undefined}
        onOriginal={() => {
          document.body.dataset.plays = String(
            Number(document.body.dataset.plays || 0) + 1,
          );
        }}
        onSimilar={() => undefined}
        onApplyFeed={() => undefined}
        onRetry={() => {
          document.body.dataset.retries = String(
            Number(document.body.dataset.retries || 0) + 1,
          );
        }}
        onReloadFailed={() => undefined}
        storySources={otherSources(story, readerItem().item_id)}
        onOpenMember={(member) => {
          document.body.dataset.openedMember = member.item_id;
        }}
        onDwell={(_id, ms) => {
          document.body.dataset.dwell = String(ms);
        }}
      />
    </Show>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Header fixture root is missing");
render(
  () =>
    parameters.get("view") === "reader" ? (
      <ReaderFixture />
    ) : (
      <GridHeaderFixture />
    ),
  root,
);
