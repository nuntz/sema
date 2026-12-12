import {
  createMemo,
  createSignal,
  For,
  type JSX,
  onCleanup,
  Show,
} from "solid-js";
import { clockNow, relativeTime, useClock } from "../clock";
import { Icon } from "../components/Icon";
import { storyCursorID } from "../cursor";
import { expirySentence, itemExpiryState } from "../expiry";
import {
  gridSourceName,
  headlineText,
  repeatsLeadHeadline,
} from "../grid-display";
import {
  type LayoutCell,
  type LayoutRow,
  mobileStoryCardBorderHeight,
  storyCardBorderHeight,
} from "../layout/justified";
import { type ReadStateContext, readVisualState } from "../layout/read-state";
import { openLabel } from "../open-label";
import { whyText } from "../ranking-display";
import { externalHost, redditPrimaryRoute } from "../reddit-item";
import { fullActionRowWidth, type SignalValue } from "../signal-feedback";
import type { Item, Story } from "../types";
import { compactExpiry, ExpiryPill } from "./ExpiryPill";
import { CellCopy, FittedSummary, UnreadDot } from "./Grid";
import { PeekPill } from "./PeekPill";
import { RelatedCoverage } from "./RelatedCoverage";
import { ResponsiveImage } from "./ResponsiveImage";
import { SignalActions } from "./SignalActions";
import {
  createSignalFresh,
  KeptMarker,
  SignalMarker,
  SignalWhy,
} from "./SignalState";
import { SourceBadge } from "./SourceBadge";

interface StoryCellProps {
  story: Story;
  cell: LayoutCell;
  row: LayoutRow;
  focusedID: string;
  readContext: ReadStateContext;
  archive?: boolean;
  /** The phone layout, where an M Story sits two-up like an M Item. */
  phone?: boolean;
  pressed: boolean;
  onExpand(storyID: string): void;
  /** The layout has a measured Lead height for this Story; a later re-measure, as after a width change, can still resize its row. */
  leadMeasured: boolean;
  onLeadHeight(storyID: string, height: number): void;
  onFocus(id: string): void;
  onOpenLead(story: Story): void;
  onPeekLead(story: Story): void;
  onOpen(item: Item): void;
  onExternalOpen(item: Item): void;
  onHeart(item: Item): void;
  onSignal(item: Item, value: -1 | 0 | 1): void;
  onApplyFeed(item: Item): void;
  onMore(story: Story): void;
  onLongPressStart(event: PointerEvent, story: Story): void;
  onLongPressMove(event: PointerEvent): void;
  onLongPressEnd(): void;
}

