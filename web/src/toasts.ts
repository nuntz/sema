import { createSignal } from "solid-js";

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
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The time the toast has left; undefined while it stays until replaced.
  let remaining: number | undefined;
  let deadline = 0;
  const holds = new Set<"hover" | "focus">();
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const held = () => holds.size > 0 && toast()?.kind === "error";
  const run = () => {
    if (timer || remaining === undefined || held()) return;
    deadline = Date.now() + remaining;
    timer = setTimeout(dismiss, remaining);
  };
  const dismiss = () => {
    stop();
    // The toast's element goes with it, so it reports no leave or blur.
    holds.clear();
    setToast(undefined);
  };
  return {
    toast,
    show(kind: ToastKind, message: string, action?: ToastAction) {
      stop();
      setToast({ id: ++id, kind, message, action });
      remaining = lifetime[kind];
      run();
    },
    dismiss,
    /** Holds an error while the pointer is over it or focus is in it; its
     * time left runs on once neither holds it. */
    hold(reason: "hover" | "focus", on: boolean) {
      if (on) holds.add(reason);
      else holds.delete(reason);
      if (held() && timer) {
        remaining = Math.max(0, deadline - Date.now());
        stop();
      } else run();
    },
    dispose: stop,
  };
}
