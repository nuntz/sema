import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "../components/Icon";
import { gridSourceName, headlineText } from "../grid-display";
import { openLabel } from "../open-label";
import {
  externalHost,
  isRedditItem,
  isRedditLink,
  redditPrimaryRoute,
} from "../reddit-item";
import { excerptMarks, matchReason } from "../search";
import type { Item } from "../types";
import { isVideoItem } from "../video-item";
import { phoneViewportQuery } from "../viewport";
import { relativeTime, UnreadDot } from "./Grid";
import { ResponsiveImage } from "./ResponsiveImage";
import { SourceBadge } from "./SourceBadge";
import {
  beginLongPress,
  LONG_PRESS_MS,
  type LongPressGesture,
  longPressReady,
  moveLongPress,
} from "./touch-gestures";

/** A result or Similar cell. It follows the grid-cell contract apart from its
 * size (#147 D3): its Signal and Kept marks, the Read look, a video's Play and
 * the feed line are the grid's, and it says why it is there in words rather
 * than a score (D4, D5; #150).
 *
 * Its top band sits in the cell's flow above the copy, so the copy's clearance
 * is the band's height, whatever the band holds, and a band too full for its
 * cell wraps rather than covering the copy. */
export function MatchCell(props: {
  /** Which surface it is on; names its ID attribute and its class. */
  surface: "result" | "similar";
  item: Item;
  /** In a Search Archive section, whose Items are Kept. */
  archive?: boolean;
  /** Shows why a Near Match or Similar Item is there. */
  reason?: boolean;
  /** Marks a Match's excerpt by the query's words; without it, no excerpt. */
  query?: string;
  focused: boolean;
  linkActionActive: boolean;
  /** The `sizes` hint for the cell's photo. */
  sizes: string;
  onFocus(): void;
  onOpen(): void;
  onExternalOpen(): void;
  onDiscussion(): void;
  onSignal(value: -1 | 0 | 1): void;
  onHeart(): void;
  onCopy(): void;
  onSimilar?(): void;
  /** A finger held on the cell (#147 D11): its parent opens the action sheet
   * that stands in for the action row under touch, returning focus to
   * `cell`. */
  onLongPress(cell: HTMLElement): void;
}) {
  const item = () => props.item;
  let cell!: HTMLElement;
  const [pressed, setPressed] = createSignal(false);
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
    }, 80);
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
  const label = () =>
    openLabel({
      title: headlineText(item().title),
      host: external() ? externalHost(item().external_url) : undefined,
      signal: item().signal,
      kept: item().hearted,
      unread: unread(),
      read: item().read && !props.archive,
    });
  // A phone's results, and every result and Similar cell under touch (#151),
  // hide the action row, whose pressed buttons are the marks elsewhere, so
  // they show the grid's phone chip instead. A Kept Item
  // is Boosted, so its chip is the Kept one (#84).
  const chip = (): "keep" | "boost" | "bury" | undefined =>
    item().hearted
      ? "keep"
      : item().signal === 1
        ? "boost"
        : item().signal === -1
          ? "bury"
          : undefined;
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
        "video-cell": isVideoItem(item()) && !!item().media_url,
        "reddit-cell": isRedditItem(item()),
      }}
      tabindex="-1"
      {...ids()}
      data-signal={item().signal}
      data-kept={item().hearted ? "" : undefined}
      data-read={item().read && !props.archive ? "" : undefined}
      onFocus={props.onFocus}
      onMouseEnter={props.onFocus}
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
        <ResponsiveImage item={item()} sizes={props.sizes} alt="" />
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
        <Show when={chip()}>
          {(action) => (
            <span
              class="signal-mobile-chip"
              data-action={action()}
              aria-hidden="true"
            >
              <Icon
                name={action()}
                size={14}
                filled={action() === "keep" ? true : undefined}
              />
            </span>
          )}
        </Show>
        <div class="cell-actions signal-actions">
          <For
            each={
              [
                "boost",
                "bury",
                "keep",
                ...(props.onSimilar ? (["similar"] as const) : []),
                "copy-link",
              ] as const
            }
          >
            {(action) => {
              const pressed = () =>
                action === "boost"
                  ? item().signal === 1
                  : action === "bury"
                    ? item().signal === -1
                    : action === "keep"
                      ? item().hearted
                      : undefined;
              return (
                <button
                  type="button"
                  class={action === "keep" ? "heart" : action}
                  classList={{
                    selected: !!pressed(),
                    activated: action === "copy-link" && props.linkActionActive,
                  }}
                  aria-label={
                    action === "boost"
                      ? "Boost"
                      : action === "bury"
                        ? "Bury"
                        : action === "keep"
                          ? "Keep"
                          : action === "similar"
                            ? "Similar"
                            : "Copy link"
                  }
                  aria-pressed={pressed()}
                  onPointerDown={stop}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (action === "boost")
                      props.onSignal(item().signal === 1 ? 0 : 1);
                    else if (action === "bury")
                      props.onSignal(item().signal === -1 ? 0 : -1);
                    else if (action === "keep") props.onHeart();
                    else if (action === "similar") props.onSimilar?.();
                    else props.onCopy();
                  }}
                >
                  <Icon
                    name={
                      action === "copy-link" && props.linkActionActive
                        ? "check"
                        : action
                    }
                    size={14}
                    filled={action === "keep" ? item().hearted : undefined}
                  />
                </button>
              );
            }}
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
          <span class="match-age">
            {"· "}
            {props.archive
              ? `kept ${relativeTime(item().hearted_ts || item().published_ts)}`
              : relativeTime(item().published_ts)}
          </span>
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

/** The `sizes` hint for a result's photo. */
export const resultImageSizes = `${phoneViewportQuery} calc((100vw - 36px) / 2), 240px`;
