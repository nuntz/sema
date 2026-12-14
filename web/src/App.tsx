// biome-ignore-all lint/a11y/useSemanticElements: The settled header contract requires button elements with radio roles.

import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { APIError, type AppAPI, UnauthorizedError } from "./api/client";
import type { SignOutReason } from "./auth/google";
import {
  type BehaviourEvent,
  linkBehaviourEvent,
  mergeBehaviourEvent,
} from "./behaviour-events";
import { AppHeader } from "./components/AppHeader";
import { Icon, type IconName } from "./components/Icon";
import {
  ThemeToggle,
  themeToggleIcon,
  themeToggleLabel,
} from "./components/ThemeToggle";
import { Tooltip, TooltipBubble } from "./components/Tooltip";
import { UpdateNotice } from "./components/UpdateNotice";
import { formatCount } from "./count-label";
import {
  createPausableCountdown,
  type PauseReason,
  UNDO_MS,
} from "./countdown";
import { storyCursorID } from "./cursor";
import { pastLiveWindow } from "./expiry";
import { feedbackEligibility, feedbackPatch } from "./feedback";
import { createGridModel } from "./grid-model";
import {
  effectiveGridOrder,
  sameGridScope,
  scopeMatchesFeeds,
} from "./grid-scope";
import { createInputModality } from "./input-modality";
import { createItemSession, mapSearchLists } from "./item-session";
import { ITEM_WINDOWS, type ItemWindow, scopeSummary } from "./item-view";
import { createLatestRequest } from "./latest-request";
import {
  copyOriginalLink,
  isCancelledShare,
  LinkActionFailure,
} from "./link-action";
import { createMediaQuery } from "./media-query";
import { createReadState } from "./read-state";
import { resolveReaderItem } from "./reader-item";
import { retryFailureMessage } from "./retry-failure";
import { normalizeSearchResponse, SEARCH_DEBOUNCE_MS } from "./search";
import { sendFailureToast, sendToast } from "./send-action";
import { nextSignalNotice, type SignalNotice } from "./signal-feedback";
import type { ThemeController } from "./theme";
import { createToasts } from "./toasts";
import type {
  Feed,
  GridScope,
  Item,
  Order,
  Profile,
  SearchResponse,
  Story,
} from "./types";
import {
  type FeedRemovalUndo,
  Feeds,
  FeedUndoToast,
  feedRemovedText,
} from "./ui/Feeds";
import { FilterSheet } from "./ui/FilterSheet";
import {
  filterSummaryDescription,
  filterSummaryLabel,
  watchHiddenDeparture,
} from "./ui/filter-summary";
import {
  frontPageEntriesForState,
  frontPageSequence,
  readerPlace,
} from "./ui/front-page";
import { Grid } from "./ui/Grid";
import { createGridHeaderFit } from "./ui/grid-header-fit";
import { HeaderSheet } from "./ui/HeaderSheet";
import type { MoreControl } from "./ui/header-fit";
import { ItemSheet } from "./ui/ItemSheet";
import { inertBehind } from "./ui/inert-behind";
import { KeyboardMap } from "./ui/KeyboardMap";
import {
  allowsAppShortcut,
  appCommand,
  characterShortcut,
  createGoSequence,
  type GoCommand,
  isEditingTarget,
  readCharacterShortcuts,
  scopeShortcuts,
} from "./ui/keyboard";
import { MoreMenu } from "./ui/MoreMenu";
import {
  NoticeAnnouncement,
  NoticeMember,
  NoticeStack,
  pauseWhileHeld,
} from "./ui/NoticeStack";
import {
  clearOverlays,
  closeOverlay,
  keyOwnership,
  pushOverlay,
  stackOverlay,
} from "./ui/overlay-history";
import { Reader } from "./ui/Reader";
import { SearchResults } from "./ui/SearchResults";
import { createSignalHintTimeout, SignalHint } from "./ui/SignalHint";
import { Similar } from "./ui/Similar";
import { createSegmentGroup } from "./ui/segment-group";
import { otherSources } from "./ui/story-layout";
import {
  TagFilter,
  type TagFilterMode,
  type TagFilterOpenRequest,
} from "./ui/TagFilter";
import { TagStrip } from "./ui/TagStrip";
import {
  displayFeedTitle,
  feedScopeChip,
  feedTagOptions,
} from "./ui/tag-options";
import { rankStripTags, tagSetKey, tagStripChips } from "./ui/tag-strip";
import {
  expandToolbar,
  initialToolbarCollapseState,
  updateToolbarCollapse,
} from "./ui/toolbar-collapse";
import { watchTouchPress } from "./ui/touch-press";
import { dockedPlayer, VideoStage } from "./ui/VideoStage";
import { createUnkeepHold } from "./unkeep-hold";
import { createUnreadCounts } from "./unread-counts";
import { createUpdateNotice, type UpdateState } from "./update-notice";
import { createVideoDock, expandTarget } from "./video-dock";
import {
  compactHeaderMaxWidth,
  narrowerThan,
  phoneViewportQuery,
  smallPhoneMaxWidth,
} from "./viewport";
import { listenForWindowReturn } from "./window-activity";

type HeaderMenu = "overflow";
/** A failed grid load and how to retry it (#94). */
type LoadFailure = { retry(): void; startup?: boolean };
/** Where a held Unkeep's Item stood in the Archive grid, for its Undo. */
type ArchivePlace = { version: number; gridIndex: number; itemIndex: number };
/** An Unkeep held until its Undo ends (#141). `expires`: past its Live Window,
 * so the Item Expires once the request is sent. */
type HeldUnkeep = { item: Item; expires: boolean; place?: ArchivePlace };
const READER_EXIT_MS = 220;
/** A row of the grid header's More (#192). */
interface MoreRow {
  icon: IconName;
  name: string;
  /** The accessible name, where it says more than `name`. */
  label?: string;
  keys?: string;
  shortcut?: string;
  /** Whether it is on, for a row that toggles. */
  checked?: boolean;
}
/** The small phone's More, which holds all three (#111). */
const smallPhoneMoreRows: readonly MoreControl[] = [
  "archive",
  "theme",
  "settings",
];
/** Whether a control is in the document and laid out, not hidden. */
const laidOut = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement &&
  element.isConnected &&
  element.getClientRects().length > 0;

