import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { APIError, type AppAPI } from "../api/client";
import { archiveSize } from "../archive";
import { relativeTime, relativeTimeAgo } from "../clock";
import { AppMark } from "../components/AppMark";
import { Icon, type IconName } from "../components/Icon";
import {
  brokenSince,
  cadenceLabel,
  cadencePin,
  compareFeeds,
  type FeedFilter,
  type FeedSort,
  feedCount,
  feedFilterCounts,
  filterFeeds,
} from "../feed-manager";
import { createMediaQuery } from "../media-query";
import { formatPrior } from "../ranking-display";
import type { Feed, FeedCandidate, FeedItemCounts } from "../types";
import { phoneViewportQuery } from "../viewport";
import { DestinationSettings } from "./DestinationSettings";
import {
  addFeedErrorMessage,
  type DiscoveryState,
  discoveredCandidateState,
  discoveryErrorMessage,
} from "./feed-discovery";
import {
  domainName,
  drawerDescriptor,
  feedDescriptor,
  feedFetchLabel,
  upsertFeed,
} from "./feed-list";
import { createFeedsOverlay } from "./feeds-overlay";
import {
  type OPMLImportOutcome,
  OPMLImportReport,
  opmlImportError,
} from "./OPMLImportReport";
import { type BadgeSize, SourceBadge } from "./SourceBadge";
import { keepTabInside } from "./sheet-focus";
import { displayFeedTitle as displayTitle } from "./tag-options";

/** The Feeds the last removals took while their Undo lasts: one Feed's
 * removal or a bulk removal, which `undo` restores together. */
export type FeedRemovalUndo = { count: number; undo(): void };

/** The Feed removal Undo, which App shows in the bottom notice stack's Undo
 * slot, so it clears the home indicator (#161). */
export function FeedUndoToast(props: { offer: FeedRemovalUndo }) {
  return (
    <div class="feed-undo">
      <span>{feedRemovedText(props.offer.count)}</span>
      <button type="button" onClick={() => props.offer.undo()}>
        Undo
      </button>
    </div>
  );
}

export const feedRemovedText = (count: number) =>
  count === 1 ? "Feed removed" : `${count} feeds removed`;

