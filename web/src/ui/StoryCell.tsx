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
import { cellKept, openLabel } from "../open-label";
import { whyText } from "../ranking-display";
import { externalHost, redditPrimaryRoute } from "../reddit-item";
import type { SignalValue } from "../signal-feedback";
import type { Item, Story } from "../types";
import { compactExpiry, ExpiryPill } from "./ExpiryPill";
import { CellCopy, FittedSummary, ReadMark, UnreadDot } from "./Grid";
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
  focusedCell(id: string): boolean;
  readContext: ReadStateContext;
  archive?: boolean;
  /** The phone layout, where an M Story sits two-up like an M Item. */
  phone?: boolean;
  pressed: boolean;
  onExpand(storyID: string): void;
  onLeadHeight(storyID: string, height: number): void;
  onFocus(id: string): void;
  /** The pointer is over it, for the Cursor to follow. */
  onHover(id: string): void;
  onOpenLead(story: Story): void;
  /** A pointer has reached the Lead's Peek pill. */
  onPreparePeekLead(story: Story): void;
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
  const lead = createMemo(() => props.story.items[0]);
  const cellSignal = () => (props.archive ? 0 : (lead()?.signal ?? 0));
  const signalFresh = createSignalFresh(cellSignal);
  const focusID = () => storyCursorID(props.story.story_id);
  const headlines = createMemo(() =>
    props.story.items.slice(1, 1 + (props.cell.headlineItemCount ?? 0)),
  );
  const remaining = () => props.cell.headlineRemaining ?? 0;
  const open = () => props.cell.headlineExpanded === true;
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
  // The cell's width when its Lead was last measured. A new width wraps the
  // title anew, so until the Lead is measured at it the row can still resize.
  const [measuredWidth, setMeasuredWidth] = createSignal<number>();
  const leadMeasured = () => {
    const width = measuredWidth();
    return width !== undefined && Math.abs(width - props.cell.width) < 0.5;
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
      // Read before the height lands, which can lay the row out again.
      const { width } = props.cell;
      props.onLeadHeight(props.story.story_id, Math.ceil(height + mediaFloor));
      setMeasuredWidth(width);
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
  const unlessHeadline = (
    target: EventTarget | null,
    onStory: (id: string) => void,
  ) => {
    if (
      !(target instanceof Element) ||
      (!target.closest(".story-headlines") &&
        !target.closest(".story-actions") &&
        !target.closest(".cell-actions") &&
        !target.closest(".story-expand"))
    )
      onStory(focusID());
  };

  return (
    <article
      class="grid-cell story-cell"
      classList={{
        "story-card": editorial(),
        focused: props.focusedCell(focusID()),
        read: cellReadVisuals().dimmed,
        "is-read": cellReadVisuals().dimmed,
        pressed: props.pressed,
        "mobile-story-card": props.cell.mobileStoryCard === true,
        expanded: open(),
        "shelf-open": props.row.shelf?.storyID === props.story.story_id,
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
      data-lead-measured={leadMeasured() ? "" : undefined}
      onFocus={(event) => unlessHeadline(event.target, props.onFocus)}
      onMouseOver={(event) => unlessHeadline(event.target, props.onHover)}
      onPointerDown={pointerDown}
      onPointerMove={props.onLongPressMove}
      onPointerUp={props.onLongPressEnd}
      onPointerCancel={props.onLongPressEnd}
    >
      {/* Keep the Lead's image, controls and measurement observer mounted
          through a Read or Signal. Only a different Lead replaces them. */}
      <Show when={lead()?.item_id} keyed>
        {(_leadID) => {
          const leadReadVisuals = createMemo(() =>
            readVisualState(props.readContext, lead().read),
          );
          const expiring = () => itemExpiryState(lead(), clockNow()) !== "none";
          const marker = () => (
            <ExpiryPill
              published={lead().published_ts}
              now={clockNow()}
              compact={compactCorner()}
              unread={!lead().read}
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
                    {relativeTime(lead().published_ts)}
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
                  <Show when={lead().media_url}>
                    <ResponsiveImage
                      item={lead()}
                      sizes={props.cell.width}
                      alt=""
                      loading="eager"
                      deferUntilVisible
                      maxDimension={768}
                      width={lead().media_w}
                      height={lead().media_h}
                      onError={() => setFailedMedia(lead().media_url)}
                    />
                  </Show>
                  <div class="cell-scrim" />
                  <div class="cell-corner">
                    <Show when={!(expiring() && compactCorner())}>
                      <UnreadDot visible={leadReadVisuals().unreadDot} />
                    </Show>
                    {cornerMeta()}
                  </div>
                  <Show when={lead().hearted}>
                    <KeptMarker />
                  </Show>
                  <PrimaryAction
                    item={lead()}
                    signal={cellSignal()}
                    kept={cellKept(lead(), !!props.archive)}
                    read={lead().read && !props.archive}
                    class="cell-main"
                    onFocus={() => props.onFocus(focusID())}
                    onOpen={() => props.onOpenLead(props.story)}
                    onExternalOpen={props.onExternalOpen}
                  />
                  <CellCopy
                    item={lead()}
                    unreadDot={leadReadVisuals().unreadDot}
                    archive={props.archive ?? false}
                    effectiveSize="M"
                    // A Story shows no Reason, for now (#181).
                    reason={undefined}
                    story={true}
                    onUndo={() => props.onSignal(lead(), 0)}
                    dimmed={leadReadVisuals().dimmed}
                    onApplyFeed={
                      props.phone ? undefined : () => props.onApplyFeed(lead())
                    }
                    // An M Story's band has no room for its Source count
                    // beside the Signal markers, the corner and the Peek, on
                    // a phone or a narrow desktop cell, so its feed line
                    // holds it (#84, #87).
                    sourceCount={props.story.source_count}
                  />
                  <PeekPill
                    item={lead()}
                    size={props.story.size}
                    onPrepare={() => props.onPreparePeekLead(props.story)}
                    onPeek={() => props.onPeekLead(props.story)}
                  />
                  <SignalActions
                    item={lead()}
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
                <Show when={lead().media_url}>
                  <PrimaryAction
                    item={lead()}
                    signal={cellSignal()}
                    kept={cellKept(lead(), !!props.archive)}
                    class="story-media-action"
                    tabIndex={-1}
                    onOpen={() => props.onOpenLead(props.story)}
                    onExternalOpen={props.onExternalOpen}
                  >
                    <div class="story-media">
                      <ResponsiveImage
                        item={lead()}
                        sizes={props.cell.width}
                        alt=""
                        loading="eager"
                        deferUntilVisible
                        maxDimension={768}
                        onError={() => setFailedMedia(lead().media_url)}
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
                  item={lead()}
                  size={props.story.size}
                  onPrepare={() => props.onPreparePeekLead(props.story)}
                  onPeek={() => props.onPeekLead(props.story)}
                />
                <SignalActions
                  item={lead()}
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
                  item={lead()}
                  signal={cellSignal()}
                  kept={cellKept(lead(), !!props.archive)}
                  read={lead().read && !props.archive}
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
                    {headlineText(lead().title)}
                  </h2>
                  <Show when={lead().summary}>
                    <Show
                      when={lead().media_url}
                      fallback={<FittedSummary text={lead().summary ?? ""} />}
                    >
                      <p
                        style={{ "--story-summary-lines": summaryLines() }}
                        classList={{
                          "story-summary-hidden": summaryLines() === 0,
                        }}
                      >
                        {lead().summary}
                      </p>
                    </Show>
                  </Show>
                  <div class="story-meta">
                    <Show when={!(expiring() && compactCorner())}>
                      <UnreadDot visible={leadReadVisuals().unreadDot} />
                    </Show>
                    <SourceBadge
                      connector={lead().connector}
                      imageURL={lead().favicon_url}
                      title={lead().feed_title}
                      size={16}
                    />
                    <span class="story-feed">{gridSourceName(lead())}</span>
                    <small>· {relativeTime(lead().published_ts)}</small>
                    <Show when={lead().read}>
                      <ReadMark />
                    </Show>
                    <Show when={!cellSignal() && whyText(lead())}>
                      <em title={whyText(lead())}>{whyText(lead())}</em>
                    </Show>
                  </div>
                </PrimaryAction>
                <Show when={cellSignal() !== 0 && !cellReadVisuals().dimmed}>
                  <div class="why-hint has-signal story-signal-why">
                    <SignalWhy
                      value={cellSignal()}
                      story={true}
                      onUndo={() => props.onSignal(lead(), 0)}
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
            {(item) => (
              <StoryHeadline
                leadTitle={lead().title}
                item={item}
                archive={props.archive}
                readContext={props.readContext}
                focused={props.focusedCell(item.item_id)}
                onFocus={() => props.onFocus(item.item_id)}
                onHover={() => props.onHover(item.item_id)}
                onOpen={() => props.onOpen(item)}
                onExternalOpen={props.onExternalOpen}
              />
            )}
          </For>
          {/* One button, so a key that expands or collapses the Story keeps its focus. */}
          <Show when={remaining() > 0 || open()}>
            <button
              type="button"
              class="story-more"
              classList={{ "story-less": open() }}
              aria-expanded={open()}
              onClick={() => props.onExpand(props.story.story_id)}
            >
              <Show when={open()} fallback={`+${remaining()} more`}>
                Show less
                <Icon name="chevron-up" size={12} />
              </Show>
            </button>
          </Show>
        </div>
      </Show>
    </article>
  );
}

/** A Headline's strip, in its Story's cell and in its shelf. */
export function StoryHeadline(props: {
  leadTitle: string;
  item: Item;
  archive?: boolean;
  readContext: ReadStateContext;
  focused: boolean;
  onFocus(): void;
  onHover(): void;
  onOpen(): void;
  onExternalOpen(item: Item): void;
}) {
  const repeats = createMemo(() =>
    repeatsLeadHeadline(props.leadTitle, props.item.title),
  );
  const readVisuals = createMemo(() =>
    readVisualState(props.readContext, props.item.read),
  );
  return (
    <PrimaryAction
      item={props.item}
      kept={cellKept(props.item, !!props.archive)}
      read={props.item.read}
      class="story-headline"
      classList={{
        focused: props.focused,
        read: readVisuals().dimmed,
        "related-also": repeats(),
        "related-angle": !repeats(),
      }}
      data-focus-id={props.item.item_id}
      onFocus={props.onFocus}
      onMouseEnter={props.onHover}
      onOpen={props.onOpen}
      onExternalOpen={props.onExternalOpen}
    >
      <UnreadDot visible={readVisuals().unreadDot} />
      <RelatedCoverage
        repeats={repeats()}
        item={props.item}
        age={relativeTime(props.item.published_ts)}
      />
    </PrimaryAction>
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
  /** The Item is Kept, spoken because its marker or chip is aria-hidden; never
   * in the Archive, where every Item is Kept (`cellKept`). */
  kept: boolean;
  /** Spoken because a narrow feed line shows the read glyph alone (#98). */
  read?: boolean;
}) {
  const route = createMemo(() => redditPrimaryRoute(props.item));
  const label = (host?: string) =>
    openLabel({
      title: headlineText(props.item.title),
      host,
      signal: props.signal ?? 0,
      kept: props.kept,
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
