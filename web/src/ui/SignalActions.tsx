import {
  createEffect,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Icon } from "../components/Icon";
import {
  buryDisabled,
  clusterActions,
  type SignalValue,
  signalActionLabel,
} from "../signal-feedback";
import type { Item } from "../types";

export function SignalActions(props: {
  item: Item;
  size: "S" | "M" | "L";
  archive?: boolean;
  compact?: boolean;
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
  const actions = () =>
    props.compact
      ? [...pressedActions(), "more" as const]
      : props.archive
        ? (["keep", "more"] as const)
        : clusterActions(props.size);
  // A compact row too long for the band beside the corner (or the Peek, or a
  // video's Play) wraps, so More drops under the pressed markers rather than
  // meeting the age or time-left marker, which stays (#93).
  let row!: HTMLDivElement;
  const bandNeighbours = ":scope > :is(.cell-corner, .peek-pill, .video-play)";
  const [maxWidth, setMaxWidth] = createSignal<number>();
  const measure = () => {
    const cell = row.parentElement;
    const button = row.firstElementChild?.getBoundingClientRect();
    if (!props.compact || !cell || !button || button.width < 1)
      return setMaxWidth(undefined);
    const style = getComputedStyle(row);
    const gap = Number.parseFloat(style.columnGap) || 0;
    let end = Number.POSITIVE_INFINITY;
    for (const other of cell.querySelectorAll(bandNeighbours)) {
      const r = other.getBoundingClientRect();
      if (r.width < 1 || r.top >= button.bottom || r.bottom <= button.top)
        continue;
      end = Math.min(end, r.left);
    }
    if (!Number.isFinite(end)) return setMaxWidth(undefined);
    // Whole buttons, each with a gap after it, so the last keeps a gap from
    // the corner; the row's own padding, a text cell's tray, goes around.
    const fit = Math.max(
      1,
      Math.floor((end - button.left) / (button.width + gap)),
    );
    setMaxWidth(
      fit * button.width +
        (fit - 1) * gap +
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.paddingRight),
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
    measure();
  });
  return (
    <div
      ref={row}
      class="cell-actions signal-actions"
      classList={{ "story-actions": props.story }}
      style={
        maxWidth() === undefined
          ? undefined
          : { "flex-wrap": "wrap", "max-width": `${maxWidth()}px` }
      }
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
                ? props.item.hearted
                  ? "Remove from archive"
                  : "Keep in archive"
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
