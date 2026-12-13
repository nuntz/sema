import { createSignal } from "solid-js";

export type OverlayKind =
  | "reader"
  | "lightbox"
  | "action-sheet"
  /** The desktop reader header's More menu. */
  | "reader-menu"
  | "similar"
  | "feeds"
  | "keyboard-help"
  | "search"
  | "filter-sheet"
  | "feeds-dialog";

export type KeyOwner = OverlayKind | "grid" | "transient";
export interface KeyOwnership {
  owner: KeyOwner;
  overlays: readonly OverlayKind[];
}

interface HistoryState {
  sema?: unknown;
  semaOverlayID?: unknown;
  semaOverlaySession?: unknown;
  [key: string]: unknown;
}

export interface OverlayHistoryLike {
  readonly state: unknown;
  pushState(data: unknown, unused: string): void;
  replaceState(data: unknown, unused: string): void;
  back(): void;
  go(delta: number): void;
}

export interface PopStateSource {
  addEventListener(
    type: "popstate",
    listener: (event: PopStateEvent) => void,
  ): void;
  removeEventListener(
    type: "popstate",
    listener: (event: PopStateEvent) => void,
  ): void;
}

interface OverlayEntry {
  id: number;
  kind: OverlayKind;
  onPop: () => void;
  pushed: boolean;
  history: boolean;
}

export interface OverlayHistory {
  pushOverlay(kind: OverlayKind, onPop: () => void, history?: boolean): void;
  /** Adds another history entry of `kind` over one already open, as each
   * step of a Similar walk does (#151): Back pops only the top one, and
   * `closeOverlay` closes them all. */
  stackOverlay(kind: OverlayKind, onPop: () => void): void;
  keyboard(transient?: boolean, base?: "grid" | "reader"): KeyOwnership;
  closeOverlay(kind: OverlayKind): void;
  /** Drops every overlay without closing it, in one step back through their
   * history entries: App calls it as it unmounts, so the first Back on
   * sign-in doesn't land on a stale entry (#173). */
  clear(): void;
  destroy(): void;
}

let sessionSequence = 0;