export function StoryCell(props: StoryCellProps) {
  useClock();
  const lead = () => props.story.items[0];
  const cellSignal = (item = lead()) =>
    props.archive ? 0 : (item?.signal ?? 0);
  const cellKept = (item: Item) => !props.archive && item.hearted;
  const signalFresh = createSignalFresh(cellSignal);
  const focusID = () => storyCursorID(props.story.story_id);
  const headlines = createMemo(() =>
    props.story.items.slice(1, 1 + (props.cell.headlineItemCount ?? 0)),
  );
  const remaining = () => props.cell.headlineRemaining ?? 0;
  const showHeadlines = () => (props.cell.headlineHeight ?? 0) > 0;
  const cellHeight = () => props.cell.height ?? props.row.height;
  const leadHeight = () =>
    cellHeight() -
    (props.cell.headlineHeight ?? 0) -
    (props.cell.mobileStoryCard
      ? mobileStoryCardBorderHeight
      : storyCardBorderHeight);
  const editorial = () => props.story.size === "L";
  // The Lead Image that failed to load, so a new Lead gets its own try (#96).
  const [failedMedia, setFailedMedia] = createSignal<string>();
  const mediaFailed = () =>
    !!lead()?.media_url && failedMedia() === lead()?.media_url;
  const compactCorner = () =>
    compactExpiry(
      props.cell.effectiveSize,
      props.phone ?? false,
      props.cell.width,
    );
  const [copyMetrics, setCopyMetrics] = createSignal({
    height: 0,
    mediaFloor: 0,
    summaryLineHeight: 0,
    summaryMargin: 0,
  });
  // A Lead over its image shows a one-line summary on desktop when one fits
  // without cutting into the image's floor. A text-only Lead fits its own.
  const summaryLines = () => {
    const metrics = copyMetrics();
    if (props.cell.mobileStoryCard || !metrics.summaryLineHeight) return 0;
    const available =
      leadHeight() -
      metrics.height -
      metrics.mediaFloor -
      metrics.summaryMargin;
    return available >= metrics.summaryLineHeight ? 1 : 0;
  };
  const measureTitle = (title: HTMLHeadingElement) => {
    // Keep optional summaries out of the minimum height to avoid a layout loop.
    // As before the copy moved over the image, the Lead's minimum is its copy
    // plus the image's floor: the photo the copy must leave clear.
    const observer = new ResizeObserver(() => {
      const copy = title.parentElement;
      const meta = copy?.querySelector<HTMLElement>(".story-meta");
      // A relayout can replace the cell before a queued callback runs; a
      // detached copy has no computed style to measure (#58).
      if (!copy || !meta || !title.isConnected) return;
      observer.observe(meta);
      const style = getComputedStyle(copy);
      const height =
        title.getBoundingClientRect().height +
        Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom) +
        meta.getBoundingClientRect().height +
        Number.parseFloat(getComputedStyle(meta).marginTop);
      const summary = copy.querySelector("p");
      const summaryStyle = summary ? getComputedStyle(summary) : undefined;
      const media = copy.parentElement?.querySelector(".story-media-action");
      const mediaFloor = media
        ? Number.parseFloat(getComputedStyle(media).minHeight) || 0
        : 0;
      setCopyMetrics({
        height,
        mediaFloor,
        summaryLineHeight: Number.parseFloat(summaryStyle?.lineHeight ?? "0"),
        summaryMargin: Number.parseFloat(summaryStyle?.marginTop ?? "0"),
      });
      props.onLeadHeight(props.story.story_id, Math.ceil(height + mediaFloor));
    });
    observer.observe(title);
    onCleanup(() => observer.disconnect());
  };
  const fullyRead = () => props.story.items.every((item) => item.read);
  const cellReadVisuals = createMemo(() =>
    readVisualState(props.readContext, fullyRead()),
  );
  const sourceLabel = () =>
    `${Math.min(props.story.source_count, 9)}${props.story.source_count > 9 ? "+" : ""} SOURCES`;
  const pointerDown = (event: PointerEvent) => {
    const target = event.target as HTMLElement;
    if (
      target.closest(
        ".story-headlines, .story-actions, .cell-actions, .story-more",
      )
    )
      return;
    props.onLongPressStart(event, props.story);
  };
  const focusLeadUnlessHeadline = (target: EventTarget | null) => {
    if (
      !(target instanceof Element) ||
      (!target.closest(".story-headlines") &&
        !target.closest(".story-actions") &&
        !target.closest(".cell-actions") &&
        !target.closest(".story-expand"))
    )
      props.onFocus(focusID());
  };

  return (
    <article
      class="grid-cell story-cell"
      classList={{
        "story-card": editorial(),
        focused: props.focusedID === focusID(),
        read: cellReadVisuals().dimmed,
        "is-read": cellReadVisuals().dimmed,
        pressed: props.pressed,
        "mobile-story-card": props.cell.mobileStoryCard === true,
        expanded: props.cell.headlineExpanded === true,
        "all-items-cell": props.readContext === "all-items",
        "no-media": !lead()?.media_url,
        "media-failed": mediaFailed(),
        "text-cell": !editorial() && !lead()?.media_url,
        "video-cell": !editorial() && lead()?.media_type === "video",
        "span-2": !editorial() && props.cell.span === 2,
        "tall-hero": !editorial() && props.cell.tall === true,
        "hero-cell": !editorial() && props.row.kind === "hero",
        "pair-cell": !editorial() && props.row.kind === "pair",
        "sub-cell":
          !editorial() && props.row.kind === "span" && props.cell.span !== 2,
        "compact-cell": !editorial() && props.row.kind === "compact",
        [`size-${props.story.size.toLowerCase()}`]: true,
      }}
      style={{
        left: `${props.cell.left}px`,
        top: `${props.cell.offsetY ?? 0}px`,
        width: `${props.cell.width}px`,
        height: `${cellHeight()}px`,
      }}
      data-signal={cellSignal()}
      data-signal-fresh={!props.archive && signalFresh() ? "" : undefined}
      data-item-id={focusID()}
      data-focus-id={focusID()}
      data-story-id={props.story.story_id}
      data-lead-measured={props.leadMeasured ? "" : undefined}
      onFocus={(event) => focusLeadUnlessHeadline(event.target)}
      onMouseOver={(event) => focusLeadUnlessHeadline(event.target)}
      onPointerDown={pointerDown}
      onPointerMove={props.onLongPressMove}
      onPointerUp={props.onLongPressEnd}
      onPointerCancel={props.onLongPressEnd}
    >
      <Show when={lead()} keyed>
        {(item) => {
          const leadReadVisuals = createMemo(() =>
            readVisualState(props.readContext, item.read),
          );
          const expiring = () => itemExpiryState(item, clockNow()) !== "none";
          const marker = () => (
            <ExpiryPill
              published={item.published_ts}
              now={clockNow()}
              compact={compactCorner()}
              unread={!item.read}
            />
          );
          // The age, or the time-left marker near expiry. Hover and the
          // Cursor keep it: Size and position are the ranking (#95).
          const cornerMeta = () => (
            <div
              class="cell-corner-meta"
              classList={{ "has-expiry": expiring() }}
            >
              <Show
                when={expiring()}
                fallback={
                  <span class="cell-age">
                    {relativeTime(item.published_ts)}
                  </span>
                }
              >
                {marker()}
              </Show>
            </div>
          );
          return (
            <Show
              when={editorial()}
              fallback={
                <>
                  <Show when={item.media_url}>
                    <ResponsiveImage
                      item={item}
                      sizes={props.cell.width}
                      alt=""
                      loading="eager"
                      deferUntilVisible
                      maxDimension={768}
                      width={item.media_w}
                      height={item.media_h}
                      onError={() => setFailedMedia(item.media_url)}
                    />
                  </Show>
                  <div class="cell-scrim" />
                  <div class="cell-corner">
                    <Show when={!(expiring() && compactCorner())}>
                      <UnreadDot visible={leadReadVisuals().unreadDot} />
                    </Show>
                    {cornerMeta()}
                  </div>
                  <Show when={item.hearted}>
                    <KeptMarker />
                  </Show>
                  <PrimaryAction
                    item={item}
                    signal={cellSignal(item)}
                    kept={cellKept(item)}
                    read={item.read && !props.archive}
                    class="cell-main"
                    onFocus={() => props.onFocus(focusID())}
                    onOpen={() => props.onOpenLead(props.story)}
                    onExternalOpen={props.onExternalOpen}
                  />
                  <CellCopy
                    item={item}
                    unreadDot={leadReadVisuals().unreadDot}
                    archive={props.archive ?? false}
                    effectiveSize="M"
                    explanation={whyText(item)}
                    story={true}
                    onUndo={() => props.onSignal(item, 0)}
                    dimmed={leadReadVisuals().dimmed}
                    onApplyFeed={
                      props.phone ? undefined : () => props.onApplyFeed(item)
                    }
                    // An M Story's band has no room for its Source count
                    // beside the Signal markers, the corner and the Peek, on
                    // a phone or a narrow desktop cell, so its feed line
                    // holds it (#84, #87).
                    sourceCount={props.story.source_count}
                  />
                  <PeekPill
                    item={item}
                    size={props.story.size}
                    onPeek={() => props.onPeekLead(props.story)}
                  />
                  <SignalActions
                    // As on an M Item: a narrow photo, or a narrow text-only
                    // band holding the time-left marker, which stays, gets
                    // the compact row (#93, #95).
                    compact={
                      (!!item.media_url || expiring()) &&
                      props.cell.width < fullActionRowWidth
                    }
                    item={item}
                    size={props.story.size}
                    story={editorial()}
                    onSignal={props.onSignal}
                    onHeart={props.onHeart}
                    onMore={() => props.onMore(props.story)}
                  />
                </>
              }
            >
              <div
                class="story-lead-shell"
                style={{ height: `${leadHeight()}px` }}
              >
                <Show when={item.media_url}>
                  <PrimaryAction
                    item={item}
                    signal={cellSignal(item)}
                    kept={cellKept(item)}
                    class="story-media-action"
                    tabIndex={-1}
                    onOpen={() => props.onOpenLead(props.story)}
                    onExternalOpen={props.onExternalOpen}
                  >
                    <div class="story-media">
                      <ResponsiveImage
                        item={item}
                        sizes={props.cell.width}
                        alt=""
                        loading="eager"
                        deferUntilVisible
                        maxDimension={768}
                        onError={() => setFailedMedia(item.media_url)}
                      />
                    </div>
                  </PrimaryAction>
                </Show>
                <div class="story-badges">
                  <span class="story-source-label">{sourceLabel()}</span>
                  <strong
                    class="story-source-count"
                    role="img"
                    aria-label={`${props.story.source_count} sources`}
                  >
                    <Icon name="stack" size={13} />
                    <b>{props.story.source_count}</b>
                  </strong>
                </div>
                <PeekPill
                  item={item}
                  size={props.story.size}
                  onPeek={() => props.onPeekLead(props.story)}
                />
                <SignalActions
                  item={item}
                  size={props.story.size}
                  story={editorial()}
                  onSignal={props.onSignal}
                  onHeart={props.onHeart}
                  onMore={() => props.onMore(props.story)}
                />
                <div class="story-corner cell-corner">
                  <Show when={!(expiring() && compactCorner())}>
                    <UnreadDot visible={leadReadVisuals().unreadDot} />
                  </Show>
                  {cornerMeta()}
                </div>
                <PrimaryAction
                  item={item}
                  signal={cellSignal(item)}
                  kept={cellKept(item)}
                  read={item.read && !props.archive}
                  class="story-lead"
                  onFocus={() => props.onFocus(focusID())}
                  onOpen={() => props.onOpenLead(props.story)}
                  onExternalOpen={props.onExternalOpen}
                >
                  <h2
                    ref={measureTitle}
                    dir="auto"
                    classList={{ read: leadReadVisuals().dimmed }}
                  >
                    {headlineText(item.title)}
                  </h2>
                  <Show when={item.summary}>
                    <Show
                      when={item.media_url}
                      fallback={<FittedSummary text={item.summary ?? ""} />}
                    >
                      <p
                        style={{ "--story-summary-lines": summaryLines() }}
                        classList={{
                          "story-summary-hidden": summaryLines() === 0,
                        }}
                      >
                        {item.summary}
                      </p>
                    </Show>
                  </Show>
                  <div class="story-meta">
                    <Show when={!(expiring() && compactCorner())}>
                      <UnreadDot visible={leadReadVisuals().unreadDot} />
                    </Show>
                    <SourceBadge
                      connector={item.connector}
                      imageURL={item.favicon_url}
                      title={item.feed_title}
                      size={16}
                    />
                    <span class="story-feed">{gridSourceName(item)}</span>
                    <small>· {relativeTime(item.published_ts)}</small>
                    <Show when={item.read}>
                      <span class="refined-read-label">
                        <Icon name="check" size={13} />
                        <span class="refined-read-word">read</span>
                      </span>
                    </Show>
                    <Show when={!cellSignal(item) && whyText(item)}>
                      <em title={whyText(item)}>{whyText(item)}</em>
                    </Show>
                  </div>
                </PrimaryAction>
                <Show
                  when={cellSignal(item) !== 0 && !cellReadVisuals().dimmed}
                >
                  <div class="why-hint has-signal story-signal-why">
                    <SignalWhy
                      value={cellSignal(item)}
                      story={true}
                      onUndo={() => props.onSignal(item, 0)}
                    />
                  </div>
                </Show>
                <Show when={!showHeadlines() && props.story.items.length > 1}>
                  <button
                    type="button"
                    class="story-expand"
                    aria-label={`Show ${props.story.items.length - 1} related headlines`}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onExpand(props.story.story_id);
                    }}
                  >
                    +{props.story.items.length - 1}
                  </button>
                </Show>
              </div>
            </Show>
          );
        }}
      </Show>
      <Show when={editorial() && lead()?.hearted}>
        <KeptMarker />
      </Show>
      <SignalMarker value={cellSignal()} kept={lead()?.hearted} />
      <Show when={editorial() && showHeadlines()}>
        <div class="story-headlines">
          <For each={headlines()}>
            {(item) => {
              const readVisuals = createMemo(() =>
                readVisualState(props.readContext, item.read),
              );
              return (
                <PrimaryAction
                  item={item}
                  class="story-headline"
                  classList={{
                    focused: props.focusedID === item.item_id,
                    read: readVisuals().dimmed,
                    "related-also": repeatsLeadHeadline(
                      lead().title,
                      item.title,
                    ),
                    "related-angle": !repeatsLeadHeadline(
                      lead().title,
                      item.title,
                    ),
                  }}
                  data-focus-id={item.item_id}
                  onFocus={() => props.onFocus(item.item_id)}
                  onMouseEnter={() => props.onFocus(item.item_id)}
                  onOpen={() => props.onOpen(item)}
                  onExternalOpen={props.onExternalOpen}
                >
                  <UnreadDot visible={readVisuals().unreadDot} />
                  <RelatedCoverage
                    lead={lead()}
                    item={item}
                    age={relativeTime(item.published_ts)}
                  />
                </PrimaryAction>
              );
            }}
          </For>
          <Show when={remaining() > 0}>
            <button
              type="button"
              class="story-more"
              onClick={() => props.onExpand(props.story.story_id)}
            >
              +{remaining()} more
            </button>
          </Show>
          <Show when={props.cell.headlineExpanded === true}>
            <button
              type="button"
              class="story-more story-less"
              onClick={() => props.onExpand(props.story.story_id)}
            >
              Show less
              <Icon name="chevron-up" size={12} />
            </button>
          </Show>
        </div>
      </Show>
    </article>
  );
}