export function Feeds(props: {
  api: AppAPI;
  itemCounts: FeedItemCounts | undefined;
  onRefreshCounts(): Promise<void>;
  focusSearch?: boolean;
  heartCount: number;
  onBack(): void;
  onKeys(): void;
  characterShortcuts?: boolean;
  onCharacterShortcuts?(enabled: boolean): void;
  onSignOut(): void;
  onFeedsChanged?(): void;
  onSendLabel?(label: string | null): void;
  onToast(kind: "success" | "error", message: string): void;
  /** Whether the drawer and Add feed may move as they open and close (#157). */
  mayAnimate(): boolean;
  /** Called with the removal Undo on offer, or undefined once it ends. */
  onRemovalUndo(offer: FeedRemovalUndo | undefined): void;
}) {
  const [feeds, { refetch, mutate: setFeeds }] = createResource(() =>
    props.api.feeds(),
  );
  const [account, { refetch: refetchAccount, mutate: setAccount }] =
    createResource(() => props.api.me());
  const [filter, setFilter] = createSignal<FeedFilter>("all");
  const counts = createMemo(() =>
    feedFilterCounts(feeds() ?? [], props.itemCounts),
  );
  const toggleFilter = (next: FeedFilter) =>
    setFilter(filter() === next ? "all" : next);
  const [query, setQuery] = createSignal("");
  const [sort, setSort] = createSignal<FeedSort>("title");
  const [selectedID, setSelectedID] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [importOutcome, setImportOutcome] = createSignal<OPMLImportOutcome>();
  const [busy, setBusy] = createSignal(false);
  const [recomputing, setRecomputing] = createSignal(false);
  const [undoFeeds, setUndoFeeds] = createSignal<Feed[]>([]);
  const [triageBusy, setTriageBusy] = createSignal(false);
  const [confirmRemoval, setConfirmRemoval] = createSignal<Feed[]>([]);
  const longBroken = createMemo(() => {
    const now = Date.now();
    return (feeds() ?? []).filter((feed) => {
      const since = brokenSince(feed, now);
      return since !== undefined && now - Date.parse(since) >= 7 * 86400000;
    });
  });
  let undoTimer: number | undefined;
  let input!: HTMLInputElement;
  let searchInput!: HTMLInputElement;
  let addButton!: HTMLButtonElement;
  let list!: HTMLDivElement;
  /** Where focus goes once the drawer of a removed Feed closes: the row
   * after it, or before it when it was last. */
  let focusAfterRemoval: { removed: string; next?: string } | undefined;

  onMount(() => {
    if (props.itemCounts === undefined) void props.onRefreshCounts();
    if (props.focusSearch) searchInput.focus();
  });

  // The drawer lives as long as its Feed is selected, so a refetch updates it
  // in place (#157); a Feed just removed keeps its drawer while it closes.
  const selected = createMemo<Feed | undefined>((previous) => {
    const id = selectedID();
    if (!id) return undefined;
    return (
      feeds()?.find((feed) => feed.feed_id === id) ??
      (previous?.feed_id === id ? previous : undefined)
    );
  });
  const feedsByID = createMemo(
    () => new Map((feeds() ?? []).map((feed) => [feed.feed_id, feed])),
  );
  const allTags = createMemo(() =>
    [...new Set((feeds() ?? []).flatMap((feed) => feed.tags ?? []))].sort(),
  );
  const attention = createMemo(
    () =>
      feeds()?.filter(
        (feed) => feed.status === "broken" || feed.status === "slowed",
      ).length ?? 0,
  );
  const visibleFeeds = createMemo(() =>
    filterFeeds(feeds() ?? [], filter(), query(), props.itemCounts).sort(
      compareFeeds(sort(), props.itemCounts),
    ),
  );
  // Rows are keyed on the Feed's ID, so a refetch keeps each row, and the
  // focus on it, in place.
  const visibleIDs = createMemo(() =>
    visibleFeeds().map((feed) => feed.feed_id),
  );
  const rowFor = (id: string | undefined) =>
    id === undefined
      ? undefined
      : [...list.querySelectorAll<HTMLElement>(".feed-manage-row")].find(
          (row) => row.dataset.feedId === id,
        );
  const drawerReturn = (id: string) => {
    const removal =
      focusAfterRemoval?.removed === id ? focusAfterRemoval : undefined;
    return rowFor(removal ? removal.next : id) ?? searchInput;
  };

  const refresh = async () => {
    await refetch();
    props.onFeedsChanged?.();
  };

  const importFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setImportOutcome(undefined);
    try {
      const result = await props.api.importOPML(file);
      setImportOutcome({ result });
      await refresh();
    } catch (error) {
      setImportOutcome({ error: opmlImportError(error) });
    } finally {
      setBusy(false);
      input.value = "";
    }
  };

  const exportOPML = async () => {
    setBusy(true);
    try {
      const blob = await props.api.exportOPML();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "sema-feeds.opml";
      anchor.click();
      URL.revokeObjectURL(href);
      props.onToast("success", "OPML exported");
    } catch {
      props.onToast("error", "Couldn’t export OPML");
    } finally {
      setBusy(false);
    }
  };

  const offerUndo = (removed: Feed[]) => {
    if (!removed.length) return;
    setUndoFeeds((current) => [...current, ...removed]);
    window.clearTimeout(undoTimer);
    undoTimer = window.setTimeout(() => setUndoFeeds([]), 8_000);
  };

  const remove = async (feed: Feed) => {
    const ids = visibleIDs();
    const at = ids.indexOf(feed.feed_id);
    await props.api.deleteFeed(feed.feed_id);
    focusAfterRemoval = {
      removed: feed.feed_id,
      next: at < 0 ? undefined : (ids[at + 1] ?? ids[at - 1]),
    };
    setFeeds((current) =>
      current?.filter((candidate) => candidate.feed_id !== feed.feed_id),
    );
    offerUndo([feed]);
    void refresh();
  };

  const undoRemove = async (removed: Feed[]) => {
    if (!removed.length) return;
    setUndoFeeds([]);
    window.clearTimeout(undoTimer);
    const results = await Promise.allSettled(
      removed.map(async (feed) => {
        const restored = await props.api.addFeed({
          feed_url: feed.url,
          tags: feed.tags,
          custom_title: feed.custom_title,
          connector: feed.connector,
          title: feed.title,
          site_url: feed.site_url,
          avatar_url:
            feed.connector === "youtube" ? feed.favicon_url : undefined,
        });
        if (
          feed.muted ||
          feed.hide_shorts ||
          feed.always_generate ||
          cadencePin(feed) !== null
        ) {
          await props.api.patchFeed(restored.feed.feed_id, {
            muted: feed.muted,
            hide_shorts:
              feed.connector === "youtube" ? feed.hide_shorts : undefined,
            always_generate: feed.always_generate,
            fetch_interval_h: cadencePin(feed),
          });
        }
      }),
    );
    const failed = results.filter(
      (result) => result.status === "rejected",
    ).length;
    try {
      await refresh();
      props.onToast(
        failed ? "error" : "success",
        failed
          ? `Couldn’t fully restore ${failed} ${failed === 1 ? "feed" : "feeds"}`
          : removed.length === 1
            ? "Feed restored"
            : `${removed.length} feeds restored`,
      );
    } catch {
      props.onToast("error", "Couldn’t refresh feeds after restoring");
    }
  };

  const retryLongBroken = async () => {
    if (triageBusy()) return;
    const targets = [...longBroken()];
    setTriageBusy(true);
    setConfirmRemoval([]);
    props.onToast(
      "success",
      `Retrying ${targets.length} ${targets.length === 1 ? "feed" : "feeds"}`,
    );
    try {
      let rejected = 0;
      // Settle each request before starting the next, continuing after failures.
      for (const feed of targets) {
        const [result] = await Promise.allSettled([
          props.api.retryFeed(feed.feed_id),
        ]);
        if (result.status === "rejected") rejected++;
      }
      // Retry resets errors to queued/ok, so the banner clears before worker results exist.
      await refetch();
      props.onFeedsChanged?.();
      const queued = targets.length - rejected;
      props.onToast(
        rejected ? "error" : "success",
        `Retry queued for ${queued} ${queued === 1 ? "feed" : "feeds"}${rejected ? ` · couldn’t queue ${rejected}` : ""}`,
      );
    } catch {
      props.onToast("error", "Couldn’t refresh feeds after retrying");
    } finally {
      setTriageBusy(false);
    }
  };

  const removeLongBroken = async () => {
    if (triageBusy()) return;
    const targets = [...confirmRemoval()];
    setTriageBusy(true);
    const removed: Feed[] = [];
    try {
      for (const feed of targets) {
        const [result] = await Promise.allSettled([
          props.api.deleteFeed(feed.feed_id),
        ]);
        if (result.status === "fulfilled") removed.push(feed);
      }
      offerUndo(removed);
      const ids = new Set(removed.map((feed) => feed.feed_id));
      setFeeds((current) => current?.filter((feed) => !ids.has(feed.feed_id)));
      if (ids.has(selectedID())) setSelectedID("");
      const failed = targets.length - removed.length;
      if (failed)
        props.onToast(
          "error",
          `Couldn’t remove ${failed} ${failed === 1 ? "feed" : "feeds"}`,
        );
      await refresh();
    } catch {
      props.onToast("error", "Couldn’t refresh feeds after removing");
    } finally {
      setConfirmRemoval([]);
      setTriageBusy(false);
    }
  };

  const recompute = async () => {
    if (recomputing()) return;
    setRecomputing(true);
    try {
      const result = await props.api.recomputeRanking();
      setAccount((current) =>
        current ? { ...current, model: result.model } : current,
      );
      await Promise.all([refetch(), refetchAccount()]);
      props.onToast("success", "Ranking updated");
    } catch {
      props.onToast("error", "Couldn't recompute");
    } finally {
      setRecomputing(false);
    }
  };

  createEffect(() => {
    const removed = undoFeeds();
    props.onRemovalUndo(
      removed.length
        ? { count: removed.length, undo: () => void undoRemove(removed) }
        : undefined,
    );
  });
  onCleanup(() => {
    window.clearTimeout(undoTimer);
    props.onRemovalUndo(undefined);
  });

  return (
    <main
      class="feeds-view"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          !(event.target instanceof HTMLElement) ||
          !event.target.matches("input, textarea, select")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        event.target.blur();
      }}
    >
      <header class="feeds-header">
        <AppMark onActivate={props.onBack} />
        <span>/ feeds &amp; settings</span>
        <span class="feeds-summary">
          {feeds()?.length ?? 0} feeds · {attention()} need attention
        </span>
        <button type="button" class="keys-chip" onClick={props.onKeys}>
          ? keys
        </button>
        <button type="button" class="signout" onClick={props.onSignOut}>
          sign out
        </button>
      </header>

      <section class="feed-manager">
        <div class="feed-manager-title">
          <h1>Feeds</h1>
          <p>
            {feeds()?.length ?? 0} feeds ·{" "}
            <button type="button" onClick={() => setFilter("attention")}>
              {attention()} need attention
            </button>
          </p>
        </div>
        <div class="feed-toolbar">
          <label class="feed-search">
            <Icon name="search" />
            <input
              type="search"
              ref={searchInput}
              value={query()}
              placeholder="Search feeds"
              aria-label="Search feeds"
              onInput={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
                event.currentTarget.blur();
              }}
            />
            <Show when={query()}>
              <small>{visibleFeeds().length}</small>
            </Show>
          </label>
          <label class="feed-sort">
            <span class="sr-only">Sort feeds</span>
            <Icon name="sort" class="sort-icon" />
            <select
              value={sort()}
              onChange={(event) =>
                setSort(event.currentTarget.value as FeedSort)
              }
            >
              <option value="title">Title (A–Z)</option>
              <option value="unread">Unread</option>
              <option value="quietest">Quietest this week</option>
              <option value="updated">Last update</option>
              <option value="errors">Errors first</option>
              <option value="prior">Prior</option>
              <option value="quality">Extraction quality</option>
            </select>
            <Icon name="chevron-down" class="sort-menu-icon" />
          </label>
          <button
            type="button"
            class="feed-add"
            aria-label="Add feed"
            ref={addButton}
            onClick={() => setAdding(true)}
          >
            <Icon name="add-feed" />
          </button>
        </div>

        <Show when={longBroken().length > 0}>
          <section
            class="feed-triage"
            aria-label="Long-broken feeds"
            aria-busy={triageBusy()}
          >
            <p>
              {longBroken().length}{" "}
              {longBroken().length === 1 ? "feed has" : "feeds have"} been
              failing for over a week.
            </p>
            <div>
              <button
                type="button"
                onClick={() => {
                  setFilter("attention");
                  setSort("errors");
                }}
              >
                Show
              </button>
              <button
                type="button"
                disabled={triageBusy()}
                onClick={retryLongBroken}
              >
                Retry all
              </button>
              <Show
                when={confirmRemoval().length > 0}
                fallback={
                  <button
                    type="button"
                    disabled={triageBusy()}
                    onClick={() => setConfirmRemoval([...longBroken()])}
                  >
                    Remove all
                  </button>
                }
              >
                <span>
                  Remove {confirmRemoval().length}{" "}
                  {confirmRemoval().length === 1 ? "feed" : "feeds"}?
                </span>
                <button
                  type="button"
                  disabled={triageBusy()}
                  onClick={removeLongBroken}
                >
                  Confirm removal
                </button>
                <button
                  type="button"
                  disabled={triageBusy()}
                  onClick={() => setConfirmRemoval([])}
                >
                  Cancel
                </button>
              </Show>
            </div>
          </section>
        </Show>
        <section class="feed-filters" aria-label="Filter feeds">
          <For
            each={
              [
                ["all", "All"],
                ["attention", "Needs attention"],
                ["muted", "Muted"],
                ["never", "Never fetched"],
                ["quiet", "Quiet this week"],
              ] as const
            }
          >
            {([value, label]) => (
              <Show when={value === "all" || counts()[value] > 0}>
                <button
                  type="button"
                  class="tag-chip"
                  aria-pressed={filter() === value}
                  onClick={() => toggleFilter(value)}
                >
                  {label} <span>{counts()[value]}</span>
                </button>
              </Show>
            )}
          </For>
          <Show when={allTags().length}>
            <section class="feed-filter-tags" aria-label="Tags">
              <For each={allTags()}>
                {(tag) => (
                  <button
                    type="button"
                    class="tag-chip"
                    aria-pressed={filter() === `tag:${tag}`}
                    onClick={() => toggleFilter(`tag:${tag}`)}
                  >
                    {tag} <span>{counts().tags[tag]}</span>
                  </button>
                )}
              </For>
            </section>
          </Show>
        </section>

        <div class="feed-manage-list" ref={list} aria-busy={feeds.loading}>
          <Show
            when={feeds.state !== "pending"}
            fallback={<p class="feed-empty">Loading feeds…</p>}
          >
            <For
              each={visibleIDs()}
              fallback={
                <div class="feed-empty">
                  <p>
                    {filter() !== "all"
                      ? "No feeds match this filter."
                      : query()
                        ? "No feeds match."
                        : "No feeds yet."}
                  </p>
                  <Show
                    when={filter() !== "all"}
                    fallback={
                      <button type="button" onClick={() => setAdding(true)}>
                        <Icon name="add-feed" />
                        {query() ? "Add it as a feed?" : "Add your first feed"}
                      </button>
                    }
                  >
                    <button type="button" onClick={() => setFilter("all")}>
                      Clear filter
                    </button>
                  </Show>
                </div>
              }
            >
              {(id) => (
                <Show when={feedsByID().get(id)}>
                  {(feed) => (
                    <FeedRow
                      feed={feed()}
                      itemCounts={props.itemCounts}
                      onOpen={() => setSelectedID(id)}
                    />
                  )}
                </Show>
              )}
            </For>
          </Show>
        </div>

        <div class="feed-transfer">
          <div>
            <strong>OPML</strong>
            <span>Move titles, Tags, Mute and Cadence.</span>
          </div>
          {/* Import is the control; the input only opens the chooser. */}
          <input
            ref={input}
            type="file"
            hidden
            accept=".opml,.xml,text/xml,application/xml"
            onChange={(event) => importFile(event.currentTarget.files?.[0])}
          />
          <button type="button" disabled={busy()} onClick={() => input.click()}>
            <Icon name="import-opml" />
            Import
          </button>
          <button type="button" disabled={busy()} onClick={exportOPML}>
            <Icon name="export-opml" />
            Export
          </button>
        </div>
        <Show when={importOutcome()}>
          {(outcome) => <OPMLImportReport outcome={outcome()} />}
        </Show>

        <section class="keyboard-preference" aria-label="Keyboard settings">
          <h2>Keyboard</h2>
          <label class="settings-toggle">
            <span>Letter and symbol shortcuts</span>
            <input
              type="checkbox"
              checked={props.characterShortcuts ?? true}
              onChange={(event) =>
                props.onCharacterShortcuts?.(event.currentTarget.checked)
              }
            />
            <i />
          </label>
          <p>
            Use letters and sequences such as g → t. Turn off for speech input.
            Arrow keys, Tab, Enter and Escape still work.
          </p>
          <button type="button" onClick={props.onKeys}>
            View keyboard shortcuts
          </button>
        </section>

        <DestinationSettings
          api={props.api}
          onSendLabel={(label) => props.onSendLabel?.(label)}
          onToast={props.onToast}
        />

        <details class="feed-operations">
          <summary>Ranking &amp; storage</summary>
          <div>
            <span>
              {formatCount(account()?.model.explicit_count ?? 0)} explicit ·{" "}
              {formatCount(account()?.model.implicit_count ?? 0)} implicit
            </span>
            <span>
              {props.heartCount} kept · ~{archiveSize(props.heartCount)}
            </span>
            <button
              type="button"
              disabled={recomputing()}
              aria-busy={recomputing()}
              onClick={recompute}
            >
              {recomputing() ? "Recomputing…" : "Recompute ranking"}
            </button>
          </div>
        </details>
      </section>

      <Show when={selectedID()} keyed>
        {(id) => (
          <Show when={selected()}>
            {(feed) => (
              <FeedDrawer
                api={props.api}
                feed={feed()}
                allTags={allTags()}
                mayAnimate={props.mayAnimate}
                returnFocus={() => drawerReturn(id)}
                onClose={() => {
                  if (selectedID() === id) setSelectedID("");
                }}
                onChanged={refresh}
                onRemove={() => remove(feed())}
                onToast={props.onToast}
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={adding()}>
        <AddFeedDialog
          api={props.api}
          allTags={allTags()}
          mayAnimate={props.mayAnimate}
          returnFocus={() => addButton}
          onClose={() => setAdding(false)}
          onAdded={(feed) => {
            setFeeds((current) => upsertFeed(current, feed));
            props.onFeedsChanged?.();
          }}
          onToast={props.onToast}
        />
      </Show>
    </main>
  );
}

function FeedDrawer(props: {
  api: AppAPI;
  feed: Feed;
  allTags: string[];
  mayAnimate(): boolean;
  /** Where focus goes as it closes: the row that opened it. */
  returnFocus(): HTMLElement | undefined;
  onClose(): void;
  onChanged(): Promise<void>;
  onRemove(): Promise<void>;
  onToast(kind: "success" | "error", message: string): void;
}) {
  const [retrying, setRetrying] = createSignal(false);
  const [confirming, setConfirming] = createSignal(false);
  const [working, setWorking] = createSignal(false);
  let layer!: HTMLDivElement;
  let panel!: HTMLElement;
  let heading!: HTMLHeadingElement;
  let removeFeed: HTMLButtonElement | undefined;
  let confirmRemove: HTMLButtonElement | undefined;
  const overlay = createFeedsOverlay({
    layer: () => layer,
    panel: () => panel,
    mayAnimate: props.mayAnimate,
    // From the right on a desktop; a phone's sheet rises from the bottom.
    entrance: (phone) => [
      { transform: phone ? "translateY(100%)" : "translateX(100%)" },
      { transform: "none" },
    ],
    returnFocus: props.returnFocus,
    onClosed: props.onClose,
  });
  const showConfirm = (shown: boolean) => {
    setConfirming(shown);
    (shown ? confirmRemove : removeFeed)?.focus();
  };

  onMount(() => {
    // The heading, not Name, so a phone raises no keyboard; Tab reaches Name.
    heading.focus();
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || overlay.leaving()) return;
      // A field's own Escape undoes its typing and leaves it first.
      const active = document.activeElement;
      if (active instanceof HTMLElement && panel.contains(active)) {
        if (active.matches(textFieldSelector)) return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (confirming()) showConfirm(false);
      else overlay.close();
    };
    window.addEventListener("keydown", dismiss, true);
    onCleanup(() => window.removeEventListener("keydown", dismiss, true));
  });

  const patch = async (
    value: Partial<
      Pick<
        Feed,
        | "custom_title"
        | "tags"
        | "muted"
        | "hide_shorts"
        | "always_generate"
        | "url"
      >
    > & { fetch_interval_h?: Feed["fetch_interval_h"] | null },
  ) => {
    if (working()) return;
    setWorking(true);
    try {
      await props.api.patchFeed(props.feed.feed_id, value);
      await props.onChanged();
    } catch {
      props.onToast("error", "Couldn’t update feed");
    } finally {
      setWorking(false);
    }
  };

  const retry = async () => {
    if (retrying()) return;
    setRetrying(true);
    try {
      await props.api.retryFeed(props.feed.feed_id);
      await props.onChanged();
      props.onToast("success", "Feed queued for retry");
    } catch {
      props.onToast("error", "Couldn’t retry feed");
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      ref={layer}
      class="feed-drawer-layer"
      role="presentation"
      data-leaving={overlay.leaving() ? "" : undefined}
      onPointerDown={overlay.scrim.onPointerDown}
      on:click={overlay.scrim.onClick}
    >
      <aside
        ref={panel}
        class="feed-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feed-drawer-title"
        onKeyDown={(event) => keepTabInside(panel, event)}
      >
        <button
          type="button"
          class="drawer-close"
          aria-label="Close feed details"
          onClick={overlay.close}
        >
          <Icon name="close" />
        </button>
        <header>
          <FeedIcon feed={props.feed} size={32} />
          <div>
            <div>
              <h2 id="feed-drawer-title" ref={heading} tabIndex={-1}>
                {displayTitle(props.feed)}
              </h2>
              <DrawerStatus feed={props.feed} />
            </div>
            <code class="feed-source-url">{props.feed.url}</code>
            <small>{drawerDescriptor(props.feed)}</small>
          </div>
        </header>
        <Show when={props.feed.muted}>
          <p class="paused-copy">
            muted · {props.feed.item_count} items ingested
          </p>
        </Show>

        <label class="drawer-field">
          <span>NAME</span>
          <input
            value={props.feed.custom_title ?? ""}
            placeholder={props.feed.title || domainName(props.feed.url)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              // Escape undoes the typing and leaves the field, saving nothing.
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.value = props.feed.custom_title ?? "";
              heading.focus();
            }}
            onBlur={(event) => {
              const next = event.currentTarget.value.trim();
              if (next !== (props.feed.custom_title ?? ""))
                void patch({ custom_title: next });
            }}
          />
        </label>
        {/* After Name, so Tab from the heading reaches Name first (#157). */}
        <Show when={props.feed.site_url}>
          {(siteURL) => (
            <a
              class="drawer-site-link"
              href={siteURL()}
              target="_blank"
              rel="noreferrer"
            >
              Visit site
              <Icon name="open-original" />
            </a>
          )}
        </Show>
        <div class="drawer-field">
          <span>TAGS</span>
          <TagEditor
            tags={props.feed.tags ?? []}
            suggestions={props.allTags}
            onChange={(tags) => void patch({ tags })}
            onEscape={() => heading.focus()}
          />
        </div>

        <fieldset
          class="drawer-field interval-field"
          disabled={props.feed.muted}
        >
          <legend>CADENCE</legend>
          <div>
            <For each={[null, 1, 3, 6, 24] as const}>
              {(interval) => (
                <button
                  type="button"
                  classList={{
                    active: cadencePin(props.feed) === interval,
                  }}
                  aria-pressed={cadencePin(props.feed) === interval}
                  onClick={() => void patch({ fetch_interval_h: interval })}
                >
                  {interval === null ? "Auto" : `${interval}h`}
                </button>
              )}
            </For>
          </div>
          <small>{cadenceLabel(props.feed)}</small>
        </fieldset>
        <section class="drawer-content">
          <h3>CONTENT</h3>
          <div class="content-row extraction-row">
            <span>
              <strong>Extraction</strong>
              <small>All ingested Items · excludes Link Items</small>
            </span>
            <ExtractionQuality feed={props.feed} />
          </div>
          <label class="content-row generate-row">
            <span>
              <strong>Always generate summaries</strong>
              <small>
                {props.feed.always_generate
                  ? "On for this feed · adds ~2s to first open"
                  : "Even when the body extracts cleanly"}
              </small>
            </span>
            <input
              type="checkbox"
              checked={props.feed.always_generate}
              aria-disabled={working() || undefined}
              onClick={holdWhile(working)}
              onChange={(event) =>
                void patch({
                  always_generate: event.currentTarget.checked,
                })
              }
            />
            <i />
          </label>
        </section>
        <MuteControl
          feed={props.feed}
          working={working()}
          onChange={(muted) => void patch({ muted })}
        />
        <Show when={props.feed.connector === "youtube"}>
          <label class="mute-row shorts-row">
            <Icon name="play" />
            <span>
              <strong>Hide Shorts</strong>
              <small>Skip vertical uploads under 60s</small>
            </span>
            <input
              type="checkbox"
              checked={props.feed.hide_shorts}
              aria-disabled={working() || undefined}
              onClick={holdWhile(working)}
              onChange={(event) =>
                void patch({ hide_shorts: event.currentTarget.checked })
              }
            />
            <i />
          </label>
        </Show>
        <Show when={props.feed.last_error}>
          <div class="last-error">
            <span>LAST ERROR</span>
            <code>{props.feed.last_error}</code>
          </div>
        </Show>

        <div class="drawer-actions" aria-live="polite">
          <Show
            when={!confirming()}
            fallback={
              <div class="remove-confirm">
                <strong>Remove feed?</strong>
                <p>
                  Recent items from this feed will disappear. Kept items stay in
                  the archive.
                </p>
                <div>
                  <button type="button" onClick={() => showConfirm(false)}>
                    Cancel
                  </button>
                  <button
                    ref={confirmRemove}
                    type="button"
                    class="remove"
                    onClick={() => void props.onRemove().then(overlay.close)}
                  >
                    <Icon name="remove-feed" />
                    Remove
                  </button>
                </div>
              </div>
            }
          >
            <button
              type="button"
              class="retry"
              disabled={props.feed.muted}
              // Busy, not disabled, so focus stays on it while it retries.
              aria-disabled={retrying() || undefined}
              aria-busy={retrying()}
              onClick={retry}
            >
              <Show when={retrying()}>
                <i aria-hidden="true" />
              </Show>
              <Show when={!retrying()}>
                <Icon name="retry" />
              </Show>
              {retrying() ? "Retrying…" : "Retry now"}
            </button>
            <button
              ref={removeFeed}
              type="button"
              class="remove-link"
              onClick={() => showConfirm(true)}
            >
              <Icon name="remove-feed" />
              Remove feed
            </button>
          </Show>
        </div>
      </aside>
    </div>
  );
}

function FeedRow(props: {
  feed: Feed;
  itemCounts: FeedItemCounts | undefined;
  onOpen(): void;
}) {
  const since = createMemo(() => brokenSince(props.feed));
  return (
    <button
      type="button"
      class="feed-manage-row"
      classList={{ muted: props.feed.muted }}
      aria-label={`${displayTitle(props.feed)}, ${props.feed.status} feed`}
      data-feed-id={props.feed.feed_id}
      onClick={props.onOpen}
    >
      <FeedIcon feed={props.feed} />
      <div class="feed-row-copy">
        <div>
          <strong>{displayTitle(props.feed)}</strong>
          <Show when={props.feed.link_feed}>
            <span class="tag-chip">Link Feed</span>
          </Show>
          <For each={(props.feed.tags ?? []).slice(0, 3)}>
            {(tag) => <span class="tag-chip">{tag}</span>}
          </For>
        </div>
        <small>
          {feedDescriptor(props.feed)} · {cadenceLabel(props.feed)}
          {!props.feed.muted &&
          feedCount(props.itemCounts, props.feed.feed_id)?.all === 0
            ? " · nothing this week"
            : ""}
        </small>
      </div>
      <span
        class="feed-unread"
        classList={{
          zero: feedCount(props.itemCounts, props.feed.feed_id)?.unread === 0,
        }}
        title="Unread items"
      >
        {feedCount(props.itemCounts, props.feed.feed_id)?.unread}
      </span>
      <span class="feed-row-status">
        <StatusBadge feed={props.feed} since={since()} />
      </span>
      <span class="feed-row-prior">
        <Show when={!props.feed.muted}>
          <PriorBadge feed={props.feed} />
        </Show>
      </span>
      <time
        title={
          since()
            ? `${new Date(since() ?? "").toLocaleString()}${props.feed.last_error ? ` · ${props.feed.last_error}` : ""}`
            : undefined
        }
      >
        {feedFetchLabel(
          props.feed,
          since()
            ? relativeTime(since() ?? "")
            : props.feed.last_fetch_at
              ? relativeTime(props.feed.last_fetch_at)
              : undefined,
        )}
      </time>
    </button>
  );
}

function ExtractionQuality(props: { feed: Feed }) {
  const available = () =>
    props.feed.extraction_success_rate !== undefined &&
    props.feed.average_extract_quality !== undefined;
  const label = () => {
    if (available())
      return `${Math.round((props.feed.extraction_success_rate ?? 0) * 100)}% · ${(props.feed.average_extract_quality ?? 0).toFixed(2)}`;
    if ((props.feed.item_count ?? 0) > (props.feed.link_item_count ?? 0))
      return "not yet";
    return "— · —";
  };
  return (
    <div class="quality-value">
      <Show when={available()}>
        <i>
          <b
            style={{
              width: `${Math.round((props.feed.extraction_success_rate ?? 0) * 100)}%`,
            }}
          />
        </i>
      </Show>
      <span>{label()}</span>
    </div>
  );
}

function AddFeedDialog(props: {
  api: AppAPI;
  allTags: string[];
  mayAnimate(): boolean;
  /** Where focus goes as it closes when what opened it has gone. */
  returnFocus(): HTMLElement;
  onClose(): void;
  onAdded(feed: Feed): void;
  onToast(kind: "success" | "error", message: string): void;
}) {
  const [address, setAddress] = createSignal("");
  const [state, setState] = createSignal<DiscoveryState>("idle");
  const [candidates, setCandidates] = createSignal<FeedCandidate[]>([]);
  const [selected, setSelected] = createSignal(0);
  const [tags, setTags] = createSignal<string[]>([]);
  const [error, setError] = createSignal("");
  const [errorKind, setErrorKind] = createSignal("");
  const [direct, setDirect] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  const [addError, setAddError] = createSignal("");
  const phone = createMediaQuery(phoneViewportQuery);
  let timer: number | undefined;
  let layer!: HTMLDivElement;
  let dialog!: HTMLElement;
  let input!: HTMLInputElement;
  let errorPanel: HTMLDivElement | undefined;
  const opener = document.activeElement;
  const overlay = createFeedsOverlay({
    layer: () => layer,
    panel: () => dialog,
    mayAnimate: props.mayAnimate,
    // A phone's sheet rises from the bottom; a desktop's dialog rises a
    // little as it fades in.
    entrance: (phone) =>
      phone
        ? [{ transform: "translateY(100%)" }, { transform: "none" }]
        : [
            { opacity: 0, transform: "translateY(12px)" },
            { opacity: 1, transform: "none" },
          ],
    returnFocus: () =>
      opener instanceof HTMLElement && opener.isConnected
        ? opener
        : props.returnFocus(),
    onClosed: props.onClose,
  });

  onMount(() => input.focus());
  onCleanup(() => window.clearTimeout(timer));

  const resolve = async () => {
    window.clearTimeout(timer);
    const value = address().trim();
    if (!value) return;
    setState("loading");
    setError("");
    setErrorKind("");
    try {
      const result = await props.api.discoverFeed(value);
      setCandidates(result);
      setSelected(0);
      setState(discoveredCandidateState(result));
    } catch (caught) {
      setCandidates([]);
      setError(caught instanceof Error ? caught.message : "Discovery failed.");
      setErrorKind(caught instanceof APIError ? (caught.kind ?? "") : "");
      setState(discoveredCandidateState([], true));
      queueMicrotask(() =>
        errorPanel?.querySelector<HTMLElement>("a, button")?.focus(),
      );
    }
  };

  // Blur discovers only an address typed since the last discovery.
  const scheduleResolve = () => {
    if (direct() || state() !== "idle" || !address().trim()) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void resolve(), 400);
  };

  const edit = () => {
    setState("idle");
    input.focus();
    input.select();
  };

  const add = async () => {
    const candidate = direct() ? undefined : chosen();
    const feedURL = direct() ? absoluteAddress(address()) : candidate?.feed_url;
    if (!feedURL) return;
    setAddError("");
    setAdding(true);
    try {
      const result = await props.api.addFeed({
        feed_url: feedURL,
        tags: tags(),
        connector: candidate?.connector,
        title: candidate?.title,
        site_url: candidate?.site_url,
        badge_url: candidate?.badge_url,
        avatar_url: candidate?.avatar_url,
      });
      props.onAdded(result.feed);
      props.onToast("success", "Feed added");
      overlay.close();
    } catch (caught) {
      setAddError(addFeedErrorMessage(caught));
    } finally {
      setAdding(false);
    }
  };

  // Only a choice on screen can be added or named on the primary.
  const chosen = createMemo(() =>
    state() === "single" || state() === "multiple"
      ? candidates()[selected()]
      : undefined,
  );

  return (
    <div
      ref={layer}
      class="add-feed-layer"
      role="presentation"
      data-leaving={overlay.leaving() ? "" : undefined}
      onPointerDown={overlay.scrim.onPointerDown}
      on:click={overlay.scrim.onClick}
    >
      <section
        ref={dialog}
        class="add-feed-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-feed-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            overlay.close();
          } else keepTabInside(dialog, event);
        }}
      >
        <header>
          <div>
            <h2 id="add-feed-title">Add feed</h2>
            <p>A homepage, a feed URL, or a channel.</p>
          </div>
          <button
            type="button"
            aria-label="Close add feed"
            onClick={overlay.close}
          >
            <Icon name="close" />
          </button>
        </header>
        <label class="add-address">
          <span>ADDRESS</span>
          <div>
            <input
              ref={input}
              value={address()}
              placeholder="example.com"
              onInput={(event) => {
                setAddress(event.currentTarget.value);
                setState("idle");
                setDirect(false);
                setAddError("");
              }}
              onBlur={scheduleResolve}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (state() === "single" || state() === "multiple")
                    void add();
                  else void resolve();
                }
              }}
            />
            <Show when={state() === "loading"}>
              <i
                class="field-spinner"
                role="status"
                aria-label="Finding feeds"
              />
            </Show>
          </div>
        </label>

        <Show when={state() === "single"}>
          <CandidateCard candidate={candidates()[0]} />
        </Show>
        <Show when={state() === "multiple"}>
          <fieldset class="candidate-list">
            <legend>CHOOSE A FEED</legend>
            <For each={candidates()}>
              {(candidate, index) => (
                <label>
                  <input
                    type="radio"
                    name="candidate"
                    checked={selected() === index()}
                    onChange={() => {
                      setSelected(index());
                      setAddError("");
                    }}
                  />
                  <CandidateCard candidate={candidate} compact />
                </label>
              )}
            </For>
          </fieldset>
        </Show>
        <Show when={state() === "none"}>
          <div class="discovery-note">
            <strong>No feed found</strong>
            <p>Sema checked the page head, /feed, /rss.xml, and /atom.xml.</p>
            <button
              type="button"
              onClick={() => {
                setDirect(true);
                setState("idle");
                input.focus();
              }}
            >
              Enter feed URL directly
            </button>
          </div>
        </Show>
        <Show when={state() === "error"}>
          <div
            ref={errorPanel}
            class="discovery-error"
            role="alert"
            aria-live="polite"
          >
            <p class="form-message error">
              {discoveryErrorMessage(errorKind(), error())}
            </p>
            <code>{address()}</code>
            <div>
              <button type="button" onClick={edit}>
                Edit address
              </button>
            </div>
          </div>
        </Show>

        <div class="add-tags">
          <span>TAGS · OPTIONAL</span>
          <TagEditor
            tags={tags()}
            suggestions={props.allTags}
            onChange={setTags}
          />
        </div>
        <Show when={addError()}>
          <p class="form-message error add-feed-error" role="alert">
            {addError()}
          </p>
        </Show>
        <footer>
          <button type="button" onClick={overlay.close}>
            Cancel
          </button>
          <button
            type="button"
            class="primary"
            disabled={
              adding() ||
              (!direct() && state() !== "single" && state() !== "multiple") ||
              !address().trim()
            }
            onClick={add}
          >
            <Show when={!adding()}>
              <Icon name="add-feed" />
            </Show>
            <span>
              {adding()
                ? "Adding…"
                : chosen() && !phone()
                  ? `Add ${chosen()?.title}`
                  : "Add feed"}
            </span>
          </button>
        </footer>
      </section>
    </div>
  );
}

