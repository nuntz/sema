import type { ItemWindow } from "../item-view";
import type { GridScope, Order } from "../types";

export interface EmptyStateAction {
  label: string;
  key?: string;
  run(): void;
}

export interface EmptyStateInputs {
  scope?: GridScope;
  scopeTitle?: string;
  itemWindow?: ItemWindow;
  unreadOnly?: boolean;
  order: Order;
  phone: boolean;
  clearedCount?: number;
  onClearScope?(): void;
  onShowAll?(): void;
  onShowRead?(): void;
  onToggleOrder?(): void;
  onOpenArchive?(): void;
  onSelectView?(view: "today" | "yesterday"): void;
}

export function emptyState(input: EmptyStateInputs) {
  const count = input.clearedCount ?? 0;
  const body =
    count > 0
      ? `You cleared ${count} ${count === 1 ? "Item" : "Items"}. New ones land here as they are fetched.`
      : "Nothing unread here right now. New arrivals land here as they are fetched.";
  const showRead: EmptyStateAction = {
    label: "Show read items",
    key: "A",
    run: () => input.onShowRead?.(),
  };
  let heading = "You're all caught up";
  let actions: EmptyStateAction[];
  // Scoped and day views hang from the scope cell, so they read as the tail
  // of a section. The unscoped caught-up state has nothing above it and is
  // centered in the viewport instead.
  let centered = false;
  if (input.scope) {
    const tag = input.scope.kind === "tag";
    heading = `End of ${input.scopeTitle ?? `${tag ? "#" : ""}${input.scope.value}`}`;
    // Dropping a Scope is "Show all feeds", never a Clear (GLOSSARY.md, #94).
    const showAllFeeds: EmptyStateAction = {
      label: "Show all feeds",
      key: "Esc",
      run: () => input.onClearScope?.(),
    };
    actions = input.phone ? [showAllFeeds, showRead] : [showRead, showAllFeeds];
    if (tag)
      actions.push({
        label: input.order === "chrono" ? "Go to Front Page" : "Go to Latest",
        key: "T",
        run: () => input.onToggleOrder?.(),
      });
  } else if (input.itemWindow === "today" || input.itemWindow === "yesterday") {
    const today = input.itemWindow === "today";
    if (input.unreadOnly) {
      return {
        heading: today
          ? "Nothing unread today"
          : "Nothing unread from yesterday",
        body,
        centered: false,
        actions: [
          { label: "Show all", key: "G A", run: () => input.onShowAll?.() },
          showRead,
        ],
      };
    }
    heading = today ? "Nothing new today" : "Nothing from yesterday";
    actions = [
      { label: "Show all", key: "G A", run: () => input.onShowAll?.() },
      {
        label: today ? "Yesterday" : "Today",
        key: today ? "G Y" : "G T",
        run: () => input.onSelectView?.(today ? "yesterday" : "today"),
      },
    ];
  } else {
    centered = true;
    // On a phone, Archive leads: Show read items would send the user back into
    // what they just finished (PRODUCT Principle 1, #98).
    const archive: EmptyStateAction = {
      label: "Archive",
      key: "G R",
      run: () => input.onOpenArchive?.(),
    };
    actions = input.phone ? [archive, showRead] : [showRead, archive];
  }
  return { heading, body, actions, centered };
}
