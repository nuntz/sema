import { createSignal } from "solid-js";
import { createPausableCountdown, type PauseReason } from "./countdown";

/** What a toast reports: a success, a neutral note, an error, or work in
 * progress whose result will replace it (a Send's "Sending"). */
export type ToastKind = "success" | "info" | "error" | "progress";

/** The one thing an error lets the user do about it, beside its dismiss ×. */
export type ToastAction = { label: string; run(): void };

export type Toast = {
  id: number;
  kind: ToastKind;
  message: string;
  action?: ToastAction;
};

/** How long each kind stays (#139). An error stays long enough to read and
 * pauses while hovered or focused; progress stays until its result replaces
 * it. */
const lifetime: Record<ToastKind, number | undefined> = {
  success: 2_320,
  info: 2_320,
  error: 6_000,
  progress: undefined,
};

/** The single toast slot: a new toast replaces the last in place. */
export function createToasts() {
  const [toast, setToast] = createSignal<Toast>();
  let id = 0;
  const dismiss = () => {
    // The toast's element goes with it, so it reports no leave or blur.
    countdown.cancel();
    setToast(undefined);
  };
  const countdown = createPausableCountdown(dismiss);
  return {
    toast,
    show(kind: ToastKind, message: string, action?: ToastAction) {
      setToast({ id: ++id, kind, message, action });
      countdown.start(lifetime[kind], { pausable: kind === "error" });
    },
    dismiss,
    /** Holds an error while the pointer is over it or focus is in it; its
     * time left runs on once neither holds it. */
    hold(reason: PauseReason, on: boolean) {
      countdown.pause(reason, on);
    },
    dispose: () => countdown.cancel(),
  };
}