export function App(props: {
  signOut(reason: SignOutReason): void;
  theme: ThemeController;
  api: AppAPI;
}) {
  const api = props.api;
  const [, setProfile] = createSignal<Profile>();
  const [signalCount, setSignalCount] = createSignal(5);
  const [signalNotice, setSignalNotice] = createSignal<SignalNotice>();
  let signalNoticeID = 0;
  const [heartCount, setHeartCount] = createSignal(0);
  const [sendLabel, setSendLabel] = createSignal<string | null>(null);
  // Settings' Feed removal Undo, shown in the notice stack's Undo slot (#161).
  const [feedUndo, setFeedUndo] = createSignal<FeedRemovalUndo>();
  const [sendingID, setSendingID] = createSignal("");
  const [feedFilters, setFeedFilters] = createSignal<Feed[]>([]);
  // The Scope cell sits in the grid, so its copy follows the grid's phone edge.
  const [gridPhone, setGridPhone] = createSignal(false);

  const [expandedStoryIDs, setExpandedStoryIDs] = createSignal<Set<string>>(
    new Set(),
  );
  const [error, setError] = createSignal("");
  // A failed load or refresh of the grid (#94). With nothing loaded it is the
  // grid's error state, never first run; over a loaded grid, a banner.
  // `startup` marks a failed /api/me or /api/feeds, which only a bootstrap
  // retries, so a later grid reload doesn't drop it.
  const [loadFailure, setLoadFailure] = createSignal<LoadFailure>();
  const [readerID, setReaderID] = createSignal("");
  const [readerClosing, setReaderClosing] = createSignal(false);
  const [readerReveal, setReaderReveal] = createSignal(0);
  const [readerDragging, setReaderDragging] = createSignal(false);
  // Bumped to hand focus to the Cursor's cell, as the reader closes.
  const [cursorFocusVersion, setCursorFocusVersion] = createSignal(0);
  // Bumped to hand focus to the Cursor's cell without scrolling the grid, as
  // Search closes (#148).
  const [cursorFocusInPlaceVersion, setCursorFocusInPlaceVersion] =
    createSignal(0);
  // Bumped to hand focus to the open reader's article.
  const [readerFocusVersion, setReaderFocusVersion] = createSignal(0);
  const [feedsFocusVersion, setFeedsFocusVersion] = createSignal(0);
  // How the reader came in and how it leaves, each settled once at its
  // moment (input-modality.ts holds the policy). Entering in place holds
  // for the reader's whole visit, or a swipe would restart its slide-in.
  // The grid under the reader follows it without its transition: from an
  // in-place open until a swipe drags the reader, and through an in-place
  // close. Hidden under the opaque reader, its slide would only run (#206).
  const [readerMotion, setReaderMotion] = createSignal({
    enteredInPlace: false,
    leavesInPlace: false,
    underlayInPlace: false,
  });
  const inputModality = createInputModality();
  onCleanup(() => inputModality.dispose());
  // A sign-out unmounts App: its overlays go with it, so the first Back on
  // sign-in doesn't land on a stale entry (#173).
  onCleanup(clearOverlays);
  const [keysOpen, setKeysOpen] = createSignal(false);
  const [characterShortcuts, setCharacterShortcuts] = createSignal(
    readCharacterShortcuts(),
  );
  const [linkActionID, setLinkActionID] = createSignal("");
  const toasts = createToasts();
  const [view, setView] = createSignal<"grid" | "feeds">("grid");
  const [focusFeedSearch, setFocusFeedSearch] = createSignal(false);
  const [searchQuery, setSearchQuery] = createSignal("");
  // Search's request in flight, which says whether it is loading or failed
  // (#147 D8), and drops a late, older answer.
  const searchRequest = createLatestRequest((caught, fail) =>
    handleError(caught, fail),
  );
  const [searchRetry, setSearchRetry] = createSignal(0);
  const [searchFocused, setSearchFocused] = createSignal(false);
  const [searchFocusedID, setSearchFocusedID] = createSignal("");
  const [searchFocusVersion, setSearchFocusVersion] = createSignal(0);
  // Similar's request in flight, as Search's.
  const similarRequest = createLatestRequest((caught, fail) =>
    handleError(caught, fail),
  );
  // The action sheet a long press opens on a result or Similar cell (#151).
  const [matchSheet, setMatchSheet] = createSignal<{
    item: Item;
    archive: boolean;
    cell: HTMLElement;
  }>();
  // Similar moving out after a pointer or a finger closed it (#147 D9).
  const [similarLeaving, setSimilarLeaving] = createSignal(false);
  const [readerArchive, setReaderArchive] = createSignal(false);
  const [filterOpen, setFilterOpen] = createSignal(false);
  const [scopeCollapse, setScopeCollapse] = createSignal(
    initialToolbarCollapseState(),
  );
  // Whether the Tag strip, and the update notice that follows it, slide as the
  // strip collapses or returns: in place for a key, a slide for a wheel or a
  // finger, settled by the input behind each change (#195).
  const [stripSlides, setStripSlides] = createSignal(true);
  createEffect(
    on(
      () => scopeCollapse().collapsed,
      () => setStripSlides(inputModality.movesOccasionalSurface()),
      { defer: true },
    ),
  );
  const [headerMenu, setHeaderMenu] = createSignal<HeaderMenu>();
  let moreButton: HTMLButtonElement | undefined;
  const phoneHeader = createMediaQuery(narrowerThan(smallPhoneMaxWidth));
  const compactDisplayControls = createMediaQuery(
    narrowerThan(compactHeaderMaxWidth),
  );
  const phoneViewport = createMediaQuery(phoneViewportQuery);
  const [gridHeader, setGridHeader] = createSignal<HTMLElement>();
  // From 431px the header fits its row by giving up space in order (#192,
  // #196); below it the small phone's header keeps its own layout.
  const headerFit = createGridHeaderFit(gridHeader, () => !phoneHeader());
  // Under touch a header control steps its background on a press (#197).
  createEffect(() => {
    const header = gridHeader();
    if (header) onCleanup(watchTouchPress(header, "button, a"));
  });
  const [tagFilterOpen, setTagFilterOpen] = createSignal(false);
  const [tagOpenRequest, setTagOpenRequest] =
    createSignal<TagFilterOpenRequest>();
  const openTagPalette = (mode: TagFilterMode) =>
    setTagOpenRequest((current) => ({ id: (current?.id ?? 0) + 1, mode }));
  let readerCloseTimer: number | undefined;
  let appShell: HTMLElement | undefined;
  const goSequence = createGoSequence();
  let gridHome: (() => void) | undefined;
  const keyboard = () =>
    keyOwnership(
      Boolean(headerMenu()) || tagFilterOpen(),
      readerID() && view() === "grid" ? "reader" : "grid",
    );
  let disposed = false;
  let feedsGridDirty = false;
  let feedFilterRefresh: Promise<void> | undefined;
  let linkActionTimer: number | undefined;
  let searchInput!: HTMLInputElement;
  const pendingEvents = new Map<string, BehaviourEvent>();
  const heartsInFlight = new Set<string>();
  // A dropped Scope's Undo (#193), offered once the grid has reloaded without
  // the Scope. It holds the notice stack's one Undo, as a clear's and an
  // Unkeep's do, for their 8s, and the next grid reload ends it.
  const [scopeUndo, setScopeUndo] = createSignal<ScopeUndo>();
  const scopeUndoCountdown = createPausableCountdown(() =>
    setScopeUndo(undefined),
  );
  const discardScopeUndo = () => {
    scopeUndoCountdown.cancel();
    setScopeUndo(undefined);
  };
  onCleanup(() => scopeUndoCountdown.cancel());
  // Counts grid reloads, so an Undo offered after one knows if another began.
  let reloads = 0;
  const session = createItemSession(api, {
    onError: (error, retry) => handleLoadError(error, { retry }),
    changed: () => {
      void unreadCounts.refresh();
    },
    beforeReload: () => {
      setLoadFailure((current) => (current?.startup ? current : undefined));
      reloads++;
      // A reload ends the Undo: a clear's becomes final, a held Unkeep is
      // sent, or the reloaded grid would list its Item as Kept, and a dropped
      // Scope stays dropped.
      discardFinishUndo();
      discardScopeUndo();
      void unkeeps.release();
      setExpandedStoryIDs(new Set<string>());
    },
    pagingBlocked: () =>
      Boolean(readerID() || view() !== "grid" || searchActive()),
    cleared: () => finishUndo(),
  });
  const {
    items,
    setItems,
    stories,
    hasRead,
    gridIDs,
    setGridIDs,
    gridStoryIDs,
    pendingNew,
    layoutVersion,
    setLayoutVersion,
    scrollTopVersion,
    setScrollTopVersion,
    scrollTarget,
    setScrollTarget,
    cursor,
    loading,
    setLoading,
    loadingMore,
    readerItem,
    setReaderItem,
    searchResponse,
    setSearchResponse,
    similarSource,
    setSimilarSource,
    similarItems,
    setSimilarItems,
    focusedID,
    setFocusedID,
    order,
    setOrder,
    scope,
    setScope,
    itemWindow,
    setItemWindow,
    unreadOnly,
    setUnreadOnly,
    mode,
    setMode,
    reload,
    loadMore,
    pollNew,
    resetPoll,
    insertPendingNew,
    replaceItem,
  } = session;
  let eventTimer: number | undefined;
  const readState = createReadState(api, session, (error) =>
    handleError(error),
  );
  const {
    flushRead,
    recordOpened,
    toggleRead,
    toggleStoryRead,
    undoLast,
    finishAndClear,
    discardFinishUndo,
    undo,
  } = readState;
  const unreadCounts = createUnreadCounts(
    api,
    readState,
    {
      scope,
      itemWindow,
      unreadOnly,
      feeds: feedFilters,
      feedsScreen: () => view() === "feeds",
      phone: gridPhone,
    },
    (error) => handleError(error),
  );
  const markBelow = (item: Item) => readState.markBelow(item.item_id);
  const markStoryBelow = (id: string) => readState.markBelow(storyCursorID(id));
  const searchActive = createMemo(() => [...searchQuery().trim()].length >= 2);
  const nothingLoaded = createMemo(
    () => items().length === 0 && stories().length === 0,
  );
  const searchOpen = createMemo(
    () => searchFocused() || searchQuery().length > 0,
  );
  // Search is an occasional surface: it opens and closes by the input behind
  // each change, so "/" and Escape leave it in place (#113).
  const searchMoves = createMemo(
    on(searchOpen, () => inputModality.movesOccasionalSurface()),
  );
  const finishUndo = createMemo(() => undo()?.gridSnapshot);
  const headerTooltipDisabled = createMemo(
    () => searchOpen() || tagFilterOpen() || Boolean(headerMenu()),
  );
  const gridOrder = createMemo(() => effectiveGridOrder(order(), scope()));
  // What the grid's loading and load-error states call it: the Front Page is
  // the grid in interest order only, and Chrono order is labelled Latest
  // (GLOSSARY, #93, #101).
  const gridName = () =>
    mode() === "archive"
      ? "the Archive"
      : gridOrder() === "chrono"
        ? "Latest"
        : "the Front Page";
  const feedScoped = createMemo(() => scope()?.kind === "feed");
  const orderSegments = createSegmentGroup(gridOrder);
  const windowSegments = createSegmentGroup(itemWindow);
  const activeFeedTitle = createMemo(() => {
    const current = scope();
    if (current?.kind !== "feed") return "";
    const feed = feedFilters().find(
      (candidate) => candidate.feed_id === current.value,
    );
    return feed ? displayFeedTitle(feed) : current.value;
  });

  // A lapsed session signs out whatever failed; anything else is shown, by
  // default as the dismissable error message.
  const handleError = (
    caught: unknown,
    show: () => void = () =>
      setError(
        caught instanceof Error ? caught.message : "Something went wrong.",
      ),
  ) => {
    if (caught instanceof UnauthorizedError) {
      props.signOut("lapsed");
      return;
    }
    show();
  };

  const handleLoadError = (caught: unknown, failure: LoadFailure) =>
    handleError(caught, () =>
      setLoadFailure((current) => (current?.startup ? current : failure)),
    );

  const retryLoad = () => {
    const failure = loadFailure();
    setLoadFailure();
    failure?.retry();
  };

  // A refresh that failed over a loaded grid. While the Tag strip shows, the
  // banner leads the grid's top slot, below the strip, not over it (#94).
  const refreshFailedBanner = () => (
    <Show when={loadFailure() && !nothingLoaded()}>
      <div class="error-banner" role="alert">
        <span>Couldn't refresh: server error. Showing what was loaded.</span>
        <button type="button" class="error-banner-retry" onClick={retryLoad}>
          Retry
        </button>
        <button
          type="button"
          aria-label="Dismiss error"
          onClick={() => setLoadFailure()}
        >
          <Icon name="close" />
        </button>
      </div>
    </Show>
  );

  // A toast dismissed from the keyboard hands focus back to where the keys
  // act, rather than to the page.
  const dismissToast = () => {
    const focused = document.activeElement?.closest(".link-toast");
    toasts.dismiss();
    if (focused) returnFocusToKeys();
  };

  const copyLink = async (item: Item) => {
    const recordBehaviour = !item.archived;
    try {
      const action = await copyOriginalLink({
        url: item.url,
        title: item.title,
      });
      window.clearTimeout(linkActionTimer);
      setLinkActionID(item.item_id);
      linkActionTimer = window.setTimeout(() => setLinkActionID(""), 900);
      toasts.show(
        "success",
        action === "shared" ? "Link shared" : "Link copied",
      );
      if (recordBehaviour) queueEvent(item.item_id, linkBehaviourEvent());
    } catch (caught) {
      if (isCancelledShare(caught)) return;
      const message =
        caught instanceof LinkActionFailure && caught.action === "shared"
          ? "Couldn't share"
          : "Couldn't copy";
      toasts.show("error", message);
    }
  };

  // A Send says it is working at once, and its result replaces that in
  // place; the inline attempt can take up to 10s (#139).
  const sendItem = async (item: Item) => {
    if (!sendLabel()) return;
    toasts.show("progress", "Sending");
    // One Send at a time; a second press shows the first is still going.
    if (sendingID()) return;
    setSendingID(item.item_id);
    try {
      const toast = sendToast(await api.send(item.item_id));
      toasts.show(toast.kind, toast.message);
    } catch (caught) {
      if (caught instanceof UnauthorizedError) return handleError(caught);
      const toast = sendFailureToast(caught);
      // The Destination was removed or disabled elsewhere.
      if (caught instanceof APIError && caught.status === 409) {
        setSendLabel(null);
        toasts.show(toast.kind, toast.message, {
          label: "Open",
          run: () => openFeedsAndSettings(),
        });
      } else toasts.show(toast.kind, toast.message);
    } finally {
      setSendingID("");
    }
  };

  const scopeCell = createMemo(() =>
    mode() === "archive" || searchActive()
      ? undefined
      : unreadCounts.scopeCell(),
  );

  const compactControls = createMemo(
    () => compactDisplayControls() && mode() === "live" && !searchActive(),
  );
  // Whether the filter summary's words yielded past a departure the user
  // chose, which the dot on its icon then marks (#194).
  const [departureHidden, setDepartureHidden] = createSignal(false);
  // An Unread toggle reaches the strip with the counts loaded after it, so
  // its chips hold still while those load and change once (#195).
  const stripTagOptions = createMemo(() =>
    feedTagOptions(
      feedFilters(),
      unreadCounts.feedCounts(),
      unreadCounts.countedUnreadOnly(),
    ),
  );
  const stripTagKey = createMemo(() => tagSetKey(feedFilters()));
  // Frozen per session so chips never move after a tap; re-ranked only when
  // the Window, the unread setting, or the tag set changes.
  const [stripOrder, setStripOrder] = createSignal<string[]>([]);
  createEffect(
    on(
      [
        itemWindow,
        unreadCounts.countedUnreadOnly,
        stripTagKey,
        unreadCounts.ready,
      ],
      ([, , , ready]) => {
        if (ready) setStripOrder(rankStripTags(untrack(stripTagOptions)));
      },
    ),
  );
  const stripChips = createMemo(() =>
    tagStripChips(stripTagOptions(), stripOrder(), scope()),
  );
  createEffect(() => {
    if (filterOpen()) unreadCounts.loadWindowChoices();
  });
  createEffect(() => {
    if (filterOpen()) {
      pushOverlay("filter-sheet", () => setFilterOpen(false), false);
      onCleanup(() => closeOverlay("filter-sheet"));
    }
  });
  const openFilter = () => {
    setScopeCollapse(expandToolbar);
    setFilterOpen(true);
  };

  // A Scope whose Tag or Feed is gone lapses, and the profile forgets it, so
  // it doesn't come back next session (GLOSSARY › Scope, #103). Returns
  // whether it lapsed; callers reload.
  const lapseStaleScope = (feeds: Feed[]) => {
    const lapsed = scope();
    if (!lapsed || scopeMatchesFeeds(lapsed, feeds)) return false;
    const forget =
      lapsed.kind === "feed" ? { feed_pref: "" } : { tag_pref: "" };
    setScope(null);
    setProfile((current) => (current ? { ...current, ...forget } : current));
    api.patchMe(forget).catch(handleError);
    return true;
  };

  const bootstrap = async () => {
    setLoading(true);
    setError("");
    setLoadFailure();
    try {
      const me = await api.me();
      setProfile(me.profile);
      setSignalCount(me.signal_count);
      setHeartCount(me.heart_count ?? me.profile.heart_count ?? 0);
      setSendLabel(me.send_label ?? null);
      setOrder(me.profile.order_pref || "interest");
      const rememberedScope: GridScope = me.profile.feed_pref
        ? { kind: "feed", value: me.profile.feed_pref }
        : me.profile.tag_pref
          ? { kind: "tag", value: me.profile.tag_pref }
          : null;
      setScope(rememberedScope);
      // The grid loads in the remembered Scope beside the Feed list; if the
      // Scope has lapsed by the time the list arrives, the grid reloads
      // unscoped, so a stale Scope paints at most briefly (#103).
      await Promise.all([
        api.feeds().then(async (availableFeeds) => {
          setFeedFilters(availableFeeds);
          if (lapseStaleScope(availableFeeds))
            await reload(order(), unreadOnly(), mode(), scope());
        }),
        reload(
          me.profile.order_pref || "interest",
          unreadOnly(),
          "live",
          rememberedScope,
        ),
      ]);
    } catch (caught) {
      handleLoadError(caught, { retry: () => void bootstrap(), startup: true });
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    scope();
    view();
    itemWindow();
    mode();
    gridOrder();
    unreadOnly();
    resetPoll();
  });

  let previousSearchScope: GridScope = null;
  createEffect(() => {
    const query = searchQuery().trim();
    const searchScope = scope();
    searchRetry();
    const scopeChanged =
      searchScope?.kind !== previousSearchScope?.kind ||
      searchScope?.value !== previousSearchScope?.value;
    previousSearchScope = searchScope;
    if ([...query].length < 2) {
      searchRequest.cancel();
      setSearchResponse();
      setSearchFocusedID("");
      return;
    }
    if (scopeChanged) {
      setSearchResponse();
      setSearchFocusedID("");
    }
    const attempt = searchRequest.begin();
    const timer = window.setTimeout(() => {
      attempt.send(
        api.search(query, searchScope),
        (result) => {
          const normalized = mapSearchLists(result, withHeldUnkeep);
          setSearchResponse(normalized);
          const first = [
            ...normalized.matches.window,
            ...normalized.matches.archive,
            ...normalized.related.window,
            ...normalized.related.archive,
          ][0];
          setSearchFocusedID(first?.item_id ?? "");
        },
        () => {
          setSearchResponse();
          setSearchFocusedID("");
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    onCleanup(() => window.clearTimeout(timer));
  });

  const clearSearch = () => {
    searchRequest.cancel();
    setSearchQuery("");
    setSearchResponse();
    setSearchFocusedID("");
    setSearchFocused(false);
    searchInput?.blur();
  };

  // Focus that leaves Search's field for the Docked player stays inside the
  // Dock, never an outside click (GLOSSARY, Dock; #221), so Search stays open
  // for it; any other blur closes Search at once, before the press behind it
  // acts, or a tap's click would open a reader over Search (#212). A press in
  // this document is down from its pointerdown, or a tap's later mousedown,
  // to its pointerup, mouseup or pointercancel, and a blur during it is that
  // press's; a press in the player reaches the page as no event at all.
  let pressDown = false;
  const pressStarts = () => {
    pressDown = true;
  };
  const pressEnds = () => {
    pressDown = false;
  };
  // Search's field kept open for focus in the player waits for the first
  // sign that focus has left the player: a focus anywhere but the field, a
  // press outside the Dock's buttons, or the Docked player going.
  const [searchBesidePlayer, setSearchBesidePlayer] = createSignal(false);
  const leaveSearchBesidePlayer = (event: Event) => {
    if (!searchBesidePlayer()) return;
    const target = event.target as Element;
    if (target === searchInput || target === dockedPlayer()) return;
    if (event.type === "pointerdown" && target.closest?.(".video-stage button"))
      return;
    setSearchBesidePlayer(false);
    setSearchFocused(false);
  };
  const searchBlurListeners: [string, (event: Event) => void][] = [
    ["pointerdown", pressStarts],
    ["mousedown", pressStarts],
    ["pointerup", pressEnds],
    ["mouseup", pressEnds],
    ["pointercancel", pressEnds],
    ["focusin", leaveSearchBesidePlayer],
    ["pointerdown", leaveSearchBesidePlayer],
  ];
  for (const [type, listener] of searchBlurListeners)
    document.addEventListener(type, listener, true);
  onCleanup(() => {
    for (const [type, listener] of searchBlurListeners)
      document.removeEventListener(type, listener, true);
  });
  // A blur Search itself made, as leaving it does, is no move to the player.
  const settleSearchBlur = (event: FocusEvent): void => {
    if (!searchFocused()) return;
    const player = dockedPlayer();
    const intoPlayer =
      !!player &&
      !pressDown &&
      (!event.relatedTarget || event.relatedTarget === player);
    if (intoPlayer) setSearchBesidePlayer(true);
    else setSearchFocused(false);
  };

  // Escape and Back leave Search for the grid's Cursor, where the keys act
  // again, with the grid's scroll kept as the user left it (#148).
  const leaveSearch = () => {
    clearSearch();
    if (!focusedID()) setFocusedID(gridIDs()[0] ?? "");
    setCursorFocusInPlaceVersion((value) => value + 1);
  };

  // Search is an Overlay at every width while it is open: it owns the keys
  // and Back, or the hidden grid's would act under it (#148).
  let searchInHistory = false;
  createEffect(() => {
    const open = searchOpen();
    if (open === searchInHistory) return;
    searchInHistory = open;
    if (open)
      pushOverlay("search", () => {
        searchInHistory = false;
        leaveSearch();
      });
    else closeOverlay("search");
  });

  const openKeys = () => {
    if (keysOpen()) return;
    pushOverlay("keyboard-help", () => setKeysOpen(false));
    setKeysOpen(true);
  };

  const closeKeys = () => {
    if (!keysOpen()) return;
    closeOverlay("keyboard-help");
    setKeysOpen(false);
  };

  const focusSearch = () => {
    setHeaderMenu();
    setSearchFocused(true);
    queueMicrotask(() => {
      searchInput?.focus();
      searchInput?.select();
    });
  };

  const clearGo = () => goSequence.clear();
  const goSequenceAvailable = () => allowsAppShortcut("go-prefix", keyboard());

  const announcedUpdateBuilds = new Set<string>();
  const [updateState, setUpdateState] = createSignal<UpdateState>();
  let updateNotice: ReturnType<typeof createUpdateNotice> | undefined;
  // Dismiss removes the notice's button and Reload disables it, so focus
  // goes to the Cursor's cell, or the first cell, rather than <body>.
  const focusGridAfterUpdateNotice = () => {
    if (!focusedID()) setFocusedID(gridIDs()[0] ?? "");
    setCursorFocusVersion((value) => value + 1);
  };
  onMount(() => {
    updateNotice = createUpdateNotice({
      currentBuild: __SEMA_BUILD__,
      fetch: (url, init) => fetch(url, init),
      storage: {
        getItem: (key) => localStorage.getItem(key),
        setItem: (key, value) => localStorage.setItem(key, value),
      },
      now: Date.now,
      visible: () => document.visibilityState === "visible",
      setInterval: (callback, ms) => window.setInterval(callback, ms),
      clearInterval: (timer) => window.clearInterval(timer as number),
      changed: setUpdateState,
      flush: () => flushPending(true),
      reload: () => location.reload(),
    });
    bootstrap();
    // Hidden, the page may never return: what waits is sent to outlive it.
    const flush = () => {
      void flushPending(true);
      void unkeeps.release(true);
    };
    const stopWindowReturn = listenForWindowReturn(flush, () => {
      void pollNew();
      void updateNotice?.onReturn();
    });
    const onShortcutCapture = (event: KeyboardEvent) => {
      if (event.isComposing || isEditingTarget(event.target)) {
        clearGo();
        return;
      }
      if (!characterShortcuts() && characterShortcut(event)) {
        clearGo();
        event.stopImmediatePropagation();
        return;
      }
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
        clearGo();
        return;
      }
      if (!goSequenceAvailable()) {
        clearGo();
        return;
      }
      const command = goSequence.key(event.key, performance.now());
      if (command) {
        event.preventDefault();
        if (command === "home") gridHome?.();
        else if (command !== "prefix") void navigateByKey(command);
      }
    };
    const clearGoOnFocus = () => clearGo();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const editing = isEditingTarget(event.target);
      if (
        !editing &&
        !event.shiftKey &&
        !event.altKey &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "z" &&
        (unkeeps.held() || finishUndo() || scopeUndo()) &&
        view() === "grid" &&
        allowsAppShortcut("undo", keyboard())
      ) {
        event.preventDefault();
        undoLatest();
        return;
      }
      if (
        event.key === "/" &&
        allowsAppShortcut("search", keyboard()) &&
        !editing
      ) {
        event.preventDefault();
        focusSearch();
        return;
      }
      if (editing) {
        clearGo();
        return;
      }
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
        clearGo();
        return;
      }
      if (event.key === "Escape" && keyboard().owner === "feeds") {
        event.preventDefault();
        void closeFeedsAndSettings();
        return;
      }
      const command = appCommand(event.key);
      if (
        !command ||
        !allowsAppShortcut(command, keyboard()) ||
        (command === "close-help" && !keysOpen())
      )
        return;
      if (
        command === "toggle-unread" &&
        (view() !== "grid" || mode() !== "live" || loading())
      )
        return;
      if (command === "expand-dock" || command === "close-dock") {
        if (!dock.current() || dock.mode() !== "dock" || dockCovered()) return;
        event.preventDefault();
        if (command === "expand-dock") expandDock();
        else dock.close();
        return;
      }
      event.preventDefault();
      if (command === "toggle-archive") {
        closeKeys();
        void toggleArchive();
      } else if (command === "toggle-unread") {
        void toggleUnread();
      } else {
        if (command === "toggle-help" && !keysOpen()) openKeys();
        else closeKeys();
      }
    };
    const onPollVisibility = () => {
      if (document.visibilityState === "visible") resetPoll();
    };
    document.addEventListener("visibilitychange", onPollVisibility);
    resetPoll();
    window.addEventListener("keydown", onShortcutCapture, true);
    window.addEventListener("blur", clearGoOnFocus);
    window.addEventListener("focusin", clearGoOnFocus);
    window.addEventListener("pagehide", flush);
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => {
      window.removeEventListener("keydown", onShortcutCapture, true);
      window.removeEventListener("blur", clearGoOnFocus);
      window.removeEventListener("focusin", clearGoOnFocus);
      stopWindowReturn();
      updateNotice?.dispose();
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(eventTimer);
      window.clearTimeout(readerCloseTimer);
      document.removeEventListener("visibilitychange", onPollVisibility);
      session.dispose();
      window.clearTimeout(linkActionTimer);
      toasts.dispose();
      readState.dispose();
      dock.close(); // Queues the Dock's dwell before the final flush.
      void flushPending(true);
      void unkeeps.release(true);
      disposed = true;
      unkeeps.dispose();
    });
  });

  const gridItems = createMemo(() => {
    const byID = new Map(items().map((item) => [item.item_id, item]));
    return gridIDs().flatMap((id) => {
      const item = byID.get(id);
      return item ? [item] : [];
    });
  });
  const gridStories = createMemo(() => {
    const visible = new Set(gridStoryIDs());
    return stories().filter((story) => visible.has(story.story_id));
  });
  const frontPageEntries = createMemo(() =>
    frontPageEntriesForState(
      gridStories(),
      gridItems(),
      mode(),
      gridOrder(),
      cursor(),
    ),
  );
  const frontPageFocusSequence = createMemo(() =>
    frontPageSequence(frontPageEntries(), expandedStoryIDs()),
  );
  const searchItems = createMemo(() => {
    const result = searchResponse();
    const normalized = normalizeSearchResponse(result);
    return result
      ? [
          ...normalized.matches.window,
          ...normalized.matches.archive,
          ...normalized.related.window,
          ...normalized.related.archive,
        ]
      : [];
  });
  const selected = createMemo(() => {
    const id = readerID();
    return resolveReaderItem(
      id,
      [
        items(),
        stories().flatMap((story) => story.items),
        searchItems(),
        similarItems(),
      ],
      readerItem(),
    );
  });
  // The Front Page Story an Item sits in on the grid, if any: none in Chrono
  // order or the Archive, whose grids show no Story (#123).
  const gridStoryOf = (id: string) => {
    for (const entry of frontPageEntries())
      if (
        entry.kind === "story" &&
        entry.story.items.some((item) => item.item_id === id)
      )
        return entry.story;
    return undefined;
  };
  const readerStory = createMemo(() =>
    readerArchive() ? undefined : gridStoryOf(readerID()),
  );
  const readerStorySources = createMemo(() => {
    const story = readerStory();
    return story ? otherSources(story, readerID()) : [];
  });
  const readerGridPlace = createMemo(() =>
    readerPlace(frontPageFocusSequence(), readerID(), readerStory()?.story_id),
  );

  // The sources a Similar walk came through, oldest first, each one a step
  // Back returns to (#147 D10).
  let similarTrail: Item[] = [];

  const loadSimilar = (item: Item) => {
    const attempt = similarRequest.begin();
    setSimilarSource(item);
    setSimilarItems([]);
    attempt.send(api.similar(item.item_id), (result) =>
      setSimilarItems(withHeldUnkeep(result.items ?? [])),
    );
  };

  const endSimilar = () => {
    similarRequest.cancel();
    similarTrail = [];
    setSimilarLeaving(false);
    setSimilarSource();
    setSimilarItems([]);
  };

  // Similar leaves in place for a key and moves out for a pointer or a
  // finger, asking the input that closed it (#147 D9).
  const leaveSimilar = (inPlace = !inputModality.movesOccasionalSurface()) => {
    if (inPlace) endSimilar();
    else {
      // What shows stays as it moves out, and a late answer is dropped.
      similarRequest.drop();
      setSimilarLeaving(true);
    }
  };

  // Opens Similar for `item`, or, with Similar open, walks to it: each walk is
  // a history entry, so Back returns to the source before.
  const openSimilar = (item: Item) => {
    const source = similarSource();
    if (!source || similarLeaving()) {
      if (source) endSimilar();
      pushOverlay("similar", () => leaveSimilar());
    } else {
      if (source.item_id === item.item_id) return;
      similarTrail.push(source);
      stackOverlay("similar", () => {
        const previous = similarTrail.pop();
        if (previous) loadSimilar(previous);
      });
    }
    loadSimilar(item);
  };

  const openMatchSheet = (item: Item, archive: boolean, cell: HTMLElement) => {
    if (!matchSheet()) pushOverlay("action-sheet", () => setMatchSheet());
    setMatchSheet({ item, archive, cell });
  };

  const closeMatchSheet = () => {
    if (!matchSheet()) return;
    closeOverlay("action-sheet");
    setMatchSheet();
  };

  const closeSimilar = (inPlace?: boolean) => {
    if (!similarSource() || similarLeaving()) return;
    closeOverlay("similar");
    leaveSimilar(inPlace);
  };

  const finishReaderClose = () => {
    window.clearTimeout(readerCloseTimer);
    readerCloseTimer = undefined;
    setReaderID("");
    setReaderItem();
    setReaderClosing(false);
    setReaderMotion((motion) => ({ ...motion, leavesInPlace: false }));
    setReaderReveal(0);
    setReaderDragging(false);
  };

  // Closing the reader onto the grid puts the Cursor, and focus, on the cell
  // of the last Item it showed, so j and k carry on from there (#117). An
  // Overlay still open under it keeps focus: over Search, on the result the
  // reader showed, with the results' scroll as it was (#148).
  const returnCursorFromReader = () => {
    const overlays = keyOwnership().overlays;
    if (overlays.at(-1) === "search") {
      if (searchItems().some((item) => item.item_id === readerID()))
        setSearchFocusedID(readerID());
      setSearchFocusVersion((value) => value + 1);
    }
    if (overlays.length > 0) return;
    // A Headline the grid doesn't list returns to its Story's cell (#123).
    const entry = readerGridPlace().cell;
    if (!entry) return;
    setFocusedID(entry.id);
    setCursorFocusVersion((value) => value + 1);
  };

  const beginReaderClose = (popHistory: boolean) => {
    if (!readerID() || readerClosing()) return;
    if (popHistory) closeOverlay("reader");
    const inPlace = !inputModality.slidesCoreNavigation();
    setReaderMotion((motion) => ({
      ...motion,
      leavesInPlace: inPlace,
      underlayInPlace: inPlace,
    }));
    // Closing lifts the shell's inert (the effect below) before the Cursor
    // returns, so whatever focuses its cell finds the cell live.
    setReaderClosing(true);
    returnCursorFromReader();
    setReaderReveal(1);
    setReaderDragging(false);
    const duration =
      inPlace || window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 0
        : READER_EXIT_MS;
    readerCloseTimer = window.setTimeout(finishReaderClose, duration);
  };

  const closeReader = () => beginReaderClose(true);

  // The reader owns focus for its whole life: while it is open, the shell
  // behind it (the grid's header, the grid, Search) is inert, so Tab and
  // assistive tech never reach it; Overlays opened over the reader mount after
  // it and stay live (#202). It lifts as the reader begins to close.
  createEffect(() => {
    if (!readerID() || readerClosing()) return;
    const shell = appShell;
    const reader = shell?.querySelector(":scope > .reader");
    if (shell && reader) onCleanup(inertBehind(shell, reader));
  });

  // Opening an Item while the reader is still leaving cancels that exit, or
  // its timer would clear the Item just opened (#69).
  // A Flip's reader takes the place of the Peek it leaves, so it doesn't slide
  // in from the side even for touch.
  const openReaderHistory = ({ flip = false } = {}) => {
    if (readerID() && !readerClosing()) return;
    window.clearTimeout(readerCloseTimer);
    readerCloseTimer = undefined;
    const inPlace = flip || !inputModality.slidesCoreNavigation();
    setReaderMotion({
      enteredInPlace: inPlace,
      leavesInPlace: false,
      underlayInPlace: inPlace,
    });
    setReaderClosing(false);
    setReaderReveal(0);
    setReaderDragging(false);
    pushOverlay("reader", () => beginReaderClose(false));
  };

  createEffect(() => {
    // Navigation retires the Signal hint; reader actions share the lifetime gate.
    view();
    mode();
    scope();
    readerID();
    searchActive();
    itemWindow();
    unreadOnly();
    order();
    setSignalNotice(undefined);
  });

  const setSignal = (item: Item, value: -1 | 0 | 1) => {
    const patch = feedbackPatch(item, "signal", value, mode() === "archive");
    if (!patch) return;
    const previous = item.signal;
    const effective = patch.signal;
    const noticeID = ++signalNoticeID;
    setSignalNotice(
      nextSignalNotice(signalCount(), noticeID, item.item_id, effective),
    );
    setSignalCount((count) => count + 1);
    replaceItem(item.item_id, { signal: effective });
    api.signal(item.item_id, value).catch((caught) => {
      replaceItem(item.item_id, { signal: previous });
      setSignalNotice((notice) =>
        notice?.id === noticeID ? undefined : notice,
      );
      handleError(caught);
    });
  };
  // The Signal hint shows on the live grid only.
  const hintPlace = () =>
    view() === "grid" && mode() !== "archive" && !readerID() && !searchActive();
  const hintTimedOut = createSignalHintTimeout(signalNotice);
  const undoSignalNotice = (notice: SignalNotice) => {
    const item =
      items().find((candidate) => candidate.item_id === notice.itemID) ??
      stories()
        .flatMap((story) => story.items)
        .find((candidate) => candidate.item_id === notice.itemID);
    if (item) setSignal(item, 0);
  };

  // The Kept count the server reports, less a held Unkeep it hasn't heard of.
  const acceptKeptCount = (count: number) => {
    const shown = Math.max(0, count - (unkeeps.held() ? 1 : 0));
    setHeartCount(shown);
    setProfile((current) =>
      current ? { ...current, heart_count: shown } : current,
    );
  };

  // Keep, and Unkeep outside the Archive, which a Keep can reverse.
  const performHeart = async (item: Item) => {
    if (heartsInFlight.has(item.item_id)) return;
    heartsInFlight.add(item.item_id);
    const previous = item.hearted;
    const next = !previous;
    replaceItem(
      item.item_id,
      feedbackPatch(item, next ? "keep" : "unkeep") ?? {},
    );
    try {
      const result = await api.heart(item.item_id, next);
      acceptKeptCount(result.heart_count);
    } catch (caught) {
      replaceItem(item.item_id, { hearted: previous, signal: item.signal });
      // A lapse that loses a Keep says so on the sign-in screen (#207).
      if (caught instanceof UnauthorizedError)
        props.signOut(next ? "lapsed-keep" : "lapsed");
      else
        toasts.show(
          "error",
          next ? "Couldn’t keep this item" : "Couldn’t remove this item",
        );
    } finally {
      heartsInFlight.delete(item.item_id);
    }
  };

  // Takes an Unkept Item out of the Archive grid, the Cursor moving to the
  // cell that takes its place, and says where it stood.
  const leaveArchiveGrid = (itemID: string): ArchivePlace | undefined => {
    if (mode() !== "archive") return undefined;
    const gridIndex = gridIDs().indexOf(itemID);
    const itemIndex = items().findIndex(
      (candidate) => candidate.item_id === itemID,
    );
    if (gridIndex < 0 && itemIndex < 0) return undefined;
    const remainingIDs = gridIDs().filter((id) => id !== itemID);
    setItems((current) =>
      current.filter((candidate) => candidate.item_id !== itemID),
    );
    setGridIDs(remainingIDs);
    setLayoutVersion((value) => value + 1);
    if (focusedID() === itemID) {
      setFocusedID(
        remainingIDs[Math.min(gridIndex, remainingIDs.length - 1)] ?? "",
      );
      if (keyboard().owner === "grid")
        setCursorFocusVersion((value) => value + 1);
    }
    return { version: session.version, gridIndex, itemIndex };
  };

  // Puts an Item back where it stood in the Archive grid, unless the grid has
  // reloaded since; `focus` puts the Cursor and focus on it.
  const returnToArchiveGrid = (
    item: Item,
    place: ArchivePlace | undefined,
    focus: boolean,
  ) => {
    if (!place || place.version !== session.version || mode() !== "archive")
      return false;
    const id = item.item_id;
    setItems((current) =>
      current.some((candidate) => candidate.item_id === id)
        ? current
        : insertAt(current, place.itemIndex, item),
    );
    setGridIDs((current) =>
      current.includes(id) ? current : insertAt(current, place.gridIndex, id),
    );
    setLayoutVersion((value) => value + 1);
    if (focus) {
      setFocusedID(id);
      setCursorFocusVersion((value) => value + 1);
    }
    return true;
  };

  const sendUnkeep = async (
    { item, place }: HeldUnkeep,
    keepalive: boolean,
  ) => {
    heartsInFlight.add(item.item_id);
    try {
      const result = await api.heart(item.item_id, false, keepalive);
      if (disposed) return;
      acceptKeptCount(result.heart_count);
      // A grid that reloaded while it was sent may list the Item again.
      leaveArchiveGrid(item.item_id);
      setSearchResponse((current) =>
        current ? removeSearchItem(current, item.item_id) : current,
      );
      setSimilarItems((current) =>
        current.filter((candidate) => candidate.item_id !== item.item_id),
      );
    } catch (caught) {
      if (disposed) return;
      replaceItem(item.item_id, { hearted: true, signal: item.signal });
      setHeartCount((count) => count + 1);
      returnToArchiveGrid(item, place, false);
      if (caught instanceof UnauthorizedError) props.signOut("lapsed");
      else toasts.show("error", `Couldn't Unkeep ${item.title}`);
    } finally {
      heartsInFlight.delete(item.item_id);
    }
  };
  const unkeeps = createUnkeepHold<HeldUnkeep>(sendUnkeep);

  // Unkeep from the Archive, or of an Item it holds, is optimistic, and its
  // request waits for the Undo to end (#141). The latest of a clear or an
  // Unkeep holds the one Undo, so a clear's becomes final.
  const holdUnkeep = (item: Item) => {
    discardFinishUndo();
    discardScopeUndo();
    replaceItem(item.item_id, feedbackPatch(item, "unkeep") ?? {});
    setHeartCount((count) => Math.max(0, count - 1));
    unkeeps.hold({
      item,
      expires: pastLiveWindow(item, Date.now()),
      place: leaveArchiveGrid(item.item_id),
    });
  };

  // Cancels the held Unkeep: the Item is Kept again, back in its place in the
  // Archive with the Cursor and focus on it.
  const undoUnkeep = () => {
    const held = unkeeps.undo();
    if (!held) return false;
    const { item } = held;
    const focusInToast = document.activeElement?.closest(".finish-undo-toast");
    replaceItem(item.item_id, { hearted: true, signal: item.signal });
    setHeartCount((count) => count + 1);
    const grid = keyboard().owner === "grid";
    const restored = returnToArchiveGrid(item, held.place, grid);
    if (!(restored && grid) && focusInToast) returnFocusToKeys();
    return true;
  };

  // u, Ctrl+Z and the toast's Undo undo what the Undo toast shows; with no
  // toast, u undoes the live grid's last read batch.
  const undoLatest = () => {
    if (undoUnkeep() || undoScope()) return;
    if (mode() === "live") undoLast();
  };

  const toggleHeart = (item: Item) => {
    // Keeping the Item whose Unkeep is held is its Undo.
    if (unkeeps.held()?.item.item_id === item.item_id) {
      undoUnkeep();
      return;
    }
    if (item.hearted && (mode() === "archive" || item.archived === true)) {
      holdUnkeep(item);
      return;
    }
    void performHeart(item);
  };

  // A Search or Similar answer that arrives while an Unkeep is held still has
  // its Item Kept; it shows as not Kept until the Undo ends.
  const withHeldUnkeep = (list: Item[]) => {
    const held = unkeeps.held()?.item;
    if (!held) return list;
    const patch = feedbackPatch(held, "unkeep");
    return list.map((item) =>
      item.item_id === held.item_id ? { ...item, ...patch } : item,
    );
  };

  // Those who leave send what they Unkept, then sign out.
  const signOut = () => {
    void unkeeps.release().finally(() => props.signOut("requested"));
  };

  const queueEvent = (itemID: string, event: BehaviourEvent) => {
    const current = pendingEvents.get(itemID) ?? {};
    pendingEvents.set(itemID, mergeBehaviourEvent(current, event));
    window.clearTimeout(eventTimer);
    eventTimer = window.setTimeout(() => void flushPending(), 5_000);
  };

  const flushEvents = (keepalive = false) => {
    const events = [...pendingEvents.entries()];
    pendingEvents.clear();
    return Promise.all(
      events.map(([itemID, event]) => api.behaviour(itemID, event, keepalive)),
    ).catch(handleError);
  };

  const flushPending = (keepalive = false) => {
    window.clearTimeout(eventTimer);
    eventTimer = undefined;
    return Promise.all([flushRead(keepalive), flushEvents(keepalive)]);
  };

  const [videoPlayback, setVideoPlayback] = createSignal<{
    itemID: string;
    seconds: number;
    dwellMS?: number;
  }>();
  const dock = createVideoDock();
  // Search kept open for focus in the Docked player closes as that player
  // goes, by its Close or by leaving the Dock, since focus then falls to the
  // page with no event to tell (#212).
  createEffect(() => {
    if (searchBesidePlayer() && !(dock.current() && dock.mode() === "dock")) {
      setSearchBesidePlayer(false);
      setSearchFocused(false);
    }
  });
  dock.setReporter((itemID, dwellMS) =>
    queueEvent(itemID, { dwell_ms: dwellMS }),
  );
  // A reader opening the Peeked or Docked Item resumes its video there.
  const resumeVideo = (itemID: string) => {
    const handoff = dock.take(itemID);
    setVideoPlayback(handoff && { itemID, ...handoff });
  };
  const markOpened = (
    item: Item,
    {
      archive = item.archived === true,
      flip = false,
    }: { archive?: boolean; flip?: boolean } = {},
  ) => {
    resumeVideo(item.item_id);
    openReaderHistory({ flip });
    setReaderItem(item);
    recordOpened(item, archive);
    setReaderArchive(archive);
    setReaderID(item.item_id);
  };

  const markStoryOpened = (story: Story) => {
    const lead = story.items[0];
    if (!lead) return;
    resumeVideo(lead.item_id);
    openReaderHistory();
    setReaderItem({ ...lead, read: true });
    setReaderArchive(false);
    setReaderID(lead.item_id);
    readState.openStory(story);
  };

  const openExternalItem = (item: Item) => {
    recordOpened(item);
    if (!item.archived) queueEvent(item.item_id, { clicked_through: true });
  };

  const recordClickThrough = (item: Item) => {
    if (!item.archived) queueEvent(item.item_id, { clicked_through: true });
  };

  // Where a new video Peek grows from: the cell it was Peeked from (#135).
  let videoOrigin: HTMLElement | undefined;
  const peekVideo = (item: Item, origin: HTMLElement | undefined) => {
    videoOrigin = origin;
    if (dock.peek(item)) recordClickThrough(item);
  };

  // Peeks and the reader live over the grid, so Settings & Feeds steps aside
  // first. Leaving switches the view at once; any reload finishes behind.
  const leaveFeedsForVideo = () => {
    if (view() === "feeds") void closeFeedsAndSettings();
  };

  const flipToReader = (item: Item) => markOpened(item, { flip: true });

  const flipVideo = (item: Item) => {
    leaveFeedsForVideo();
    flipToReader(item);
  };

  // Docking is spoken; Expand and Close say nothing more, since focus moving
  // tells the user (#218).
  const dockedNotice = createMemo(() => {
    const video = dock.current();
    return video && dock.mode() === "dock"
      ? `Docked: ${video.item.title}`
      : undefined;
  });

  const expandDock = () => {
    const video = dock.current();
    if (!video) return;
    leaveFeedsForVideo();
    const readerOpen = !!readerID() && !readerClosing();
    if (expandTarget(video, readerOpen) === "peek") dock.expandToPeek();
    else markOpened(video.item, { archive: video.archive });
  };

  // When the Dock or a notice goes and takes focus with it, focus returns to
  // where the keys act: the open reader, else the Cursor's cell (#134), or
  // the Overlay the Dock sat beside, Search or Settings & Feeds (#221).
  const returnFocusToKeys = () => {
    const owner = keyboard().owner;
    if (owner === "reader") setReaderFocusVersion((value) => value + 1);
    else if (owner === "grid") setCursorFocusVersion((value) => value + 1);
    else if (owner === "search") searchInput?.focus({ preventScroll: true });
    else if (owner === "feeds") setFeedsFocusVersion((value) => value + 1);
  };

  // The Docked player hands the keys back as the pointer leaves it; beside
  // an Overlay, that Overlay takes them again (#221).
  const returnFocusToOverlay = () => {
    const owner = keyboard().owner;
    if (owner === "search" || owner === "feeds") returnFocusToKeys();
  };

  // Overlays cover the Dock, except those that act as pages beside it; so
  // does the phone's More sheet, which is not an Overlay (#221).
  const dockCovered = () =>
    (headerMenu() === "overflow" && phoneViewport()) ||
    keyboard().overlays.some(
      (overlay) =>
        overlay !== "reader" &&
        overlay !== "search" &&
        overlay !== "feeds" &&
        !(overlay === "lightbox" && dock.mode() === "peek"),
    );

  // Open and not covering it, an Overlay sits beside the Dock: the reader
  // is not an Overlay (GLOSSARY).
  const dockBesideOverlay = () =>
    keyboard().overlays.some((overlay) => overlay !== "reader");

  const openOriginal = (item: Item) => {
    if (!item.archived) queueEvent(item.item_id, { clicked_through: true });
    window.open(item.url, "_blank", "noopener,noreferrer");
  };

  const selectWindow = async (next: ItemWindow) => {
    if (mode() === "archive" || next === itemWindow()) return;
    await flushRead();
    setItemWindow(next);
    void reload();
  };

  const setUnreadOnlyState = async (next: boolean) => {
    if (mode() === "archive" || next === unreadOnly()) return;
    await flushRead();
    setUnreadOnly(next);
    void reload();
  };
  const toggleUnread = () => setUnreadOnlyState(!unreadOnly());

  const selectOrder = async (next: Order) => {
    if (mode() === "archive" || feedScoped() || next === order()) return;
    await flushRead();
    setOrder(next);
    closeReader();
    setProfile((current) =>
      current ? { ...current, order_pref: next } : current,
    );
    api.patchMe({ order_pref: next }).catch(handleError);
    await reload(next);
  };

  const toggleOrder = () =>
    selectOrder(order() === "chrono" ? "interest" : "chrono");

  // A Scope change by key whose control goes with it (the chip's ×, a picker
  // choice, a Tag strip chip) leaves focus on the Scope control as it now
  // stands: the chip's body when scoped, else the Scope trigger, which below
  // 860px is the Tag strip's `#` (#193).
  const scopeControl = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        ".app-header :is(.tag-chip-body, .tag-trigger), .tag-strip__chip--hash",
      ),
    ].find(laidOut);
  // Notes, as a change by key begins and before any await, whether focus is
  // on a control the change can take with it: the header's (its picker and
  // More included), the Tag strip's, or the Undo that brings a Scope back.
  // Returns the settle to call once the change has rendered; with focus
  // anywhere else, such as on a grid cell whose reload takes it, the settle
  // does nothing. It waits a microtask, which runs after the header's fit has
  // refit the row the change rendered (the change's first mutation queued the
  // fit's MutationObserver ahead of it). If the noted control went with the
  // change, removed or hidden by the fit, and focus fell to the page, focus
  // moves to `target`'s control, or, when the fit has hidden that one too, to
  // a control that never leaves the row: the Scope control, else Search.
  const noteFocus = (target: () => HTMLElement | null | undefined) => {
    const had =
      inputModality.last() === "keyboard" ? document.activeElement : null;
    if (
      !(had instanceof HTMLElement) ||
      !had.closest(".app-header, .tag-strip, .finish-undo-toast")
    )
      return () => {};
    return () =>
      queueMicrotask(() => {
        if (laidOut(had)) return;
        const now = document.activeElement;
        if (now && now !== document.body && now !== had) return;
        const control = [
          target(),
          scopeControl(),
          document.querySelector<HTMLElement>(
            ".app-header .search-slot :is(input, button)",
          ),
        ].find(laidOut);
        if (control?.closest(".tag-strip")) setScopeCollapse(expandToolbar);
        control?.focus();
      });
  };

  // Reloads the grid in `nextScope`. A Scope dropped by the user, by any
  // route, offers its Undo once the grid has reloaded without it, unless
  // another reload began meanwhile; a lapse sets the Scope by itself and
  // offers none (#193).
  const reloadScope = async (dropped: GridScope, nextScope: GridScope) => {
    const reloaded = reload(order(), unreadOnly(), mode(), nextScope);
    const started = reloads;
    await reloaded;
    if (!dropped || started !== reloads) return;
    setScopeUndo({ dropped });
    scopeUndoCountdown.start(UNDO_MS);
  };

  // Brings a dropped Scope back and saves it to the profile again. The toast
  // goes at once; the Scope's reload, which ends the Undo, follows.
  const undoScope = () => {
    const offer = scopeUndo();
    if (!offer) return false;
    // Applied first, so focus on the toast's Undo is noted before it goes.
    void applyScope(offer.dropped);
    discardScopeUndo();
    return true;
  };

  // Sets `nextScope` and saves `saved`, its Tag or Feed preference; a Scope
  // set clears the other preference in the profile held here, as the server
  // does.
  const changeScope = async (
    nextScope: GridScope,
    saved: { tag_pref: string } | { feed_pref: string },
  ) => {
    const settleFocus = noteFocus(scopeControl);
    if (sameGridScope(scope(), nextScope)) {
      // The picker closes after its choice, within this task, so the settle's
      // microtask finds it gone.
      settleFocus();
      return;
    }
    await flushRead();
    const dropped = nextScope ? null : scope();
    setScope(nextScope);
    settleFocus();
    closeReader();
    setProfile((current) =>
      current
        ? {
            ...current,
            ...(nextScope ? { tag_pref: "", feed_pref: "" } : {}),
            ...saved,
          }
        : current,
    );
    api.patchMe(saved).catch(handleError);
    await reloadScope(dropped, nextScope);
  };

  const applyTag = (tag: string) =>
    changeScope(tag ? { kind: "tag", value: tag } : null, { tag_pref: tag });

  const applyFeed = (feedID: string) =>
    changeScope(feedID ? { kind: "feed", value: feedID } : null, {
      feed_pref: feedID,
    });

  const applyScope = (nextScope: GridScope) => {
    if (nextScope?.kind === "tag") return applyTag(nextScope.value);
    if (nextScope?.kind === "feed") return applyFeed(nextScope.value);
    return scope()?.kind === "feed" ? applyFeed("") : applyTag("");
  };

  const refreshFeedFilters = async () => {
    try {
      const [latest] = await Promise.all([api.feeds(), unreadCounts.refresh()]);
      setFeedFilters(latest);
      lapseStaleScope(latest);
    } catch (caught) {
      handleError(caught);
    }
  };

  const noteFeedsChanged = () => {
    feedsGridDirty = true;
    const refresh = refreshFeedFilters();
    feedFilterRefresh = refresh;
    void refresh.finally(() => {
      if (feedFilterRefresh === refresh) feedFilterRefresh = undefined;
    });
  };

  const backToTop = async () => {
    const wasFeeds = view() === "feeds";
    const wasArchive = mode() === "archive";
    setHeaderMenu();
    closeKeys();
    closeSimilar(true);
    closeReader();
    setReaderArchive(false);
    clearSearch();
    setMode("live");
    if (wasFeeds) closeOverlay("feeds");
    setView("grid");
    setScrollTarget(0);
    setScrollTopVersion((value) => value + 1);
    if (wasFeeds) await refreshFeedFilters();
    if (wasFeeds || wasArchive)
      await reload(order(), unreadOnly(), "live", scope());
  };

  const openFeedsAndSettings = (focusSearch = false) => {
    setFocusFeedSearch(focusSearch);
    clearGo();
    setHeaderMenu();
    closeKeys();
    closeSimilar(true);
    closeReader();
    clearSearch();
    if (view() !== "feeds")
      pushOverlay("feeds", () => void leaveFeedsAndSettings());
    setView("feeds");
  };

  const leaveFeedsAndSettings = async () => {
    clearGo();
    closeKeys();
    setView("grid");
    unreadCounts.refreshIfStale();
    if (!feedsGridDirty) return;
    feedsGridDirty = false;
    await feedFilterRefresh;
    await reload(order(), unreadOnly(), mode(), scope());
  };

  const closeFeedsAndSettings = async () => {
    if (view() === "feeds") closeOverlay("feeds");
    await leaveFeedsAndSettings();
  };

  // An Archive mode change by key hands focus to the control that takes the
  // slot of the one it removed (#193). Leaving, that is the filter summary
  // below 860px, from 860px the order group's Tab stop, else the Window
  // group's while a Feed Scope locks the order; entering, the Archive
  // control's × in the same slot, or `entered` where the change took another
  // control, as it can More. The settle falls back as `noteFocus` says when
  // the fit has hidden that control, as an open Search does the segments from
  // 860px.
  const archiveSlot = () =>
    document.querySelector<HTMLElement>(
      compactDisplayControls()
        ? ".app-header .header-filter-summary"
        : ".app-header .header-display-controls .segmented__item[tabindex='0']:not(:disabled)",
    );
  // The target reads the mode as the settle runs, after the change.
  const noteModeFocus = (entered?: () => HTMLElement | null) =>
    noteFocus(() =>
      mode() === "live"
        ? archiveSlot()
        : (entered?.() ??
          document.querySelector<HTMLElement>(
            ".app-header .archive-chip__close",
          )),
    );

  // Goes to `wanted`, or toggles the mode without it. The mode it changes
  // from is read once the pending Reads have flushed, so a second press
  // during a slow flush builds on the first: Shift+A twice enters and leaves,
  // g → r twice stays in.
  const toggleArchive = async (
    entered?: () => HTMLElement | null,
    wanted?: "archive",
  ) => {
    const settleFocus = noteModeFocus(entered);
    await flushRead();
    const next = wanted ?? (mode() === "live" ? "archive" : "live");
    if (next === mode()) return;
    setMode(next);
    settleFocus();
    if (view() === "feeds") closeOverlay("feeds");
    setView("grid");
    closeReader();
    await reload(order(), unreadOnly(), next);
  };

  const navigateByKey = async (command: GoCommand) => {
    if (command === "settings") {
      if (view() === "feeds") await closeFeedsAndSettings();
      else openFeedsAndSettings(true);
      return;
    }
    if (view() === "feeds") await closeFeedsAndSettings();
    if (command === "archive") {
      await toggleArchive(undefined, "archive");
      return;
    }
    // From the Archive, a Window or Unread command leaves it. Whether it is in
    // the Archive is read once the pending Reads have flushed, so a command
    // pressed during another key's slow flush builds on that key's change.
    const settleFocus = noteModeFocus();
    await flushRead();
    if (mode() === "archive") {
      if (command === "unread") setUnreadOnly(!unreadOnly());
      else setItemWindow(command);
      setMode("live");
      settleFocus();
      await reload();
      return;
    }
    if (command === "unread") await toggleUnread();
    else await selectWindow(command);
  };

  const changeCharacterShortcuts = (enabled: boolean) => {
    clearGo();
    setCharacterShortcuts(enabled);
    try {
      localStorage.setItem("sema:character-shortcuts", enabled ? "on" : "off");
    } catch {
      /* The preference still applies for this session. */
    }
  };

  // Opens an Item as its grid cell does: a Story's Lead opens the Story,
  // marking every Member Read; any other Item, a Headline included, marks
  // only itself (GLOSSARY: Lead).
  const openAsOnGrid = (item: Item) => {
    const story = gridStoryOf(item.item_id);
    if (story?.items[0]?.item_id === item.item_id) markStoryOpened(story);
    else markOpened(item);
  };

  const moveReader = (delta: -1 | 1) => {
    const place = readerGridPlace();
    const next = delta < 0 ? place.previous : place.next;
    if (next) openAsOnGrid(next.item);
  };

  const gridModel = createMemo(() =>
    createGridModel({
      // Shown at a count of 0 too, so the "N new" pill keeps its row (#112).
      scopeCell: !compactDisplayControls() ? scopeCell() : undefined,
      scope: scope(),
      scopeTitle: scopeCell()?.title,
      itemWindow: itemWindow(),
      clearedCount: finishUndo()?.count,
      items: gridItems(),
      entries: frontPageEntries(),
      stories: gridStories(),
      expandedStoryIDs: expandedStoryIDs(),
      hasMore: cursor() !== "",
      archive: mode() === "archive",
      unreadOnly: unreadOnly(),
      order: gridOrder(),
    }),
  );

  // The Archive names itself in the live-only controls' slot, bone like the
  // Scope chip; its × returns to the live grid and keeps the Scope (#104).
  // In the filter summary's slot, below 860px, it leads with the Archive's
  // icon, so its word can yield to the Scope's name the way the summary's
  // words do, and its × carries no Tooltip; in the segments' slot it does.
  const archiveControl = (slot: "segments" | "summary") => {
    const close = (
      <button
        type="button"
        class="archive-chip__close"
        aria-label="Leave the Archive"
        onClick={() => void toggleArchive()}
      >
        <Icon name="close" size={13} />
      </button>
    );
    return (
      <div class="archive-chip" role="group" aria-label="Archive">
        {slot === "summary" && <Icon name="archive" size={15} />}
        <span class="archive-chip__label">Archive</span>
        {slot === "summary" ? (
          close
        ) : (
          <Tooltip
            name="Leave the Archive"
            shortcut="Shift+A"
            disabled={headerTooltipDisabled()}
          >
            {close}
          </Tooltip>
        )}
      </div>
    );
  };

  // What More holds: below 431px Archive, the theme toggle and Feeds &
  // settings, which that header never shows, in the order its sheet has
  // always listed them (#111); wider, only what the header's fit moved into
  // it, in the order it moved, so More shows only once something has (#192).
  const moreRows = createMemo<readonly MoreControl[]>(() =>
    phoneHeader() ? smallPhoneMoreRows : headerFit().moved,
  );
  createEffect(() => {
    if (moreRows().length === 0) setHeaderMenu();
  });
  // Each row of More: what it shows, its keys from 724px under a fine
  // pointer, and for Archive, whether it is on.
  const moreRow = (row: MoreControl): MoreRow => {
    const preference = props.theme.preference();
    const rows: Record<MoreControl, MoreRow> = {
      theme: {
        icon: themeToggleIcon(preference),
        name: `Theme: ${preference}`,
        label: themeToggleLabel(preference),
      },
      archive: {
        icon: "archive",
        name: "Archive",
        keys: "g → r · Shift+A",
        shortcut: "Shift+A",
        checked: mode() === "archive",
      },
      settings: { icon: "settings", name: "Feeds & settings", keys: "g → s" },
    };
    return rows[row];
  };
  // More goes with a choice of Archive or Feeds & settings. One made by key
  // hands focus back to More, as Escape does, and to the Archive control in
  // the row if the change empties More, as the fit applies and not after the
  // Archive's reload (#193).
  const runMoreRow = (row: MoreControl) => {
    if (row === "theme") return props.theme.cyclePreference();
    setHeaderMenu();
    if (inputModality.last() === "keyboard")
      moreButton?.focus({ preventScroll: true });
    if (row === "settings") return openFeedsAndSettings();
    return toggleArchive(() =>
      document.querySelector<HTMLElement>(".app-header .archive-toggle"),
    );
  };
  // Below 724px More is the action sheet, its rows as they were (#111).
  const moreSheetRow = (row: MoreControl) => (
    <button
      type="button"
      classList={{ selected: moreRow(row).checked === true }}
      aria-pressed={moreRow(row).checked}
      aria-label={moreRow(row).label}
      onClick={() => void runMoreRow(row)}
    >
      <Icon name={moreRow(row).icon} size={18} />
      <span>{moreRow(row).name}</span>
    </button>
  );
  // From 724px a row shows its keys as a Tooltip does, under a fine pointer.
  const moreMenuRow = (row: MoreControl) => {
    const content = (
      <>
        <Icon name={moreRow(row).icon} size={16} />
        <span>{moreRow(row).name}</span>
        <Show when={moreRow(row).keys}>{(keys) => <kbd>{keys()}</kbd>}</Show>
      </>
    );
    const label = () => moreRow(row).label ?? moreRow(row).name;
    return moreRow(row).checked === undefined ? (
      <button
        type="button"
        role="menuitem"
        aria-label={label()}
        onClick={() => void runMoreRow(row)}
      >
        {content}
      </button>
    ) : (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={moreRow(row).checked}
        aria-label={label()}
        aria-keyshortcuts={moreRow(row).shortcut}
        onClick={() => void runMoreRow(row)}
      >
        {content}
      </button>
    );
  };

  // The Scope picker leads the header row below 860px, beside the Tag strip,
  // and trails it with the icons from 860px.
  const scopePicker = (place: "leading" | "trailing") => (
    <TagFilter
      feeds={feedFilters()}
      itemCounts={unreadCounts.feedCounts()}
      unreadOnly={unreadOnly()}
      value={scope()}
      scopeCount={scopeCell()?.count}
      active={
        !headerMenu() &&
        ["grid", "search", "transient"].includes(keyboard().owner)
      }
      openRequest={tagOpenRequest()}
      chipTooltips={place === "trailing"}
      hideTrigger={place === "leading" && compactControls()}
      tooltipDisabled={headerTooltipDisabled()}
      onOpenChange={(open) => {
        setTagFilterOpen(open);
        if (open && mode() === "live") void unreadCounts.refresh();
      }}
      onChange={(nextScope) => void applyScope(nextScope)}
    />
  );

  return (
    <>
      <Show
        when={view() === "grid"}
        fallback={
          <>
            <Feeds
              api={api}
              itemCounts={unreadCounts.feedsScreenCounts()}
              onRefreshCounts={unreadCounts.refresh}
              focusSearch={focusFeedSearch()}
              focusKey={feedsFocusVersion()}
              heartCount={heartCount()}
              onBack={() => void closeFeedsAndSettings()}
              onKeys={openKeys}
              characterShortcuts={characterShortcuts()}
              onCharacterShortcuts={changeCharacterShortcuts}
              onSignOut={signOut}
              onFeedsChanged={noteFeedsChanged}
              onSendLabel={setSendLabel}
              onToast={toasts.show}
              mayAnimate={inputModality.movesOccasionalSurface}
              onRemovalUndo={setFeedUndo}
            />
            <NoticeStack mayAnimate={inputModality.movesOccasionalSurface}>
              <NoticeAnnouncement text={dockedNotice()} />
              <ToastMember toasts={toasts} onDismiss={dismissToast} />
              <NoticeMember
                name="undo"
                value={feedUndo()}
                announce={(offer) => feedRemovedText(offer.count)}
              >
                {(offer) => <FeedUndoToast offer={offer()} />}
              </NoticeMember>
            </NoticeStack>
            <Show when={keysOpen()}>
              <KeyboardMap
                onClose={closeKeys}
                characterShortcuts={characterShortcuts()}
                onCharacterShortcuts={changeCharacterShortcuts}
              />
            </Show>
          </>
        }
      >
        <main
          ref={appShell}
          class="app-shell"
          classList={{
            searching: searchActive(),
            "search-focused": searchFocused(),
            "search-open": searchOpen(),
            "search-in-place": !searchMoves(),
            "tag-filter-open": tagFilterOpen(),
          }}
        >
          <AppHeader
            ref={setGridHeader}
            view="grid"
            onHome={() => void backToTop()}
            tooltipDisabled={headerTooltipDisabled()}
          >
            <Show
              when={mode() === "live"}
              fallback={
                <Show when={!compactDisplayControls()}>
                  <div class="header-display-controls">
                    {archiveControl("segments")}
                  </div>
                </Show>
              }
            >
              <span class="sr-only" aria-live="polite">
                {scopeSummary(itemWindow(), unreadOnly())}
              </span>
              <div class="header-display-controls">
                <div class="header-segments">
                  {/* A Feed Scope locks the order to Latest: only Front Page
                      is disabled, so Latest keeps its active look, and the
                      group keeps no Tab stop (#100, #197). */}
                  <span id="order-lock-reason" class="sr-only">
                    {orderLockReason}
                  </span>
                  <div
                    class="segmented segmented-control"
                    role="radiogroup"
                    aria-label="Item order"
                    onFocusOut={orderSegments.onFocusOut}
                    onKeyDown={orderSegments.onKeyDown}
                  >
                    <button
                      type="button"
                      class="segmented__item has-tooltip"
                      classList={{ active: gridOrder() === "interest" }}
                      role="radio"
                      aria-checked={gridOrder() === "interest"}
                      aria-label="Front Page"
                      aria-describedby={
                        feedScoped() ? "order-lock-reason" : undefined
                      }
                      tabIndex={
                        feedScoped() ? -1 : orderSegments.tabIndex("interest")
                      }
                      disabled={feedScoped()}
                      onFocus={() => orderSegments.onFocus("interest")}
                      onClick={() => void selectOrder("interest")}
                    >
                      <span>Front Page</span>
                      <Show when={!headerTooltipDisabled()}>
                        <TooltipBubble
                          name={feedScoped() ? orderLockReason : "Front Page"}
                          shortcut={feedScoped() ? undefined : "t"}
                          visualOnly
                        />
                      </Show>
                    </button>
                    <button
                      type="button"
                      class="segmented__item has-tooltip"
                      classList={{ active: gridOrder() === "chrono" }}
                      role="radio"
                      aria-checked={gridOrder() === "chrono"}
                      aria-label="Latest"
                      tabIndex={
                        feedScoped() ? -1 : orderSegments.tabIndex("chrono")
                      }
                      onFocus={() => orderSegments.onFocus("chrono")}
                      onClick={() => void selectOrder("chrono")}
                    >
                      <span>Latest</span>
                      <Show when={!headerTooltipDisabled()}>
                        <TooltipBubble
                          name="Latest"
                          shortcut={feedScoped() ? undefined : "t"}
                          visualOnly
                        />
                      </Show>
                    </button>
                  </div>
                  <div
                    class="segmented segmented-control"
                    role="radiogroup"
                    aria-label="Window"
                    onFocusOut={windowSegments.onFocusOut}
                    onKeyDown={windowSegments.onKeyDown}
                  >
                    <For each={ITEM_WINDOWS}>
                      {(option) => (
                        <button
                          type="button"
                          class="segmented__item has-tooltip"
                          classList={{ active: itemWindow() === option.value }}
                          role="radio"
                          aria-checked={itemWindow() === option.value}
                          aria-label={option.label}
                          tabIndex={windowSegments.tabIndex(option.value)}
                          onFocus={() => windowSegments.onFocus(option.value)}
                          onClick={() => void selectWindow(option.value)}
                        >
                          <span>{option.label}</span>
                          <Show when={!headerTooltipDisabled()}>
                            <TooltipBubble
                              name={option.label}
                              shortcut={scopeShortcuts[option.value]}
                              visualOnly
                            />
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>
                  <Tooltip
                    name="Unread"
                    shortcut={`${scopeShortcuts.unread} · a`}
                    disabled={headerTooltipDisabled()}
                  >
                    <button
                      type="button"
                      class="chrome-btn"
                      classList={{ "chrome-btn--on": unreadOnly() }}
                      role="switch"
                      aria-checked={unreadOnly()}
                      onClick={() => void toggleUnread()}
                    >
                      <Show when={unreadOnly()}>
                        <Icon name="check" />
                      </Show>
                      Unread
                    </button>
                  </Tooltip>
                </div>
              </div>
            </Show>

            <Show when={compactDisplayControls()}>
              {scopePicker("leading")}
            </Show>
            <div class="header-spacer" />
            <div class="chrome-group chrome-group--icons header-tools">
              <Show when={!compactDisplayControls()}>
                {scopePicker("trailing")}
              </Show>
              <Show when={compactDisplayControls() && mode() === "archive"}>
                {archiveControl("summary")}
              </Show>
              <Show when={compactControls()}>
                <button
                  type="button"
                  class="chrome-btn filter-button header-filter-summary"
                  aria-haspopup="dialog"
                  aria-label={filterSummaryDescription(
                    gridOrder(),
                    itemWindow(),
                    unreadOnly(),
                    scopeCell()?.count,
                  )}
                  onClick={openFilter}
                >
                  <Icon name="filter" size={15} />
                  <Show
                    when={filterSummaryLabel(
                      gridOrder(),
                      itemWindow(),
                      unreadOnly(),
                      feedScoped(),
                    )}
                  >
                    {(label) => (
                      <span
                        class="header-filter-summary__label"
                        ref={(element) =>
                          onCleanup(
                            watchHiddenDeparture(element, setDepartureHidden),
                          )
                        }
                      >
                        {label()}
                      </span>
                    )}
                  </Show>
                  <Show when={scopeCell()?.count !== undefined}>
                    <span class="scope-count">
                      {scopeCell()?.count?.toLocaleString("en-US")}
                    </span>
                  </Show>
                  <Show when={!scope()}>
                    <Icon name="chevron-down" size={13} />
                  </Show>
                  <Show when={departureHidden()}>
                    <i class="header-filter-summary__mark" aria-hidden="true" />
                  </Show>
                </button>
              </Show>
              <div class="search-slot" classList={{ open: searchOpen() }}>
                <Show
                  when={searchOpen()}
                  fallback={
                    <Tooltip
                      name="Search"
                      shortcut="/"
                      disabled={headerTooltipDisabled()}
                    >
                      <button
                        type="button"
                        class="chrome-icon header-icon-button search-trigger"
                        aria-label="Search"
                        onClick={focusSearch}
                      >
                        <Icon name="search" size={18} />
                      </button>
                    </Tooltip>
                  }
                >
                  <label
                    class="search-field"
                    classList={{
                      focused: searchFocused(),
                      typing: searchQuery().length > 0,
                    }}
                  >
                    <Show
                      when={!searchRequest.loading()}
                      fallback={<i class="search-ring" />}
                    >
                      <Icon name="search" size={14} />
                    </Show>
                    <input
                      ref={searchInput}
                      type="search"
                      value={searchQuery()}
                      placeholder="Search or describe a topic"
                      aria-label="Search live and Kept Items"
                      onFocus={() => {
                        setSearchBesidePlayer(false);
                        setSearchFocused(true);
                      }}
                      onBlur={settleSearchBlur}
                      onInput={(event) =>
                        setSearchQuery(event.currentTarget.value)
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          leaveSearch();
                        }
                      }}
                    />
                    <Show when={searchQuery()} fallback={<kbd>esc</kbd>}>
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={clearSearch}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </Show>
                  </label>
                </Show>
              </div>
              <Tooltip
                name="Archive"
                shortcut="g → r · Shift+A"
                disabled={headerTooltipDisabled()}
              >
                <button
                  type="button"
                  class="chrome-icon header-icon-button archive-toggle"
                  classList={{ active: mode() === "archive" }}
                  aria-pressed={mode() === "archive"}
                  aria-label="Archive"
                  onClick={() => void toggleArchive()}
                >
                  <Icon name="archive" size={18} />
                </button>
              </Tooltip>
            </div>
            <span
              class="chrome-divider header-tools-divider"
              aria-hidden="true"
            />
            <ThemeToggle
              theme={props.theme}
              tooltipDisabled={headerTooltipDisabled()}
            />
            <Tooltip
              name="Feeds & settings"
              shortcut="g → s"
              disabled={headerTooltipDisabled()}
              align="end"
            >
              <button
                type="button"
                class="chrome-icon header-icon-button settings-trigger"
                aria-label="Feeds & settings"
                onClick={() => openFeedsAndSettings()}
              >
                <Icon name="settings" size={18} />
              </button>
            </Tooltip>
            <button
              ref={moreButton}
              type="button"
              class="chrome-icon header-icon-button grid-overflow-trigger"
              classList={{ "is-hidden": moreRows().length === 0 }}
              aria-label="More"
              aria-haspopup={phoneViewport() ? "dialog" : "menu"}
              aria-expanded={headerMenu() === "overflow"}
              onClick={() =>
                setHeaderMenu((current) =>
                  current === "overflow" ? undefined : "overflow",
                )
              }
            >
              <Icon name="menu" size={18} />
            </button>
            <Show when={headerMenu() === "overflow" && !phoneViewport()}>
              <MoreMenu
                label="More options"
                anchor={() => moreButton}
                overlayDepth={() => keyboard().overlays.length}
                onClose={(restoreFocus) => {
                  setHeaderMenu();
                  if (restoreFocus) moreButton?.focus({ preventScroll: true });
                }}
              >
                <For each={moreRows()}>{(row) => moreMenuRow(row)}</For>
              </MoreMenu>
            </Show>
          </AppHeader>
          <Show when={compactControls()}>
            <TagStrip
              chips={stripChips()}
              collapsed={scopeCollapse().collapsed}
              slides={stripSlides()}
              onTag={(tag) => void applyTag(tag)}
              onOpenPalette={openTagPalette}
            />
          </Show>
          <Show
            when={updateState()?.available && !readerID() && !readerClosing()}
          >
            <UpdateNotice
              state={updateState() as UpdateState}
              slides={stripSlides()}
              announcedBuilds={announcedUpdateBuilds}
              onReload={() => {
                void updateNotice?.reload();
                focusGridAfterUpdateNotice();
              }}
              onDismiss={() => {
                updateNotice?.dismiss();
                focusGridAfterUpdateNotice();
              }}
            />
          </Show>
          <Show when={filterOpen()}>
            <FilterSheet
              order={gridOrder()}
              feedScoped={feedScoped()}
              window={itemWindow()}
              unreadOnly={unreadOnly()}
              counts={unreadCounts.windowChoices(scopeCell()?.count)}
              onOrder={(next) => void selectOrder(next)}
              onWindow={(next) => void selectWindow(next)}
              onUnreadOnly={(next) => void setUnreadOnlyState(next)}
              mayAnimate={inputModality.movesOccasionalSurface}
              onClose={() => setFilterOpen(false)}
            />
          </Show>
          <Show when={headerMenu() === "overflow" && phoneViewport()}>
            <HeaderSheet
              class="more-sheet"
              label="More options"
              title="More"
              closeLabel="Close more options"
              returnFocus={() => moreButton}
              mayAnimate={inputModality.movesOccasionalSurface}
              onClose={() => setHeaderMenu()}
            >
              <For each={moreRows()}>{(row) => moreSheetRow(row)}</For>
            </HeaderSheet>
          </Show>
          <Show
            when={
              mode() === "live" &&
              pendingNew().length > 0 &&
              !searchActive() &&
              !readerID() &&
              !similarSource()
            }
          >
            <button
              type="button"
              class="new-items-pill"
              classList={{
                "new-items-pill--scope": Boolean(gridModel().scopeCell),
              }}
              onClick={insertPendingNew}
            >
              {`${formatCount(pendingNew().length)} new`}
            </button>
          </Show>
          <Show when={error()}>
            <div class="error-banner" role="alert">
              <span>{error()}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setError("")}
              >
                <Icon name="close" />
              </button>
            </div>
          </Show>
          <Show when={!compactControls()}>{refreshFailedBanner()}</Show>
          <Show
            when={!loading() || !nothingLoaded()}
            fallback={
              <div class="loading-screen">
                <i />
                <span>{`Loading ${gridName()}…`}</span>
              </div>
            }
          >
            <Show
              when={!(loadFailure() && nothingLoaded())}
              fallback={<LoadError name={gridName()} onRetry={retryLoad} />}
            >
              <Show
                when={
                  !nothingLoaded() ||
                  hasRead() ||
                  (mode() === "live" &&
                    (Boolean(scope()) || itemWindow() !== "all"))
                }
                fallback={
                  scope() ? (
                    <FilteredEmpty
                      scope={scope()}
                      archive={mode() === "archive"}
                      feedTitle={activeFeedTitle()}
                      onClear={() => void applyScope(null)}
                    />
                  ) : mode() === "archive" ? (
                    <ArchiveEmpty />
                  ) : feedFilters().length > 0 ? (
                    <LiveWindowEmpty onFeeds={() => openFeedsAndSettings()} />
                  ) : (
                    <ColdStart
                      signalCount={signalCount()}
                      onImport={openFeedsAndSettings}
                    />
                  )
                }
              >
                <Grid
                  model={gridModel()}
                  sendLabel={sendLabel() ?? undefined}
                  peekMayAnimate={inputModality.movesOccasionalSurface}
                  sheetMayAnimate={inputModality.movesOccasionalSurface}
                  pendingNewCount={pendingNew().length}
                  layout={{
                    scrollTarget: scrollTarget(),
                    focusedID: focusedID(),
                    scrollToTopKey: scrollTopVersion(),
                    cursorFocusKey: cursorFocusVersion(),
                    cursorFocusInPlaceKey: cursorFocusInPlaceVersion(),
                    initialScrollTop: session.scrollTop,
                    layoutKey: layoutVersion(),
                  }}
                  reader={{
                    readerReveal: readerReveal(),
                    readerOpen: Boolean(readerID()),
                    readerDragging: readerDragging(),
                    readerUnderlayInPlace: readerMotion().underlayInPlace,
                  }}
                  actions={{
                    onClearScope: () =>
                      scope()?.kind === "feed"
                        ? void applyFeed("")
                        : void applyTag(""),
                    onShowAll: () => void selectWindow("all"),
                    onShowRead: () => void setUnreadOnlyState(false),
                    onOpenArchive: () => void navigateByKey("archive"),
                    onSelectView: (view) => void selectWindow(view),
                    onFocus: setFocusedID,
                    onOpen: markOpened,
                    onFlip: flipToReader,
                    onVideoPeek: peekVideo,
                    onOpenStoryLead: markStoryOpened,
                    onExternalOpen: openExternalItem,
                    onDiscussion: recordClickThrough,
                    onSignal: setSignal,
                    onHeart: toggleHeart,
                    onToggleRead: toggleRead,
                    onToggleStoryRead: toggleStoryRead,
                    onCopy: copyLink,
                    onSend: (item) => void sendItem(item),
                    onOriginal: openOriginal,
                    onSimilar: openSimilar,
                    onApplyFeed: (item) => void applyFeed(item.feed_id),
                    onMarkBelow: markBelow,
                    onMarkStoryBelow: markStoryBelow,
                    onExpandStory: (storyID) =>
                      setExpandedStoryIDs((current) => {
                        const next = new Set(current);
                        if (next.has(storyID)) next.delete(storyID);
                        else next.add(storyID);
                        return next;
                      }),
                    onToggleOrder: toggleOrder,
                    onUndo: undoLatest,
                    onToast: toasts.show,
                  }}
                  onPassed={readState.onPassed}
                  onFinishAndClear={() => {
                    // The clear takes the Undo, so a held Unkeep is sent and
                    // a dropped Scope stays dropped.
                    void unkeeps.release();
                    discardScopeUndo();
                    finishAndClear();
                  }}
                  onReachedEnd={loadMore}
                  active={keyboard().owner === "grid"}
                  onHomeReady={(action) => {
                    gridHome = action;
                  }}
                  topSlot={
                    compactControls() ? (
                      <>
                        <div class="tag-strip-spacer" />
                        {refreshFailedBanner()}
                      </>
                    ) : undefined
                  }
                  onRefresh={() => pollNew(true)}
                  onPhone={setGridPhone}
                  onScrollPosition={(top) => {
                    session.scrollTop = top;
                    setScopeCollapse((current) =>
                      updateToolbarCollapse(current, top, false),
                    );
                  }}
                />
              </Show>
            </Show>
          </Show>
          <Show when={searchActive()}>
            <SearchResults
              scopeLabel={
                scope()?.kind === "tag"
                  ? `#${scope()?.value}`
                  : feedScopeChip(scope(), feedFilters())?.title
              }
              query={searchQuery().trim()}
              response={searchResponse()}
              loading={searchRequest.loading()}
              failed={searchRequest.failed()}
              onRetry={() => setSearchRetry((value) => value + 1)}
              focusedID={searchFocusedID()}
              focusKey={searchFocusVersion()}
              active={keyboard().owner === "search"}
              linkActionID={linkActionID()}
              onFocus={setSearchFocusedID}
              onOpen={(item, archive) => markOpened(item, { archive })}
              onExternalOpen={openExternalItem}
              onDiscussion={recordClickThrough}
              onSignal={setSignal}
              onHeart={toggleHeart}
              onCopy={copyLink}
              onSimilar={openSimilar}
              onLongPress={openMatchSheet}
              onEscape={leaveSearch}
            />
          </Show>
          <Show when={selected()}>
            {(item) => (
              <Reader
                loadBody={(url, signal) => api.body(url, signal)}
                item={item()}
                focusKey={readerFocusVersion()}
                initialPlayback={videoPlayback()}
                active={
                  keyboard().owner === "reader" ||
                  // Its own sheet or menu, right over it; not a result's or
                  // Similar cell's sheet over Similar over it (#151).
                  ((keyboard().owner === "action-sheet" ||
                    keyboard().owner === "reader-menu") &&
                    keyboard().overlays.at(-2) === "reader")
                }
                archive={readerArchive()}
                hearted={item().hearted}
                linkActionActive={linkActionID() === item().item_id}
                canPrevious={readerGridPlace().previous !== undefined}
                canNext={readerGridPlace().next !== undefined}
                closing={readerClosing()}
                enteredInPlace={readerMotion().enteredInPlace}
                leavesInPlace={readerMotion().leavesInPlace}
                lightboxMayAnimate={inputModality.movesOccasionalSurface}
                sheetMayAnimate={inputModality.movesOccasionalSurface}
                toolbarMayAnimate={inputModality.movesOccasionalSurface}
                onClose={closeReader}
                onReveal={(progress, dragging) => {
                  if (dragging && readerMotion().underlayInPlace)
                    setReaderMotion((motion) => ({
                      ...motion,
                      underlayInPlace: false,
                    }));
                  setReaderReveal(progress);
                  setReaderDragging(dragging);
                }}
                onHome={() => void backToTop()}
                onPrevious={() => moveReader(-1)}
                onNext={() => moveReader(1)}
                onSignal={(value) => setSignal(item(), value)}
                onHeart={() => toggleHeart(item())}
                onCopy={() => copyLink(item())}
                sendLabel={sendLabel() ?? undefined}
                sending={sendingID() === item().item_id}
                onSend={() => void sendItem(item())}
                onOriginal={() =>
                  !readerArchive() &&
                  queueEvent(item().item_id, { clicked_through: true })
                }
                onSimilar={() => openSimilar(item())}
                onApplyFeed={() => void applyFeed(item().feed_id)}
                onRetry={() => {
                  api
                    .retryItem(item().item_id)
                    .then(() =>
                      toasts.show("success", "Reading the Original again"),
                    )
                    .catch((caught) =>
                      handleError(caught, () =>
                        toasts.show(
                          "error",
                          retryFailureMessage("extract", caught),
                        ),
                      ),
                    );
                }}
                onReloadFailed={(caught) =>
                  toasts.show("error", retryFailureMessage("load", caught))
                }
                storySources={readerStorySources()}
                onOpenMember={openAsOnGrid}
                onDwell={(itemID, dwellMS) =>
                  !readerArchive() && queueEvent(itemID, { dwell_ms: dwellMS })
                }
                onPlay={() => dock.close()}
                onDock={(docked, seconds, dwellMS, archive) =>
                  dock.dockFromReader(docked, seconds, dwellMS, archive)
                }
              />
            )}
          </Show>
          <Show when={similarSource()}>
            {(source) => (
              <Similar
                source={source()}
                items={similarItems()}
                loading={similarRequest.loading()}
                failed={similarRequest.failed()}
                onRetry={() => loadSimilar(source())}
                active={keyboard().owner === "similar" && !similarLeaving()}
                linkActionID={linkActionID()}
                mayAnimate={inputModality.movesOccasionalSurface}
                leaving={similarLeaving()}
                onLeft={endSimilar}
                onClose={closeSimilar}
                onWalk={openSimilar}
                onOpen={(item) => {
                  // The reader takes Similar's place at once.
                  closeSimilar(true);
                  markOpened(item);
                }}
                onExternalOpen={openExternalItem}
                onDiscussion={recordClickThrough}
                onSignal={setSignal}
                onHeart={toggleHeart}
                onCopy={copyLink}
                onLongPress={(item, cell) => openMatchSheet(item, false, cell)}
              />
            )}
          </Show>
          <Show when={matchSheet()} keyed>
            {(sheet) => (
              <ItemSheet
                item={sheet.item}
                eligible={feedbackEligibility(sheet.item, sheet.archive)}
                returnFocus={() => sheet.cell}
                mayAnimate={inputModality.movesOccasionalSurface}
                onClose={closeMatchSheet}
                onSignal={(value) => setSignal(sheet.item, value)}
                onHeart={() => toggleHeart(sheet.item)}
                onSimilar={() => openSimilar(sheet.item)}
                onCopy={() => copyLink(sheet.item)}
                // A result's cell says why it matched, not why Sema ranked
                // it, so its sheet has no Reason (#181).
                reason={undefined}
              />
            )}
          </Show>
          <Show when={keysOpen()}>
            <KeyboardMap
              onClose={closeKeys}
              characterShortcuts={characterShortcuts()}
              onCharacterShortcuts={changeCharacterShortcuts}
            />
          </Show>
          <NoticeStack mayAnimate={inputModality.movesOccasionalSurface}>
            <NoticeAnnouncement text={dockedNotice()} />
            <NoticeMember
              name="hint"
              value={
                hintPlace() && !hintTimedOut() ? signalNotice() : undefined
              }
              announce={(notice) => notice.text}
            >
              {(notice) => (
                <SignalHint notice={notice()} onUndo={undoSignalNotice} />
              )}
            </NoticeMember>
            <ToastMember toasts={toasts} onDismiss={dismissToast} />
            <NoticeMember
              name="undo"
              value={unkeeps.held() ?? finishUndo() ?? scopeUndo()}
              announce={(operation) => undoMessage(undoCopy(operation))}
            >
              {(operation) => {
                // The toast's 8s belong to what it shows.
                const pause = (reason: PauseReason, on: boolean) => {
                  const shown = operation();
                  if (isUnkeep(shown)) unkeeps.pause(reason, on);
                  else if (isScopeUndo(shown))
                    scopeUndoCountdown.pause(reason, on);
                  else readState.pauseUndo(reason, on);
                };
                return (
                  <div class="finish-undo-toast" {...pauseWhileHeld(pause)}>
                    <span>{undoText(undoCopy(operation()))}</span>
                    <button
                      type="button"
                      aria-label="Undo"
                      aria-keyshortcuts={characterShortcuts() ? "u" : undefined}
                      onClick={undoLatest}
                    >
                      Undo
                      <Show when={characterShortcuts()}>
                        <kbd>u</kbd>
                      </Show>
                    </button>
                    {/* Keyed, so each clear or Unkeep drains its own 8s. */}
                    <Show when={operation()} keyed>
                      <i
                        class="finish-undo-toast__progress"
                        aria-hidden="true"
                      />
                    </Show>
                  </div>
                );
              }}
            </NoticeMember>
            <NoticeMember
              name="loader"
              value={loadingMore() && !selected() ? true : undefined}
            >
              {() => <div class="page-loader">fetching more…</div>}
            </NoticeMember>
          </NoticeStack>
        </main>
      </Show>
      {/* Outside the view switch: the Dock plays on through Settings & Feeds. */}
      <VideoStage
        dock={dock}
        covered={dockCovered()}
        besideOverlay={dockBesideOverlay()}
        mayAnimate={inputModality.movesOccasionalSurface}
        origin={() => videoOrigin}
        onExpand={expandDock}
        onLeave={returnFocusToKeys}
        onRelease={returnFocusToOverlay}
        onFlip={flipVideo}
        onOriginal={recordClickThrough}
      />
    </>
  );
}