function CandidateCard(props: { candidate: FeedCandidate; compact?: boolean }) {
  return (
    <div class="candidate-card" classList={{ compact: props.compact }}>
      <SourceBadge
        connector={props.candidate.connector}
        imageURL={props.candidate.badge_url ?? props.candidate.avatar_url}
        title={props.candidate.title}
        size={36}
      />
      <span>
        <strong>{props.candidate.title}</strong>
        <small>{candidateDescriptor(props.candidate)}</small>
      </span>
    </div>
  );
}

function MuteControl(props: {
  feed: Feed;
  working: boolean;
  onChange(muted: boolean): void;
}) {
  return (
    <label class="mute-row">
      <Icon name="mute" />
      <span>
        <strong>Mute feed</strong>
        <small>Stop fetching and hide its items.</small>
      </span>
      <input
        type="checkbox"
        checked={props.feed.muted}
        aria-disabled={props.working || undefined}
        onClick={holdWhile(() => props.working)}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
      />
      <i />
    </label>
  );
}

function TagEditor(props: {
  tags: string[];
  suggestions: string[];
  onChange(tags: string[]): void;
  /** After Escape clears the draft Tag and leaves the field. */
  onEscape?(): void;
}) {
  const [draft, setDraft] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const matches = createMemo(() => {
    const needle = draft().trim().toLowerCase();
    if (!needle) return [];
    return props.suggestions
      .filter((tag) => !props.tags.includes(tag) && tag.includes(needle))
      .slice(0, 5);
  });
  const commit = (raw = draft()) => {
    const tag = raw.trim().toLowerCase();
    if (
      !tag ||
      props.tags.includes(tag) ||
      props.tags.length >= 10 ||
      [...tag].length > 32
    ) {
      setDraft("");
      setOpen(false);
      return;
    }
    props.onChange([...props.tags, tag].sort());
    setDraft("");
    setOpen(false);
  };
  return (
    <div class="tag-editor">
      <For each={props.tags}>
        {(tag) => (
          <span class="tag-chip">
            {tag}
            <button
              type="button"
              aria-label={`Remove ${tag} tag`}
              onClick={() =>
                props.onChange(props.tags.filter((item) => item !== tag))
              }
            >
              <Icon name="close" size={14} />
            </button>
          </span>
        )}
      </For>
      <input
        value={draft()}
        placeholder={props.tags.length ? "add" : "add a tag"}
        aria-label="Add tag"
        onFocus={() => setOpen(Boolean(draft()))}
        onInput={(event) => {
          setDraft(event.currentTarget.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === ",") {
            event.preventDefault();
            commit(matches()[0] ?? draft());
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft("");
            setOpen(false);
            event.currentTarget.blur();
            props.onEscape?.();
          } else if (
            event.key === "Backspace" &&
            !draft() &&
            props.tags.length
          ) {
            props.onChange(props.tags.slice(0, -1));
          }
        }}
      />
      <Show when={open() && draft()}>
        <div class="tag-suggestions">
          <For each={matches()}>
            {(tag) => (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => commit(tag)}
              >
                {tag}
              </button>
            )}
          </For>
          <Show
            when={!props.suggestions.includes(draft().trim().toLowerCase())}
          >
            <button
              type="button"
              class="new"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => commit()}
            >
              new tag “{draft().trim().toLowerCase()}” <kbd>↵</kbd>
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function FeedIcon(props: { feed: Feed; size?: BadgeSize }) {
  return (
    <SourceBadge
      connector={props.feed.connector}
      imageURL={props.feed.favicon_url}
      title={displayTitle(props.feed)}
      size={props.size ?? 20}
      class="feed-icon"
    />
  );
}