export function createOverlayHistory(
  history: OverlayHistoryLike,
  events: PopStateSource,
): OverlayHistory {
  const session = `${Date.now()}-${++sessionSequence}`;
  let nextID = 0;
  let programmaticPops = 0;
  const entries: OverlayEntry[] = [];
  // The position of the entry the browser is on, and of the last one past it.
  let current = 0;
  let last = 0;
  const [stack, setStack] = createSignal<OverlayKind[]>([]);
  const publish = () => setStack(entries.map((entry) => entry.kind));

  // Where an entry sits in this session's history: the session's base entry
  // is 0 and each Overlay entry its ID, which grows with every push. An entry
  // an earlier session wrote, all behind this one's base, is `stale`; one no
  // Sema session wrote, such as a fragment link's, is `outside`.
  const base = 0;
  const stale = -1;
  const outside = -2;
  const positionOf = (state: unknown): number => {
    const entry = state as HistoryState | null;
    if (typeof entry?.semaOverlaySession !== "string") return outside;
    return entry.semaOverlaySession === session &&
      typeof entry.semaOverlayID === "number"
      ? entry.semaOverlayID
      : stale;
  };

  const stateFor = (entry: OverlayEntry): HistoryState => {
    const current = history.state;
    const state =
      current && typeof current === "object"
        ? { ...(current as HistoryState) }
        : {};
    return {
      ...state,
      sema: entry.kind,
      semaOverlayID: entry.id,
      semaOverlaySession: session,
    };
  };

  const add = (entry: OverlayEntry) => {
    entries.push(entry);
    publish();
    if (entry.history && programmaticPops === 0) pushEntry(entry);
  };

  const pushEntry = (entry: OverlayEntry) => {
    history.pushState(stateFor(entry), "");
    entry.pushed = true;
    // A push drops every entry past this one, so this is the last.
    current = last = entry.id;
  };

  const flushDeferredPushes = () => {
    if (programmaticPops > 0) return;
    for (const entry of entries) {
      if (entry.history && !entry.pushed) pushEntry(entry);
    }
  };

  const onPopState = (event: PopStateEvent) => {
    const from = current;
    const landed = positionOf(event.state);
    current = landed;
    if (programmaticPops > 0) {
      programmaticPops--;
      flushDeferredPushes();
      return;
    }

    const targetIndex = entries.findIndex(
      (entry) => entry.pushed && entry.id === landed,
    );
    // An entry already closed (Forward after the Back that closed it) closes
    // only the Overlays above it; an entry outside this session closes all.
    const above =
      targetIndex >= 0
        ? targetIndex + 1
        : landed > base
          ? entries.findIndex((entry) => entry.pushed && entry.id > landed)
          : 0;
    const popped = above < 0 ? [] : entries.splice(above);
    publish();
    for (let index = popped.length - 1; index >= 0; index--)
      popped[index].onPop();
    if (popped.length === 0) stepPast(from, landed);
  };

  // A popstate that closed nothing landed on a dead entry, or came from one:
  // Back and Forward each move one layer, so step once more the same way,
  // and Forward only while an entry lies past this one. A stale entry is
  // dead and lies behind. One reached from a stale entry has no known
  // direction and stays put, so a Forward onto a stale entry comes back
  // once rather than bouncing. An outside entry is never stepped past.
  const stepPast = (from: number, landed: number) => {
    if (landed === stale || (from >= base && landed >= base && landed < from))
      history.back();
    else if (from >= base && landed > from && landed < last) history.go(1);
  };

  // One step back through every pushed entry, so one popstate answers it.
  const stepBack = (closing: OverlayEntry[]) => {
    const pushed = closing.filter((entry) => entry.pushed).length;
    if (pushed === 0) return;
    programmaticPops++;
    if (pushed === 1) history.back();
    else history.go(-pushed);
  };

  // The entry the session starts on is its base. An Overlay entry left there
  // by the session before a reload names an Overlay no longer open, so the
  // base replaces it, and the first Back moves off the grid's entry (#214).
  const { sema, semaOverlayID, semaOverlaySession, ...kept } =
    history.state && typeof history.state === "object"
      ? (history.state as HistoryState)
      : ({} as HistoryState);
  history.replaceState(
    { ...kept, semaOverlayID: base, semaOverlaySession: session },
    "",
  );
  events.addEventListener("popstate", onPopState);

  return {
    keyboard(transient = false, base = "grid") {
      // Reader remains mounted during its exit animation after its history pop.
      const overlays =
        base === "reader" && !stack().includes("reader")
          ? ["reader" as const, ...stack()]
          : stack();
      return {
        owner: transient ? "transient" : (overlays.at(-1) ?? "grid"),
        overlays,
      };
    },

    pushOverlay(kind, onPop, history = true) {
      const existing = entries.find((entry) => entry.kind === kind);
      if (existing) {
        existing.onPop = onPop;
        return;
      }
      const entry: OverlayEntry = {
        id: ++nextID,
        kind,
        onPop,
        pushed: false,
        history,
      };
      add(entry);
    },

    stackOverlay(kind, onPop) {
      add({ id: ++nextID, kind, onPop, pushed: false, history: true });
    },

    closeOverlay(kind) {
      const closing = entries.filter((entry) => entry.kind === kind);
      if (closing.length === 0) return;
      entries.splice(
        0,
        entries.length,
        ...entries.filter((entry) => entry.kind !== kind),
      );
      publish();
      stepBack(closing);
    },

    clear() {
      const closing = entries.splice(0);
      publish();
      stepBack(closing);
    },

    destroy() {
      events.removeEventListener("popstate", onPopState);
      entries.length = 0;
      publish();
    },
  };
}

let browserOverlayHistory: OverlayHistory | undefined;

function browserHistory(): OverlayHistory {
  if (!browserOverlayHistory)
    browserOverlayHistory = createOverlayHistory(window.history, window);
  return browserOverlayHistory;
}

/** Starts the page's overlay history at boot, so an Overlay entry a reload
 * left is replaced before the first Back (#214). */
export function startOverlayHistory(): void {
  browserHistory();
}

export function pushOverlay(
  kind: OverlayKind,
  onPop: () => void,
  history = true,
): void {
  browserHistory().pushOverlay(kind, onPop, history);
}

export function stackOverlay(kind: OverlayKind, onPop: () => void): void {
  browserHistory().stackOverlay(kind, onPop);
}

export function closeOverlay(kind: OverlayKind): void {
  browserHistory().closeOverlay(kind);
}

export function clearOverlays(): void {
  browserHistory().clear();
}

export function keyOwnership(
  transient = false,
  base: "grid" | "reader" = "grid",
): KeyOwnership {
  return browserHistory().keyboard(transient, base);
}