/** The toast's slot in the notice stack. A toast that follows another
 * replaces it in place; errors speak from the assertive region, and wait to be
 * read: hovering or focusing one holds it, and its × dismisses it (#139). */
function ToastMember(props: {
  toasts: ReturnType<typeof createToasts>;
  onDismiss(): void;
}) {
  const messageID = createUniqueId();
  return (
    <NoticeMember
      name="toast"
      value={props.toasts.toast()}
      announce={(toast) => toast.message}
      assertive={(toast) => toast.kind === "error"}
    >
      {(toast) => (
        <div
          class="link-toast"
          classList={{
            error: toast().kind === "error",
            info: toast().kind === "info" || toast().kind === "progress",
          }}
          {...pauseWhileHeld(props.toasts.hold)}
        >
          <Show when={toast().kind === "success"}>
            <Icon name="check" class="toast-icon" />
          </Show>
          <span id={messageID} class="link-toast__message">
            {toast().message}
          </span>
          <Show when={toast().action}>
            {(action) => (
              <button
                type="button"
                class="link-toast__action"
                aria-describedby={messageID}
                onClick={() => {
                  props.toasts.dismiss();
                  action().run();
                }}
              >
                {action().label}
              </button>
            )}
          </Show>
          <Show when={toast().kind === "error"}>
            <button
              type="button"
              class="link-toast__dismiss"
              aria-label="Dismiss"
              onClick={props.onDismiss}
            >
              <Icon name="close" />
            </button>
          </Show>
        </div>
      )}
    </NoticeMember>
  );
}

