import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { SignalNotice } from "../signal-feedback";

/** Whether the current notice's 6s are up; each new notice restarts them. */
export function createSignalHintTimeout(
  notice: () => SignalNotice | undefined,
) {
  const [timedOut, setTimedOut] = createSignal(false);
  createEffect(() => {
    const current = notice();
    setTimedOut(false);
    if (!current) return;
    const timer = window.setTimeout(() => setTimedOut(true), 6000);
    onCleanup(() => window.clearTimeout(timer));
  });
  return timedOut;
}

/** The Signal hint. It floats in the notice stack at every width, whose live
 * region speaks for it (#138, #140). */
export function SignalHint(props: {
  notice: SignalNotice;
  onUndo(notice: SignalNotice): void;
}) {
  return (
    <div class="signal-hint">
      <span>{props.notice.text}</span>
      <Show when={props.notice.undo}>
        <button type="button" onClick={() => props.onUndo(props.notice)}>
          Undo
        </button>
      </Show>
    </div>
  );
}