function PrimaryAction(props: {
  item: Item;
  class: string;
  classList?: Record<string, boolean>;
  children?: JSX.Element;
  onOpen(): void;
  onExternalOpen(item: Item): void;
  onFocus?(): void;
  onMouseEnter?(): void;
  tabIndex?: number;
  "data-focus-id"?: string;
  /** The Lead's Signal, spoken because its marker is aria-hidden. */
  signal?: SignalValue;
  /** The Lead is Kept, spoken because its marker or chip is aria-hidden; never
   * in the Archive, where every Item is Kept. */
  kept?: boolean;
  /** Spoken because a narrow feed line shows the read glyph alone (#98). */
  read?: boolean;
}) {
  const route = createMemo(() => redditPrimaryRoute(props.item));
  const label = (host?: string) =>
    openLabel({
      title: headlineText(props.item.title),
      host,
      signal: props.signal ?? 0,
      kept: props.kept ?? false,
      read: props.read ?? false,
      expiry:
        itemExpiryState(props.item, clockNow()) !== "none"
          ? expirySentence(props.item.published_ts, clockNow())
          : undefined,
    });
  return (
    <Show
      when={route().kind === "external" && props.item.external_url}
      fallback={
        <button
          type="button"
          class={props.class}
          classList={props.classList}
          data-focus-id={props["data-focus-id"]}
          tabIndex={props.tabIndex}
          onFocus={props.onFocus}
          onMouseEnter={props.onMouseEnter}
          onClick={props.onOpen}
          aria-label={label()}
        >
          {props.children}
        </button>
      }
    >
      <a
        class={props.class}
        classList={props.classList}
        data-focus-id={props["data-focus-id"]}
        tabIndex={props.tabIndex}
        href={props.item.external_url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label(externalHost(props.item.external_url))}
        onFocus={props.onFocus}
        onMouseEnter={props.onMouseEnter}
        onClick={() => props.onExternalOpen(props.item)}
      >
        {props.children}
      </a>
    </Show>
  );
}