/** A dropped Scope, which its Undo brings back (#193). */
type ScopeUndo = { dropped: Exclude<GridScope, null> };

/** What the Undo toast holds: a clear, an Unkeep (#141), or a dropped Scope. */
type UndoOperation = HeldUnkeep | ScopeUndo | { count: number };

const isUnkeep = (operation: UndoOperation): operation is HeldUnkeep =>
  "item" in operation;

const isScopeUndo = (operation: UndoOperation): operation is ScopeUndo =>
  "dropped" in operation;

/** What the Undo toast says: what happened, then what follows from it, if
 * anything. Past its Live Window an Unkept Item Expires once the toast
 * closes, so the toast says so. */
function undoCopy(operation: UndoOperation): {
  done: string;
  detail?: string;
} {
  if (isScopeUndo(operation)) return { done: "Showing all feeds" };
  if (isUnkeep(operation))
    return operation.expires
      ? { done: "Unkept", detail: "Expires when this closes" }
      : { done: "Unkept" };
  return operation.count > 0
    ? { done: `Marked ${operation.count} read`, detail: "grid cleared" }
    : { done: "Grid cleared" };
}

/** The Undo toast's copy as the stack's live region speaks it. */
function undoMessage({ done, detail }: ReturnType<typeof undoCopy>) {
  return detail ? `${done} · ${detail}` : done;
}

