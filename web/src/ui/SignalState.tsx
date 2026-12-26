import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { Icon } from "../components/Icon";
import { type SignalValue, signalWhy } from "../signal-feedback";
import { createLineFit, fitsWhole } from "./line-fit";

export function createSignalFresh(value: () => SignalValue) {
  const [fresh, setFresh] = createSignal(false);
  let previous = value();
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const next = value();
    if (next === previous) return;
    previous = next;
    clearTimeout(timer);
    const animate =
      next === 1 &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setFresh(animate);
    if (animate) timer = setTimeout(() => setFresh(false), 160);
  });
  onCleanup(() => clearTimeout(timer));
  return fresh;
}
/** The Kept marker: a cell's own on the Front Page, or the first mark of an
 * Archive cell's corner (#95). */
export function KeptMarker() {
  return (
    <span class="kept-marker" aria-hidden="true">
      <Icon name="keep" size={14} filled={true} />
    </span>
  );
}
/** A phone cell's Signal chip. A live Kept Item is always Boosted, so a Kept
 * cell's chip is the Kept one and no Kept marker stacks under it (#84). */
export function SignalMarker(props: { value: SignalValue; kept?: boolean }) {
  const action = () =>
    props.value === 1 ? (props.kept ? "keep" : "boost") : "bury";
  return (
    <Show when={props.value !== 0}>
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
    </Show>
  );
}
/** A Signal line, full where its line holds it and short where it doesn't,
 * never an ellipsis (#181). */
export function SignalWhy(props: {
  value: SignalValue;
  story?: boolean;
  onUndo(): void;
}) {
  let line!: HTMLSpanElement;
  const text = (form: "full" | "short") =>
    signalWhy(props.value, props.story, form).replace(" · undo", "");
  createLineFit(
    () => line,
    "data-fit",
    ["full", "short"],
    (line) =>
      fitsWhole(line) &&
      fitsWhole(
        line.querySelector(`[data-form="${line.getAttribute("data-fit")}"]`),
      ),
    () => [props.value, props.story],
  );
  return (
    <span class="signal-why" ref={line}>
      <span class="signal-why-text" data-form="full">
        {text("full")}
      </span>
      <span class="signal-why-text" data-form="short">
        {text("short")}
      </span>
      <Show when={props.value === -1}>
        <span class="signal-why-undo">
          {" · "}
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              props.onUndo();
            }}
          >
            undo
          </button>
        </span>
      </Show>
    </span>
  );
}
