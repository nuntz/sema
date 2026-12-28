import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { clockNow, relativeTime, useClock } from "../clock";
import { Icon, type IconName } from "../components/Icon";
import { expirySentence, itemExpiryState } from "../expiry";
import { feedbackEligibility } from "../feedback";
import { gridSourceName, headlineText } from "../grid-display";
import { cellKept, openLabel } from "../open-label";
import {
  externalHost,
  isRedditItem,
  isRedditLink,
  redditPrimaryRoute,
} from "../reddit-item";
import { excerptMarks, matchReason } from "../search";
import { keptBuryLabel, type SignalValue } from "../signal-feedback";
import type { Item } from "../types";
import { isVideoItem } from "../video-item";
import { phoneViewportQuery } from "../viewport";
import { ExpiryPill } from "./ExpiryPill";
import { UnreadDot } from "./Grid";
import { mouseMoved } from "./mouse-moved";
import { ResponsiveImage } from "./ResponsiveImage";
import { KeptMarker, SignalMarker } from "./SignalState";
import { SourceBadge } from "./SourceBadge";
import {
  beginLongPress,
  LONG_PRESS_MS,
  type LongPressGesture,
  longPressReady,
  moveLongPress,
  PRESS_DELAY_MS,
} from "./touch-gestures";

/** A result or Similar cell. It follows the grid-cell contract apart from its
 * size (#147 D3): its Signal and Kept marks, the Read look, a video's Play and
 * the feed line are the grid's, and it says why it is there in words rather
 * than a score (D4, D5; #150). Its Signal follows the grid's rules: a Kept
 * Item can't be Buried, and an Archive cell shows no Signal, only its Kept
 * marker.
 *
 * Its top band sits in the cell's flow above the copy, so the copy's clearance
 * is the band's height, whatever the band holds, and a band too full for its
 * cell wraps rather than covering the copy. */