/** The Undo toast's copy as it shows: the detail in bold, or else what
 * happened. */
function undoText({ done, detail }: ReturnType<typeof undoCopy>) {
  return detail ? (
    <>
      {done} <strong>· {detail}</strong>
    </>
  ) : (
    <strong>{done}</strong>
  );
}

function insertAt<T>(list: T[], index: number, value: T): T[] {
  return [...list.slice(0, index), value, ...list.slice(index)];
}

function removeSearchItem(
  response: SearchResponse,
  itemID: string,
): SearchResponse {
  return mapSearchLists(response, (items) =>
    items.filter((item) => item.item_id !== itemID),
  );
}

function LoadError(props: { name: string; onRetry(): void }) {
  return (
    <section class="grid-state load-error" role="alert">
      <h1>Couldn't load {props.name}</h1>
      <p>The server returned an error. Your Feeds and Kept Items are safe.</p>
      <button type="button" class="grid-state-primary" onClick={props.onRetry}>
        Retry
      </button>
    </section>
  );
}

/** Why a Feed Scope locks the order, on the locked Front Page (#197). */
const orderLockReason = "Latest only while scoped to a Feed";

// First run: only a user with no Feeds sees it (#94).
function ColdStart(props: { signalCount: number; onImport(): void }) {
  return (
    <section class="cold-start">
      <div class="cold-mark">
        <img src="/sema-mark.svg" alt="" aria-hidden="true" />
      </div>
      <h1>Nothing scored yet.</h1>
      <p>
        Sema starts newest-first and sizes Items by their media and recency.
        Boost or Bury ten Items and the grid starts ranking by what you read.
      </p>
      <button type="button" onClick={props.onImport}>
        <Icon name="import-opml" />
        Import OPML
      </button>
      <small>ranking starts at 10 Signals · {props.signalCount} so far</small>
    </section>
  );
}

