import { createMemo, createSignal } from "solid-js";
import type { AppAPI } from "./api/client";
import {
  type FetchWindow,
  ITEM_WINDOWS,
  type ItemWindow,
  windowRange,
} from "./item-view";
import type { ReadState } from "./read-state";
import { scopeCellModel, windowScopeCounts } from "./scope-cell";
import type { Feed, FeedItemCounts, GridScope } from "./types";

export interface UnreadCountView {
  scope(): GridScope;
  itemWindow(): ItemWindow;
  unreadOnly(): boolean;
  feeds(): Feed[];
  /** The Feeds screen counts All, whatever the Grid's Window. */
  feedsScreen(): boolean;
  phone(): boolean;
}

/**
 * Owns unread-count loading, caching and freshness for every count display.
 * The active Scope, current Window choice and per-Feed counts (hence Tag
 * chips) subtract Read's optimistic adjustment for Items that arrived in the
 * Window the counts were fetched for, never below zero; the Feeds screen and
 * alternate-Window counts are server snapshots.
 */
export function createUnreadCounts(
  api: Pick<AppAPI, "feedItemCounts">,
  reads: Pick<ReadState, "feedReadAdjust" | "settledSnapshot">,
  view: UnreadCountView,
  handleError: (error: unknown) => void,
) {
  const [counts, setCounts] = createSignal<FeedItemCounts>({});
  // The Window key the counts on hand describe; undefined while unknown.
  const [countsKey, setCountsKey] = createSignal<string>();
  // The range the counts on hand were fetched for, which Read's adjustment
  // must match even after the clock moves past it.
  const [countsWindow, setCountsWindow] = createSignal<FetchWindow>();
  // The unread setting when the counts on hand were requested.
  const [countedUnread, setCountedUnread] = createSignal<boolean>();
  const [windowCounts, setWindowCounts] = createSignal<
    Partial<Record<ItemWindow, FeedItemCounts>>
  >({});
  let generation = 0;
  const pendingWindows = new Map<ItemWindow, number>();

  const windowKey = (window: ItemWindow) => windowRange(window)?.from ?? "";
  // Counts on hand describe the current Window, not one being swapped in.
  const ready = () => countsKey() === windowKey(view.itemWindow());

  const refresh = async () => {
    const current = ++generation;
    setWindowCounts({});
    const feedsScreen = view.feedsScreen();
    const itemWindow = feedsScreen ? "all" : view.itemWindow();
    const window = windowRange(itemWindow);
    const key = windowKey(itemWindow);
    const unreadOnly = view.unreadOnly();
    if (countsKey() !== key) setCountsKey(undefined);
    let accepted = false;
    try {
      const snapshot = await reads.settledSnapshot(
        () => current === generation,
        () => api.feedItemCounts(window),
      );
      if (snapshot?.value && current === generation)
        accepted = snapshot.accept((latest) => {
          setCounts(latest);
          setCountsWindow(window);
          setCountedUnread(unreadOnly);
          setWindowCounts((cached) => ({ ...cached, [itemWindow]: latest }));
          setCountsKey(key);
        });
    } catch (caught) {
      handleError(caught);
    }
    // A refresh that failed or was dropped brings no counts to change with,
    // so the strip follows the setting it was taken for now, from the counts
    // on hand, which hold both the unread and the all count. Recording that
    // setting, rather than clearing it, keeps the next toggle held until its
    // own counts arrive.
    if (!accepted && current === generation) setCountedUnread(unreadOnly);
  };

  const optimistic = (snapshot: FeedItemCounts): FeedItemCounts => {
    const adjust = reads.feedReadAdjust(countsWindow());
    const adjusted = { ...snapshot };
    for (const [feedID, read] of Object.entries(adjust)) {
      const count = adjusted[feedID];
      // Floor at zero for an Item that arrived after the counts were taken.
      if (count)
        adjusted[feedID] = {
          ...count,
          unread: Math.max(0, count.unread - read),
        };
    }
    return adjusted;
  };

  const scopeCell = createMemo(() =>
    scopeCellModel(
      view.scope(),
      view.itemWindow(),
      view.unreadOnly(),
      view.feeds(),
      ready() ? optimistic(counts()) : undefined,
      view.phone(),
    ),
  );

  return {
    refresh,
    /** Refreshes only when the counts on hand are for another Window. */
    refreshIfStale() {
      if (!ready()) void refresh();
    },
    /** True once the counts on hand describe the current Window. */
    ready,
    /** The active Scope's header model, optimistic for Read and Undo. */
    scopeCell,
    /**
     * The unread setting as of the counts on hand: it follows an Unread
     * toggle once the counts loaded after it arrive, so the Tag strip, which
     * ranks by count, holds still while they load and changes once (#195).
     * A refresh that fails or is dropped lets it follow the setting that
     * refresh was taken for at once.
     */
    countedUnreadOnly: () => countedUnread() ?? view.unreadOnly(),
    /** Per-Feed counts for the Tag strip and Scope picker, optimistic for Read. */
    feedCounts: () => optimistic(counts()),
    /** Per-Feed All counts for the Feeds screen, once known. */
    feedsScreenCounts: () =>
      countsKey() === windowKey("all") ? counts() : undefined,
    /**
     * Counts for each Window choice; the current Window shows
     * `activeCount`, the caller's optimistic active Scope count.
     */
    windowChoices(activeCount: number | undefined) {
      return {
        ...windowScopeCounts(
          view.scope(),
          view.unreadOnly(),
          view.feeds(),
          windowCounts(),
        ),
        [view.itemWindow()]: activeCount,
      };
    },
    /** Loads server counts for Window choices not yet cached. */
    loadWindowChoices() {
      const cached = windowCounts();
      const current = generation;
      for (const { value } of ITEM_WINDOWS) {
        if (
          value === view.itemWindow() ||
          cached[value] ||
          pendingWindows.get(value) === current
        )
          continue;
        pendingWindows.set(value, current);
        void api
          .feedItemCounts(windowRange(value))
          .then((latest) => {
            if (current === generation && latest)
              setWindowCounts((loaded) => ({ ...loaded, [value]: latest }));
          })
          .catch(handleError)
          .finally(() => {
            if (pendingWindows.get(value) === current)
              pendingWindows.delete(value);
          });
      }
    },
  };
}