function DrawerStatus(props: { feed: Feed }) {
  const name = (): IconName => `status-${props.feed.status}`;
  return (
    <span class="drawer-status">
      <Icon name={name()} />
      <span>{props.feed.status}</span>
    </span>
  );
}

function StatusBadge(props: { feed: Feed; since?: string }) {
  const description = () => {
    const since = props.since;
    const days = since
      ? Math.floor((Date.now() - Date.parse(since)) / 86400000)
      : 0;
    const duration = since
      ? `, failing for ${days === 0 ? "less than a day" : `${days} ${days === 1 ? "day" : "days"}`}`
      : "";
    if (props.feed.refused_since) return `Refused${duration}`;
    return `${props.feed.status}: ${props.feed.error_count} consecutive fetch failures${duration}`;
  };
  return (
    <Show when={props.feed.status !== "ok"}>
      <span
        role="status"
        class={`feed-status ${props.feed.status}`}
        title={description()}
        aria-label={description()}
      >
        {props.feed.status}
      </span>
    </Show>
  );
}

function PriorBadge(props: { feed: Feed }) {
  const variant = () =>
    props.feed.prior > 0.0005
      ? "positive"
      : props.feed.prior < -0.0005
        ? "negative"
        : "neutral";
  const description = () =>
    `${formatPrior(props.feed.prior)}: based on ${props.feed.prior_signals} signals in the last 90 days`;
  return (
    <span class="prior-wrap">
      <span
        role="status"
        class="prior-badge"
        classList={{ [variant()]: true }}
        title={description()}
        aria-label={description()}
      >
        {formatPrior(props.feed.prior)}
      </span>
    </span>
  );
}

function candidateDescriptor(candidate: FeedCandidate): string {
  if (candidate.connector === "youtube") return "YouTube · uploads";
  const timing = candidate.cadence
    ? ` · ${candidate.cadence}`
    : ` · ${formatCount(candidate.item_count)} items`;
  const newest = candidate.newest_item_ts
    ? ` · newest ${relativeTimeAgo(candidate.newest_item_ts)}`
    : "";
  return `${candidate.type.toUpperCase()}${timing}${newest}`;
}

function absoluteAddress(raw: string): string {
  const value = raw.trim();
  return value.includes("://") ? value : `https://${value}`;
}

function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value);
}

/** The fields whose own Escape undoes their typing before the drawer's. */
const textFieldSelector =
  "input:not([type='checkbox'], [type='radio']), textarea";

/** While a save is in flight a switch keeps focus but ignores presses:
 * disabling it would drop focus to the page (#157). */
function holdWhile(busy: () => boolean) {
  return (event: MouseEvent) => {
    if (busy()) event.preventDefault();
  };
}