// A user with Feeds and nothing live, read or unread: not first run (#94).
function LiveWindowEmpty(props: { onFeeds(): void }) {
  return (
    <section class="grid-state">
      <h1>Nothing in the Live Window</h1>
      <p>
        Your Feeds have nothing from the last seven days: their Items have
        Expired, the Feeds are Muted, or Sema hasn't fetched them yet.
      </p>
      <button
        type="button"
        class="original-cta"
        onClick={() => props.onFeeds()}
      >
        Feeds &amp; settings
      </button>
    </section>
  );
}

function ArchiveEmpty() {
  return (
    <section class="archive-empty">
      <Icon name="keep" size={24} filled={false} class="icon-quiet" />
      <h1>Nothing kept yet</h1>
      <p>
        Keep an item and it lands here permanently. Everything else in the feed
        expires after seven days; kept items don&apos;t.
      </p>
    </section>
  );
}

function FilteredEmpty(props: {
  scope: GridScope;
  archive: boolean;
  feedTitle: string;
  onClear(): void;
}) {
  const label = () =>
    props.scope?.kind === "tag" ? `#${props.scope.value}` : props.feedTitle;
  return (
    <section class="archive-empty">
      <h1>No Items in {label()}</h1>
      <p>
        {props.archive
          ? "No Kept Items in this Scope."
          : "Nothing in this Scope is in the Live Window."}
      </p>
      <button type="button" class="original-cta" onClick={props.onClear}>
        Show all feeds
      </button>
    </section>
  );
}
