import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { SignalNotice } from "../signal-feedback";

/** Whether the current notice's 6s are up; each new notice restarts them. */
export function createSignalHintExpiry(notice: () => SignalNotice | undefined) {
  const [expired, setExpired] = createSignal(false);
  createEffect(() => {
    const current = notice();
    setExpired(false);
    if (!current) return;
    const timer = window.setTimeout(() => setExpired(true), 6000);
    onCleanup(() => window.clearTimeout(timer));
  });
  return expired;
}

/** The Signal hint. On desktop it is a bar under the header and speaks for
 * itself (`live`); on a phone it floats in the notice stack, whose live
 * region speaks for it (#138). */
export function SignalHint(props: {
  notice: SignalNotice;
  live: boolean;
  onUndo(notice: SignalNotice): void;
}) {
  return (
    <div
      class="signal-hint"
      role={props.live ? "status" : undefined}
      aria-live={props.live ? "polite" : undefined}
    >
      <i aria-hidden="true" />
      <span>{props.notice.text}</span>
      <Show when={props.notice.undo}>
        <button type="button" onClick={() => props.onUndo(props.notice)}>
          Undo
        </button>
      </Show>
    </div>
  );
}
