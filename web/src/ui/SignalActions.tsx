import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { Icon } from "../components/Icon";
import {
  type ActionBand,
  actionBandRow,
  buryDisabled,
  clusterActions,
  keepActionLabel,
  type SignalValue,
  sameBand,
  signalActionLabel,
} from "../signal-feedback";
import type { Item } from "../types";

// Measures a cell's action band (`ActionBand`) from the row's first button,
// in px from the cell's left edge, so scrolling leaves it unchanged: how far
// its own line and the line under it run before the corner, the Peek, a
// video's Play or the cell's far inset. `dropBy` is how far the row is
// dropped now, in px, which is taken off, so the band is its undropped line.
// `markerFollows` says the cell's Kept marker follows the full row on the
// row's line; its right edge (`trail`) is read from its computed style, which
// places it even while a compact row hides it.
const bandNeighbours = ":scope > :is(.cell-corner, .peek-pill, .video-play)";
export function measureActionBand(
  row: HTMLElement,
  dropBy: number,
  markerFollows: boolean,
): ActionBand | undefined {
  const cell = row.parentElement;
  const button = row.firstElementChild?.getBoundingClientRect();
  if (!cell || !button || button.width < 1) return undefined;
  const style = getComputedStyle(row);
  // One gap between buttons and between lines (`gap`).
  const gap = Number.parseFloat(style.columnGap) || 0;
  const box = cell.getBoundingClientRect();
  // The row keeps its inset from the cell's far edge, as from its near one.
  const far = box.right - (button.left - box.left);
  const top = button.top - dropBy;
  const nextTop = top + button.height + gap;
  let first = far;
  let next = far;
  for (const other of cell.querySelectorAll(bandNeighbours)) {
    const r = other.getBoundingClientRect();
    if (r.width < 1) continue;
    if (r.top < top + button.height && r.bottom > top)
      first = Math.min(first, r.left);
    if (r.top < nextTop + button.height && r.bottom > nextTop)
      next = Math.min(next, r.left);
  }
  const marker = markerFollows
    ? cell.querySelector<HTMLElement>(":scope > .kept-marker")
    : null;
  const markerStyle = marker && getComputedStyle(marker);
  const trail = markerStyle
    ? cell.clientLeft +
      Number.parseFloat(markerStyle.left) +
      Number.parseFloat(markerStyle.width)
    : Number.NaN;
  return {
    start: button.left - box.left,
    first: first - box.left,
    next: next - box.left,
    button: button.width,
    gap,
    ...(Number.isFinite(trail) ? { trail } : {}),
  };
}

export function SignalActions(props: {
  item: Item;
  size: "S" | "M" | "L";
  archive?: boolean;
  story?: boolean;
  onSignal(item: Item, value: SignalValue): void;
  onHeart(item: Item): void;
  onMore(): void;
}) {
  // A compact row moves its feedback into More, except a pressed Boost or
  // Bury, which stays as the cell's marker (#96), and a Kept cell's pressed
  // Keep beside it, so the cell needs no Kept marker of its own (#93).
  const pressedActions = () =>
    props.archive
      ? []
      : [
          ...(props.item.signal === 1
            ? (["boost"] as const)
            : props.item.signal === -1
              ? (["bury"] as const)
              : []),
          ...(props.item.hearted ? (["keep"] as const) : []),
        ];
  const fullActions = () =>
    props.archive ? (["keep", "more"] as const) : clusterActions(props.size);
  const compactActions = () => [...pressedActions(), "more" as const];
  // A desktop S text cell's Kept marker follows its full row on the row's
  // line, so the band holds it too; a compact row's pressed Keep takes its
  // place (#179).
  const markerFollows = createMemo(
    () =>
      props.size === "S" &&
      !props.story &&
      !props.archive &&
      !props.item.media_url &&
      props.item.hearted,
  );
  // The row follows its measured band (#179): full where the band holds it,
  // compact where it doesn't, wrapping or dropping a line where even the
  // compact row doesn't fit, so the corner never gives way (#93).
  let row!: HTMLDivElement;
  const [band, setBand] = createSignal<ActionBand | undefined>(undefined, {
    equals: sameBand,
  });
  const layout = createMemo(
    () => actionBandRow(band(), fullActions().length, compactActions().length),
    undefined,
    {
      equals: (a, b) =>
        a.compact === b.compact && a.perLine === b.perLine && a.drop === b.drop,
    },
  );
  // A Read changes the Item object but leaves the buttons and band alone.
  const actions = createMemo(
    () => (layout().compact ? compactActions() : fullActions()),
    undefined,
    {
      equals: (a, b) =>
        a.length === b.length && a.every((action, i) => action === b[i]),
    },
  );
  // How far a dropped row moves, in px: to the line under its band.
  const dropBy = () => {
    const b = band();
    return b && layout().drop ? b.button + b.gap : 0;
  };
  const measure = () =>
    setBand(measureActionBand(row, untrack(dropBy), untrack(markerFollows)));
  const maxWidth = () => {
    const b = band();
    const perLine = layout().perLine;
    if (!b || perLine === undefined) return undefined;
    const style = getComputedStyle(row);
    return (
      perLine * b.button +
      (perLine - 1) * b.gap +
      Number.parseFloat(style.paddingLeft) +
      Number.parseFloat(style.paddingRight)
    );
  };
  onMount(() => {
    const cell = row.parentElement;
    if (!cell) return;
    // The corner's width moves with its label and the fonts.
    const observer = new ResizeObserver(measure);
    observer.observe(cell);
    for (const other of cell.querySelectorAll(bandNeighbours))
      observer.observe(other);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    actions();
    markerFollows();
    measure();
  });
  return (
    <div
      ref={row}
      class="cell-actions signal-actions"
      classList={{ "story-actions": props.story }}
      style={{
        "flex-wrap": maxWidth() === undefined ? undefined : "wrap",
        "max-width": maxWidth() === undefined ? undefined : `${maxWidth()}px`,
        translate: dropBy() ? `0 ${dropBy()}px` : undefined,
      }}
    >
      <For each={actions()}>
        {(action) => {
          const pressed = () =>
            action === "boost"
              ? props.item.signal === 1
              : action === "bury"
                ? props.item.signal === -1
                : action === "keep"
                  ? props.item.hearted
                  : false;
          const disabled = () => action === "bury" && buryDisabled(props.item);
          const label = () =>
            action === "boost" || action === "bury"
              ? signalActionLabel(props.item.signal, action, props.item.hearted)
              : action === "keep"
                ? keepActionLabel(props.item.hearted)
                : "More actions";
          return (
            <button
              type="button"
              class={action === "keep" ? "heart" : action}
              classList={{ selected: pressed() }}
              data-action={action}
              aria-label={label()}
              title={label()}
              aria-pressed={action === "more" ? undefined : pressed()}
              aria-haspopup={action === "more" ? "dialog" : undefined}
              disabled={disabled()}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (disabled()) return;
                if (action === "boost")
                  props.onSignal(props.item, pressed() ? 0 : 1);
                else if (action === "bury")
                  props.onSignal(props.item, pressed() ? 0 : -1);
                else if (action === "keep") props.onHeart(props.item);
                else props.onMore();
              }}
            >
              <Show
                when={action === "keep"}
                fallback={<Icon name={action} size={14} />}
              >
                <Icon name="keep" size={14} filled={props.item.hearted} />
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}
