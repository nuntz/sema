import { For, Show } from "solid-js";
import { useClock } from "../clock";
import { Icon } from "../components/Icon";
import { headlineText } from "../grid-display";
import {
  type LayoutCell,
  type LayoutShelf,
  shelfHeadlineHeight,
  shelfHeadlines,
} from "../layout/justified";
import { type ReadStateContext, readVisualState } from "../layout/read-state";
import type { Item, Story } from "../types";
import { StoryHeadline } from "./StoryCell";

/**
 * The full-width strip under a desktop row holding the Headlines its expanded
 * Story's cell doesn't show (#241). It draws the outline the cell and the
 * shelf share from beside the cell, not in it: the card clips what it holds,
 * and its own border fades between states where the shelf must not.
 */
export function StoryShelf(props: {
  story: Story;
  /** The expanded Story's cell, which the outline runs around. */
  cell: LayoutCell;
  shelf: LayoutShelf;
  archive?: boolean;
  readContext: ReadStateContext;
  /** Fades in and drops; fixed for as long as the shelf is mounted. */
  enters: boolean;
  focusedCell(id: string): boolean;
  onFocus(id: string): void;
  onHover(id: string): void;
  onOpen(item: Item): void;
  onExternalOpen(item: Item): void;
  /** Shows the Headlines past the cap; `byKey` moves focus to the first. */
  onReveal(byKey: boolean): void;
  onClose(): void;
}) {
  useClock();
  const lead = () => props.story.items[0];
  const headlines = () => shelfHeadlines(props.shelf, props.story.items);
  const cellTop = () => props.cell.offsetY ?? 0;
  const cellHeight = () => props.cell.height ?? 0;
  const cellBottom = () => cellTop() + cellHeight();
  // Where the cell stops short of the shelf's edge, the outline turns a
  // concave corner into the shelf's top edge; at the edge it runs straight on.
  const insetLeft = () => props.cell.left > 0.5;
  const insetRight = () =>
    props.cell.left + props.cell.width < props.shelf.width - 0.5;
  return (
    <div
      class="story-shelf"
      classList={{
        "is-read": readVisualState(
          props.readContext,
          props.story.items.every((item) => item.read),
        ).dimmed,
        "joins-left": !insetLeft(),
        "joins-right": !insetRight(),
      }}
      data-shelf-story={props.story.story_id}
      data-signal={props.archive ? 0 : (lead()?.signal ?? 0)}
    >
      <section
        class="shelf"
        classList={{ enters: props.enters }}
        aria-label={`More Headlines for ${headlineText(lead()?.title ?? "")}`}
        style={{
          top: `${props.shelf.top}px`,
          width: `${props.shelf.width}px`,
          height: `${props.shelf.height}px`,
        }}
      >
        <div
          class="shelf-headlines"
          style={{
            "--shelf-strip-h": `${shelfHeadlineHeight}px`,
            "grid-template-columns": `repeat(${props.shelf.columns}, minmax(0, 1fr))`,
          }}
        >
          <For each={headlines()}>
            {(item) => (
              <StoryHeadline
                leadTitle={lead()?.title ?? ""}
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
          <Show when={props.shelf.hidden > 0}>
            <button
              type="button"
              class="story-more shelf-more"
              // A key's click carries no press count.
              onClick={(event) => props.onReveal(event.detail === 0)}
            >
              +{props.shelf.hidden} more
            </button>
          </Show>
        </div>
        <Show when={props.shelf.closes}>
          <button
            type="button"
            class="story-more shelf-close"
            onClick={props.onClose}
          >
            Show less
            <Icon name="chevron-up" size={12} />
          </button>
        </Show>
      </section>
      <span
        class="shelf-join"
        aria-hidden="true"
        style={{
          left: `${props.cell.left}px`,
          top: `${cellBottom()}px`,
          width: `${props.cell.width}px`,
          // Over the gap and the shelf's top edge.
          height: `${props.shelf.top - cellBottom() + 1}px`,
        }}
      />
      <span
        class="shelf-frame"
        aria-hidden="true"
        style={{
          left: `${props.cell.left}px`,
          top: `${cellTop()}px`,
          width: `${props.cell.width}px`,
          height: `${cellHeight()}px`,
        }}
      />
    </div>
  );
}