export function MatchCell(props: {
  /** Which surface it is on; names its ID attribute, its class and its
   * photo's `sizes` hint. */
  surface: "result" | "similar";
  item: Item;
  /** In a Search Archive section, whose Items are Kept. */
  archive: boolean;
  /** Shows why a Near Match or Similar Item is there. */
  reason: boolean;
  /** Marks a Match's excerpt by the query's words; `undefined` shows none. */
  query: string | undefined;
  focused: boolean;
  linkActionActive: boolean;
  onFocus(): void;
  onOpen(): void;
  onExternalOpen(): void;
  onDiscussion(): void;
  onSignal(value: SignalValue): void;
  onHeart(): void;
  onCopy(): void;
  onSimilar(): void;
  /** A finger held on the cell (#147 D11): its parent opens the action sheet
   * that stands in for the action row under touch, returning focus to
   * `cell`. */
  onLongPress(cell: HTMLElement): void;
}) {
  const item = () => props.item;
  // Search can open over an empty grid, where nothing else runs the clock its
  // age and time left follow (#186).
  useClock();
  let cell!: HTMLElement;
  const [pressed, setPressed] = createSignal(false);
  // The photo that failed to load, so a new one gets its own try, as a
  // Story's Lead Image does (#96, #186).
  const [failedMedia, setFailedMedia] = createSignal<string>();
  const mediaFailed = () =>
    !!item().media_url && failedMedia() === item().media_url;
  let press: LongPressGesture | undefined;
  let pressTimer: number | undefined;
  let holdTimer: number | undefined;
  // Whether the touch still down has opened the action sheet: its end then
  // makes no click, which would land on the sheet over the cell.
  let held = false;
  const cancelPress = () => {
    window.clearTimeout(pressTimer);
    window.clearTimeout(holdTimer);
    if (press) press.cancelled = true;
    press = undefined;
    setPressed(false);
  };
  const startPress = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (
      (event.target as Element).closest(
        ".cell-actions, .video-play, .reddit-discussion",
      )
    )
      return;
    cancelPress();
    held = false;
    const gesture = beginLongPress(
      event.clientX,
      event.clientY,
      performance.now(),
    );
    press = gesture;
    pressTimer = window.setTimeout(() => {
      if (!gesture.cancelled) setPressed(true);
    }, PRESS_DELAY_MS);
    holdTimer = window.setTimeout(() => {
      if (!longPressReady(gesture, performance.now())) return;
      cancelPress();
      held = true;
      navigator.vibrate?.(10);
      props.onLongPress(cell);
    }, LONG_PRESS_MS);
  };
  onCleanup(cancelPress);
  const primaryRoute = () => redditPrimaryRoute(item());
  const external = () =>
    primaryRoute().kind === "external" && !!item().external_url;
  const unread = () => !props.archive && !item().read;
  const eligible = () => feedbackEligibility(item(), props.archive);
  // An Archive cell shows, and speaks, no Signal, as the grid's does.
  const signal = (): SignalValue => (eligible().signal ? item().signal : 0);
  // An Archive Item is Kept, so it never Expires.
  const expiring = () =>
    !props.archive && itemExpiryState(item(), clockNow()) !== "none";
  const label = () =>
    openLabel({
      title: headlineText(item().title),
      host: external() ? externalHost(item().external_url) : undefined,
      signal: signal(),
      kept: cellKept(item(), !!props.archive),
      unread: unread(),
      read: item().read && !props.archive,
      expiry: expiring()
        ? expirySentence(item().published_ts, clockNow())
        : undefined,
    });
  const actions = matchActions({
    item,
    eligible,
    linkActionActive: () => props.linkActionActive,
    onSignal: (value) => props.onSignal(value),
    onHeart: () => props.onHeart(),
    onSimilar: () => props.onSimilar(),
    onCopy: () => props.onCopy(),
  });
  const reason = () => (props.reason ? matchReason(item().match_source) : "");
  const excerpt = () =>
    props.query !== undefined && item().excerpt
      ? excerptMarks(item().excerpt ?? "", props.query)
      : undefined;
  const ids = () =>
    props.surface === "result"
      ? { "data-search-id": item().item_id }
      : { "data-similar-id": item().item_id };
  const stop = (event: Event) => event.stopPropagation();

  return (
    <article
      ref={cell}
      class={`grid-cell match-cell ${props.surface === "result" ? "result-cell" : "similar-cell"}`}
      classList={{
        focused: props.focused,
        pressed: pressed(),
        "archive-cell": !!props.archive,
        "text-cell": !item().media_url,
        "media-failed": mediaFailed(),
        "video-cell": isVideoItem(item()) && !!item().media_url,
        "reddit-cell": isRedditItem(item()),
      }}
      tabindex="-1"
      {...ids()}
      data-signal={signal()}
      data-kept={item().hearted ? "" : undefined}
      data-read={item().read && !props.archive ? "" : undefined}
      onFocus={props.onFocus}
      onMouseMove={(event) => {
        if (mouseMoved(event)) props.onFocus();
      }}
      onPointerDown={startPress}
      onPointerMove={(event) => {
        if (press && moveLongPress(press, event.clientX, event.clientY))
          cancelPress();
      }}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      // A native listener, so it may cancel: a cancelled touchend makes no
      // click or mouse events.
      on:touchend={(event) => {
        if (!held) return;
        held = false;
        if (event.cancelable) event.preventDefault();
      }}
    >
      <Show when={item().media_url}>
        <ResponsiveImage
          item={item()}
          sizes={matchImageSizes[props.surface]}
          alt=""
          onError={() => setFailedMedia(item().media_url)}
        />
      </Show>
      <div class="cell-scrim" />
      <Show
        when={external()}
        fallback={
          <button
            type="button"
            class="cell-main"
            aria-label={label()}
            onClick={props.onOpen}
          />
        }
      >
        <a
          class="cell-main"
          href={item().external_url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={label()}
          onClick={props.onExternalOpen}
        >
          <span class="sr-only">Open {headlineText(item().title)}</span>
        </a>
      </Show>
      <div class="match-band">
        {/* A phone's results, and every result and Similar cell under touch
            (#151), hide the action row, whose pressed buttons are the marks
            elsewhere, so they show the grid's phone chip, or an Archive
            cell's lone Kept marker, instead. */}
        <Show when={!props.archive} fallback={<KeptMarker />}>
          <SignalMarker value={signal()} kept={item().hearted} />
        </Show>
        <div class="cell-actions signal-actions">
          <For each={actions()}>
            {(action) => (
              <button
                type="button"
                class={action.class}
                classList={{
                  selected: !!action.pressed?.(),
                  activated: !!action.activated?.(),
                }}
                aria-label={action.label()}
                aria-pressed={action.pressed?.()}
                disabled={action.disabled?.()}
                onPointerDown={stop}
                onClick={(event) => {
                  event.stopPropagation();
                  action.run();
                }}
              >
                <Icon
                  name={action.icon()}
                  size={14}
                  filled={action.filled?.()}
                />
              </button>
            )}
          </For>
        </div>
        <Show when={reason() || isVideoItem(item())}>
          <div class="match-band-end">
            <Show when={reason()}>
              <span class="match-reason">{reason()}</span>
            </Show>
            <Show when={isVideoItem(item()) && item().media_url}>
              <MatchPlay
                label={`Play ${headlineText(item().title)}`}
                onPlay={props.onOpen}
              />
            </Show>
          </div>
        </Show>
      </div>
      <div class="cell-copy">
        <h2 dir="auto">{headlineText(item().title)}</h2>
        <Show when={isRedditLink(item())}>
          <div class="reddit-domain">{externalHost(item().external_url)}</div>
        </Show>
        <Show when={excerpt()}>
          {(parts) => (
            <p class="match-excerpt" dir="auto">
              <For each={parts()}>
                {(part) => (part.marked ? <mark>{part.text}</mark> : part.text)}
              </For>
            </p>
          )}
        </Show>
        <div class="cell-meta">
          <Show when={unread()}>
            <UnreadDot visible={true} />
          </Show>
          <SourceBadge
            connector={item().connector}
            imageURL={item().favicon_url}
            title={item().feed_title}
            size={16}
          />
          <span class="cell-feed">
            <bdi>{gridSourceName(item())}</bdi>
          </span>
          <Show
            when={expiring()}
            fallback={
              <span class="match-age">
                {"· "}
                {props.archive
                  ? `kept ${relativeTime(item().hearted_ts || item().published_ts)}`
                  : relativeTime(item().published_ts)}
              </span>
            }
          >
            <span class="match-expiry">
              <ExpiryPill
                published={item().published_ts}
                now={clockNow()}
                compact
                unread={unread()}
              />
            </span>
          </Show>
          <Show when={item().read && !props.archive}>
            <span class="refined-read-label">
              <Icon name="check" size={13} />
              <span class="refined-read-word">read</span>
            </span>
          </Show>
        </div>
      </div>
      <Show when={isRedditItem(item())}>
        <a
          class="reddit-discussion"
          href={item().url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Discussion on Reddit"
          data-tooltip="Discussion on Reddit"
          onClick={(event) => {
            event.stopPropagation();
            props.onDiscussion();
          }}
        >
          <Icon name="discussion" size={13} />
        </a>
      </Show>
    </article>
  );
}

/** A Video Item's Play, centred in the photo between the band and the title,
 * or in the band where that gap is under the Play plus 8px of air either side,
 * as the grid's is (#95). It opens the Item's reader, which plays it. */
function MatchPlay(props: { label: string; onPlay(): void }) {
  let button!: HTMLButtonElement;
  const [top, setTop] = createSignal<number>();
  onMount(() => {
    const cell = button.closest<HTMLElement>(".match-cell");
    const band = cell?.querySelector<HTMLElement>(".match-band");
    const title = cell?.querySelector<HTMLElement>(".cell-copy h2");
    if (!cell || !band || !title) return;
    const measure = () => {
      const box = cell.getBoundingClientRect();
      // The band's depth without the Play itself.
      let bandBottom = band.getBoundingClientRect().top - box.top;
      for (const control of band.querySelectorAll(
        ".signal-mobile-chip, .cell-actions button, .match-reason",
      )) {
        const r = control.getBoundingClientRect();
        if (r.width > 0) bandBottom = Math.max(bandBottom, r.bottom - box.top);
      }
      const titleTop = title.getBoundingClientRect().top - box.top;
      const size =
        Number.parseFloat(
          getComputedStyle(button).getPropertyValue("--video-play-size"),
        ) || 0;
      setTop(
        titleTop - bandBottom >= size + 16
          ? (bandBottom + titleTop) / 2
          : undefined,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(cell);
    observer.observe(band);
    // The title also moves inside a cell its row holds at one size, as an
    // excerpt comes or goes (#186).
    const copy = cell.querySelector(".cell-copy");
    if (copy) observer.observe(copy, { box: "border-box" });
    onCleanup(() => observer.disconnect());
  });
  const inBand = () => top() === undefined;
  return (
    <button
      ref={button}
      type="button"
      class="video-play"
      data-place={inBand() ? "band" : "photo"}
      style={{ top: inBand() ? undefined : `${top()}px` }}
      aria-label={props.label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        props.onPlay();
      }}
    >
      <Icon name="play" size={inBand() ? 16 : 24} filled />
    </button>
  );
}

// A phone lays results and Similar cells two-up across the screen less their
// 12px edges and 8px gap, and desktop gives each its own column.
const phoneColumn = `${phoneViewportQuery} calc((100vw - 36px) / 2)`;
/** The `sizes` hint for a result's or Similar cell's photo. */
const matchImageSizes = {
  result: `${phoneColumn}, 240px`,
  similar: `${phoneColumn}, 192px`,
} as const;

type MatchAction = {
  class: string;
  icon(): IconName;
  label(): string;
  pressed?(): boolean;
  disabled?(): boolean;
  activated?(): boolean;
  filled?(): boolean;
  run(): void;
};

/** A result or Similar cell's action row: Boost and Bury where the Item may
 * take a Signal, its Bury disabled while it is Kept, as the grid's are (#147),
 * then Keep, Similar and Copy link. */
function matchActions(cell: {
  item(): Item;
  eligible(): { signal: boolean; bury: boolean };
  linkActionActive(): boolean;
  onSignal(value: SignalValue): void;
  onHeart(): void;
  onSimilar(): void;
  onCopy(): void;
}) {
  const signal: MatchAction[] = [
    {
      class: "boost",
      icon: () => "boost",
      label: () => "Boost",
      pressed: () => cell.item().signal === 1,
      run: () => cell.onSignal(cell.item().signal === 1 ? 0 : 1),
    },
    {
      class: "bury",
      icon: () => "bury",
      label: () => (cell.eligible().bury ? "Bury" : keptBuryLabel),
      pressed: () => cell.item().signal === -1,
      disabled: () => !cell.eligible().bury,
      run: () => {
        if (cell.eligible().bury)
          cell.onSignal(cell.item().signal === -1 ? 0 : -1);
      },
    },
  ];
  const rest: MatchAction[] = [
    {
      class: "heart",
      icon: () => "keep",
      // One name; `aria-pressed` says whether it is Kept.
      label: () => "Keep",
      pressed: () => cell.item().hearted,
      filled: () => cell.item().hearted,
      run: cell.onHeart,
    },
    {
      class: "similar",
      icon: () => "similar",
      label: () => "Similar",
      run: cell.onSimilar,
    },
    {
      class: "copy-link",
      icon: () => (cell.linkActionActive() ? "check" : "copy-link"),
      label: () => "Copy link",
      activated: cell.linkActionActive,
      run: cell.onCopy,
    },
  ];
  const all = [...signal, ...rest];
  return () => (cell.eligible().signal ? all : rest);
}
