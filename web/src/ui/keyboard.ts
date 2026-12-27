import type { ItemWindow } from "../item-view";
import type { KeyOwner, KeyOwnership, OverlayKind } from "./overlay-history";

export type GridCommand =
  | "page-down"
  | "page-up"
  | "down"
  | "up"
  | "left"
  | "right"
  | "open"
  | "like"
  | "dislike"
  | "heart"
  | "read"
  | "mark-below"
  | "headlines"
  | "end"
  | "home"
  | "undo"
  | "copy"
  | "original"
  | "image"
  | "order"
  | "similar"
  | "send";
export type AppCommand =
  | "toggle-help"
  | "close-help"
  | "toggle-archive"
  | "toggle-unread"
  | "expand-dock"
  | "close-dock";
export type ReaderCommand =
  | "play"
  | "close"
  | "next"
  | "previous"
  | "page-down"
  | "page-up"
  | "like"
  | "dislike"
  | "heart"
  | "copy"
  | "original"
  | "similar"
  | "send";

const gridBindings: Record<string, GridCommand> = {
  " ": "page-down",
  PageDown: "page-down",
  PageUp: "page-up",
  j: "down",
  ArrowDown: "down",
  k: "up",
  ArrowUp: "up",
  h: "left",
  ArrowLeft: "left",
  l: "right",
  ArrowRight: "right",
  Enter: "open",
  o: "open",
  "+": "like",
  ".": "like",
  "-": "dislike",
  ",": "dislike",
  f: "heart",
  m: "read",
  M: "mark-below",
  e: "headlines",
  End: "end",
  G: "end",
  Home: "home",
  u: "undo",
  c: "copy",
  i: "image",
  v: "original",
  t: "order",
  r: "similar",
  s: "send",
};

const appBindings: Record<string, AppCommand> = {
  "?": "toggle-help",
  Escape: "close-help",
  A: "toggle-archive",
  a: "toggle-unread",
  // The Dock sits beside the grid and the reader, so its keys are the App's (#134).
  d: "expand-dock",
  D: "close-dock",
};

const readerBindings: Record<string, ReaderCommand> = {
  i: "play",
  Escape: "close",
  n: "next",
  j: "next",
  p: "previous",
  k: "previous",
  " ": "page-down",
  PageDown: "page-down",
  PageUp: "page-up",
  "+": "like",
  ".": "like",
  "-": "dislike",
  ",": "dislike",
  f: "heart",
  K: "heart",
  c: "copy",
  v: "original",
  r: "similar",
  s: "send",
};

export const gridCommand = (key: string): GridCommand | undefined =>
  gridBindings[key];
export const appCommand = (key: string): AppCommand | undefined =>
  appBindings[key];
export const readerCommand = (key: string): ReaderCommand | undefined =>
  readerBindings[key];

export const scopeShortcuts: Record<"unread" | ItemWindow, string> = {
  unread: "g → u",
  today: "g → t",
  yesterday: "g → y",
  all: "g → a",
};
export type GoCommand = "unread" | ItemWindow | "archive" | "settings";
export const goCommand = (key: string): GoCommand | undefined =>
  (
    ({
      u: "unread",
      t: "today",
      y: "yesterday",
      a: "all",
      r: "archive",
      s: "settings",
    }) as Record<string, GoCommand>
  )[key];

/** A focused control that keeps Space and Enter for itself. */
export const isFocusedControl = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches("button, input, select, textarea, summary"));

/** Plain Space aimed at the page rather than a focused control, as YouTube's own. */
export const isVideoToggleKey = (
  event: Pick<
    KeyboardEvent,
    "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "target"
  >,
): boolean =>
  event.key === " " &&
  !event.shiftKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey &&
  !isFocusedControl(event.target);

/** Whether a focused control keeps Space or Enter for itself, wherever it
 * sits: a header's, a Tag strip's or a cell's own buttons alike. Only a cell's
 * open target hands them to the surface around it, as the grid's, Search's
 * and Similar's cells do. */
export const controlKeepsKey = (
  event: Pick<KeyboardEvent, "key" | "target">,
): boolean => {
  if (event.key !== " " && event.key !== "Enter") return false;
  const control =
    event.target instanceof Element
      ? event.target.closest("button, a, summary")
      : null;
  return (
    !!control && !control.matches(".cell-main, .story-lead, .story-headline")
  );
};

export function isEditingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches("input, textarea, select"))
  );
}

export const characterShortcut = (
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
): boolean =>
  event.key.length === 1 &&
  event.key !== " " &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey;

export function readCharacterShortcuts(): boolean {
  try {
    return localStorage.getItem("sema:character-shortcuts") !== "off";
  } catch {
    return true;
  }
}

// Keep the historical permissions explicit, including overlays underneath help.
// Transient menus suppress sequences, but still permit global view shortcuts.
const globalOwners: readonly KeyOwner[] = [
  "grid",
  "reader",
  "action-sheet",
  "similar",
  "feeds",
  "keyboard-help",
  "search",
  "transient",
  "feeds-dialog",
];
const gridBlockers: readonly OverlayKind[] = [
  "reader",
  "keyboard-help",
  "search",
  "similar",
  "feeds",
];
export const appShortcutPermissions = {
  "toggle-help": { owners: globalOwners, blocked: [] },
  "close-help": { owners: globalOwners, blocked: [] },
  search: { owners: globalOwners, blocked: ["reader", "similar"] },
  "go-prefix": {
    owners: ["grid", "feeds"],
    blocked: [
      "reader",
      "keyboard-help",
      "search",
      "similar",
      "action-sheet",
      "feeds-dialog",
    ],
  },
  "toggle-unread": {
    owners: ["grid", "action-sheet", "transient"],
    blocked: gridBlockers,
  },
  "toggle-archive": { owners: globalOwners, blocked: [] },
  undo: {
    owners: ["grid", "action-sheet", "transient"],
    blocked: gridBlockers,
  },
  "expand-dock": { owners: ["grid", "reader"], blocked: [] },
  "close-dock": { owners: ["grid", "reader"], blocked: [] },
} satisfies Record<
  string,
  { owners: readonly KeyOwner[]; blocked: readonly OverlayKind[] }
>;

export function allowsAppShortcut(
  command: keyof typeof appShortcutPermissions,
  ownership: KeyOwnership,
): boolean {
  const rule: { owners: readonly KeyOwner[]; blocked: readonly OverlayKind[] } =
    appShortcutPermissions[command];
  return (
    rule.owners.includes(ownership.owner) &&
    !ownership.overlays.some(
      (kind) =>
        kind === "lightbox" ||
        kind === "filter-sheet" ||
        rule.blocked.includes(kind),
    )
  );
}

// The App owns the single sequence; Grid only supplies the home action.
export function createGoSequence() {
  let deadline = 0;
  return {
    clear() {
      deadline = 0;
    },
    key(key: string, now: number): GoCommand | "home" | "prefix" | undefined {
      const pending = deadline > now;
      deadline = 0;
      if (pending) return key === "g" ? "home" : goCommand(key);
      if (key === "g") {
        deadline = now + 600;
        return "prefix";
      }
    },
  };
}
