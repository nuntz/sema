import {
  batch,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { clockNow, relativeTime, useClock } from "../clock";
import { Icon } from "../components/Icon";
import { cursorID, isStoryCursorID, storyCursorID } from "../cursor";
import { expirySentence, itemExpiryState } from "../expiry";
import {
  gridSourceName,
  headlineText,
  relatedCoverageHeight,
  repeatsLeadHeadline,
} from "../grid-display";
import { type GridActions, type GridModel, gridCell } from "../grid-model";
import {
  gridCanvasPadding,
  gridFrame,
  justify,
  keyLayoutRows,
  type LayoutCell,
  type LayoutRow,
  layoutCellKey,
  reuseLayoutRows,
  shelfCell,
  totalHeight,
  unshownHeadlines,
  visibleRows,
} from "../layout/justified";
import {
  cellLandingTop,
  cellRects,
  type LayoutDirection,
  nearestCellRect,
  nearestPageCell,
  nextGridPageTop,
  previousGridPageTop,
} from "../layout/navigation";
import {
  nextScrollReassert,
  type ScrollReassertState,
  shouldLoadNextPage,
  shouldLoadToFillViewport,
  shouldShowEndCard,
} from "../layout/read-state";
import { cellKept, openLabel } from "../open-label";
import { whyText } from "../ranking-display";
import type { ReadGeometry } from "../read-state";
import { externalHost, isRedditItem, redditPrimaryRoute } from "../reddit-item";
import type { Item, Story } from "../types";
import { isVideoItem } from "../video-item";
import { compactExpiry, ExpiryPill } from "./ExpiryPill";
import { emptyState } from "./empty-state";
import { frontPageSequence } from "./front-page";
import {
  createEarlyPeekBody,
  gridLightboxLead,
  gridPeekImages,
  hasPeekBody,
  loadGridLightboxImages,
  type PeekImages,
} from "./grid-lightbox";
import { ItemSheet } from "./ItemSheet";
import {
  GridPixelRatioContext,
  gridImageLookahead,
  ImageLoadingEnabledContext,
} from "./image-loading";
import { controlKeepsKey, gridCommand, isEditingTarget } from "./keyboard";
import { Lightbox } from "./Lightbox";
import { lastKnown } from "./last-known";
import type { LightboxImage } from "./lightbox-set";
import { createFeedLineFit, createLineFit, fitsWhole } from "./line-fit";
import { closeOverlay, keyOwnership, pushOverlay } from "./overlay-history";
import { PeekPill } from "./PeekPill";
import { animatePageScroll } from "./page-scroll";
import { PULL_THRESHOLD, RefreshGate, resistedPull } from "./pull-refresh";
import { RelatedCoverage } from "./RelatedCoverage";
import { ResponsiveImage } from "./ResponsiveImage";
import { SignalActions } from "./SignalActions";
import {
  createSignalFresh,
  KeptMarker,
  SignalMarker,
  SignalWhy,
} from "./SignalState";
import { SourceBadge } from "./SourceBadge";
import { StoryCell } from "./StoryCell";
import { StoryShelf } from "./StoryShelf";
import { sheetHeadlineSlice } from "./story-layout";
import { fitSummaryLines } from "./summary-fit";
import {
  beginLongPress,
  LONG_PRESS_MS,
  type LongPressGesture,
  longPressReady,
  moveLongPress,
  PRESS_DELAY_MS,
} from "./touch-gestures";

/** How long a Cursor landing far from the grid's scroll waits for its cell to
 * mount, which a busy page can take many frames to do (#203). */
const CELL_LANDING_WAIT_MS = 1_000;

interface GridProps {
  model: GridModel;
  pendingNewCount: number;
  focusedID: string;
  layout: {
    layoutKey: number;
    scrollToTopKey: number;
    /** A change moves focus to the Cursor's cell (`focusedID`), scrolling it into view. */
    cursorFocusKey: number;
    /** A change moves focus to the Cursor's cell without scrolling the grid, as
     * leaving Search does: the grid stays where the user left it (#148). */
    cursorFocusInPlaceKey: number;
    scrollTarget: number;
    initialScrollTop?: number;
  };
  reader: {
    readerOpen: boolean;
    readerReveal: number;
    readerDragging: boolean;
    /** The grid under the reader moves with it in place: under a reader
     * that came in place, until a swipe moves it, and under one leaving in
     * place (input-modality.ts). */
    readerUnderlayInPlace: boolean;
  };
  actions: GridActions;
  /** Names the Send action; absent when the user has no enabled Destination. */
  sendLabel?: string;
  /** Whether the image Peek opening or closing now may move (input-modality.ts). */
  peekMayAnimate(): boolean;
  /** Whether the action sheet may slide in as it opens (input-modality.ts). */
  sheetMayAnimate(): boolean;
  /** Whether a Story's shelf opening now may move (input-modality.ts). */
  shelfMayAnimate(): boolean;
  onPassed(geometry: ReadGeometry): void;
  onFinishAndClear(): void;
  onReachedEnd(): void;
  topSlot?: JSX.Element;
  active: boolean;
  onHomeReady?(action: (() => void) | undefined): void;
  onRefresh(): Promise<number>;
  onScrollPosition?(top: number): void;
  /** Whether the grid lays out a phone, for copy outside it that follows suit. */
  onPhone?(phone: boolean): void;
}

export function Grid(props: GridProps) {
  useClock();
  const imagesEnabled =
    new URLSearchParams(window.location.search).get("grid-images") !== "off";
  const [pixelRatio, setPixelRatio] = createSignal(
    window.devicePixelRatio || 1,
  );
  onMount(() => {
    if (!imagesEnabled) return;
    const updatePixelRatio = () => setPixelRatio(window.devicePixelRatio || 1);
    window.addEventListener("resize", updatePixelRatio);
    onCleanup(() => window.removeEventListener("resize", updatePixelRatio));
  });
  return (
    <ImageLoadingEnabledContext.Provider value={imagesEnabled}>
      <GridPixelRatioContext.Provider value={pixelRatio}>
        <GridContent {...props} />
      </GridPixelRatioContext.Provider>
    </ImageLoadingEnabledContext.Provider>
  );
}

function GridContent(props: GridProps) {
  const imagesEnabled = useContext(ImageLoadingEnabledContext);
  let scroller!: HTMLDivElement;
  let cancelPageScroll = () => {};
  const stopPageScroll = () => {
    cancelPageScroll();
    pageFocus = undefined;
  };
  let endButton!: HTMLButtonElement;
  let frame = 0;
  let programmaticFrame = 0;
  let restoreFrame = 0;
  let scrollIdle: number | undefined;
  let longPressTimer: number | undefined;
  let pressTimer: number | undefined;
  let longPress: LongPressGesture | undefined;
  let longPressItem: Item | undefined;
  let longPressStory: Story | undefined;
  let suppressOpenID = "";
  let pullStartY = 0;
  let pullWasReady = false;
  let refreshNoticeTimer: number | undefined;
  const refreshGate = new RefreshGate();
  let userScrolling = false;
  let programmaticScrolling = false;
  let userScrollIntentVersion = 0;
  let endRequested = false;
  let pageFocus: { top: number; x: number; y: number } | undefined;
  const [storyLeadHeights, setStoryLeadHeights] = createSignal(
    new Map<string, number>(),
  );
  const recordStoryLeadHeight = (storyID: string, height: number) => {
    setStoryLeadHeights((previous) => {
      if (previous.get(storyID) === height) return previous;
      return new Map(previous).set(storyID, height);
    });
  };
  const [width, setWidth] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const [scrollTop, setScrollTop] = createSignal(
    Math.max(0, props.layout.initialScrollTop ?? 0),
  );
  const [lightbox, setLightbox] = createSignal<{
    item: Item;
    images: LightboxImage[];
    index: number;
    /** Opened before the Item's body was in. */
    setArriving?: boolean;
  }>();
  let imageRequest: AbortController | undefined;
  let imageOrigin: HTMLElement | undefined;
  const closePeek = (restoreFocus = true) => {
    imageRequest?.abort();
    imageRequest = undefined;
    setLightbox();
    if (restoreFocus) imageOrigin?.focus({ preventScroll: true });
  };
  const earlyBody = createEarlyPeekBody();
  // A Video Item's pill plays it, so its body has nothing to show.
  const preparePeek = (item: Item) => {
    if (!isVideoItem(item)) earlyBody.prepare(item);
  };
  onCleanup(() => {
    imageRequest?.abort();
    earlyBody.dispose();
  });
  const overlayOnTop = () =>
    keyOwnership().overlays.some((overlay) => overlay !== "reader");
  // Yield Grid shortcuts while its Peek owns the keyboard.
  const peekActive = () =>
    props.active ||
    (Boolean(lightbox()) && keyOwnership().owner === "lightbox");
  createEffect(() => {
    if (!peekActive()) closePeek(false);
  });
  const openPeek = async (item: Item) => {
    imageRequest?.abort();
    const request = new AbortController();
    imageRequest = request;
    const id = props.focusedID || item.item_id;
    const cell = scroller.querySelector<HTMLElement>(
      `[data-focus-id="${CSS.escape(id)}"], [data-item-id="${CSS.escape(id)}"]`,
    );
    imageOrigin = cell?.matches(".story-headline")
      ? cell
      : (cell?.querySelector<HTMLElement>(".story-lead, .cell-main") ??
        cell ??
        undefined);
    if (isVideoItem(item)) {
      if (props.actions.onVideoPeek)
        props.actions.onVideoPeek(
          item,
          cell?.querySelector<HTMLElement>("img") ?? imageOrigin,
        );
      else openPrimary(item);
      return;
    }
    const lead = gridLightboxLead(
      item,
      cell?.querySelector("img") ?? new Image(),
    );
    const early = earlyBody.for(item);
    let loaded: PeekImages;
    if (early?.markup !== undefined) {
      // The body beat the click, so the Peek opens on its whole set.
      loaded = { images: gridPeekImages(early.markup, lead), failed: false };
    } else {
      // An Item with only a body opens the Peek at once, loading, rather than
      // waiting for the body (#131).
      if (lead || hasPeekBody(item))
        setLightbox({
          item,
          images: lead ? [lead] : [],
          index: 0,
          setArriving: hasPeekBody(item),
        });
      loaded = await loadGridLightboxImages(item, lead, request.signal, early);
      if (request.signal.aborted || imageRequest !== request || !peekActive())
        return;
    }
    const { images, failed } = loaded;
    if (images.length) {
      setLightbox({ item, images, index: 0 });
      return;
    }
    if (lightbox()) closePeek();
    // A body that failed may still hold images, so it says what happened.
    if (failed) props.actions.onToast("error", "Images could not be loaded.");
    else props.actions.onToast("info", "No images in this Item");
  };
  const [sheetItem, setSheetItem] = createSignal<Item>();
  const [sheetStory, setSheetStory] = createSignal<Story>();
  const [pressedID, setPressedID] = createSignal("");
  const [pullDistance, setPullDistance] = createSignal(0);
  // While the finger is down the grid and the ring follow it with no
  // transition; the transition returns for the release.
  const [pullTracking, setPullTracking] = createSignal(false);
  const [refreshState, setRefreshState] = createSignal<
    "idle" | "pulling" | "ready" | "fetching" | "landed" | "up-to-date"
  >("idle");
  const [refreshCount, setRefreshCount] = createSignal(0);
  const readContext = createMemo(() => props.model.readContext);
  const archive = createMemo(() => props.model.archive);
  const order = createMemo(() => props.model.order);
  const focusedCell = createSelector(() => props.focusedID);
  const pressedCell = createSelector(pressedID);
  const sizing = createMemo(() => gridFrame(width()));
  const contentWidth = () => sizing().contentWidth;
  const mobile = createMemo(() => sizing().phone);
  // Report only a measured grid: an unmeasured one reads as a phone.
  createEffect(() => {
    if (width() > 0) props.onPhone?.(mobile());
  });
  const [keyboardFocus, setKeyboardFocus] = createSignal(false);
  // A key that scrolls the grid slides cells under a resting mouse, which the
  // browser reports as a hover, with no pointer move or one to where it was.
  // The Cursor stays with the keys until the mouse moves, then goes to what
  // is under it.
  const hoverCursor = (id: string) => {
    if (!pageFocus && !keyboardFocus()) props.actions.onFocus(id);
  };
  let pointer = { x: Number.NaN, y: Number.NaN };
  const pointerMoved = (event: PointerEvent) => {
    const { clientX: x, clientY: y } = event;
    if (x === pointer.x && y === pointer.y) return;
    pointer = { x, y };
    if (!keyboardFocus()) return;
    setKeyboardFocus(false);
    const cell =
      event.target instanceof Element &&
      event.target.closest<HTMLElement>("[data-focus-id], [data-item-id]");
    const id = cell && (cell.dataset.focusId ?? cell.dataset.itemId);
    if (id) hoverCursor(id);
  };
  // Only a new layout key changes the entries we pack. Reads and Signals
  // update live copies, leaving the titles used for Headline heights alone.
  const layoutKey = createMemo(() => props.layout.layoutKey);
  const expandedStoryIDs = createMemo(() => props.model.expandedStoryIDs);
  const layoutSnapshot = createMemo(
    on(layoutKey, () => ({
      entries: props.model.entries,
      hasMore: props.model.hasMore,
    })),
  );
  const storyHeadlineHeights = createMemo(() => {
    if (mobile()) return undefined;
    const heights = new Map<string, number>();
    for (const entry of layoutSnapshot().entries) {
      if (entry.kind !== "story" || entry.story.size !== "L") continue;
      const [lead, ...headlines] = entry.story.items;
      for (const item of headlines)
        heights.set(item.item_id, relatedCoverageHeight(lead, item));
    }
    return heights;
  });
  let previousLayoutRows: LayoutRow[] = [];
  const stableRows = (next: LayoutRow[]) => {
    const rows = reuseLayoutRows(previousLayoutRows, next);
    previousLayoutRows = rows;
    return rows;
  };
  const layout = createMemo(() => {
    const { entries, hasMore } = layoutSnapshot();
    const rows = stableRows(
      justify(entries, contentWidth(), hasMore, {
        expandedStoryIDs: expandedStoryIDs(),
        revealedStoryID: props.model.revealedStoryID,
        storyLeadHeights: storyLeadHeights(),
        storyHeadlineHeights: storyHeadlineHeights(),
        phone: mobile(),
        storyCardMinHeight: mobile() ? undefined : 310,
        viewportHeight: mobile() ? undefined : viewportHeight() || undefined,
      }),
    );
    return { rows, height: totalHeight(rows) };
  });
  const [topSlotHeight, setTopSlotHeight] = createSignal(0);
  const observeTopSlot = (element: HTMLDivElement) => {
    const measure = () => {
      const height = element.getBoundingClientRect().height;
      setTopSlotHeight(height);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    onMount(measure);
    onCleanup(() => observer.disconnect());
  };
  const rows = createMemo<LayoutRow[]>((previous) =>
    reuseLayoutRows(
      previous ?? [],
      layout().rows.map((row) => ({
        ...row,
        top: row.top + topSlotHeight(),
      })),
    ),
  );
  const unshown = createMemo<ReadonlySet<string>>(() =>
    mobile() ? new Set() : unshownHeadlines(rows()),
  );
  // A Cursor on a Headline the grid shows nowhere goes to its Story (#241):
  // one whose shelf closes, one a resize puts behind the cap, and one the
  // reader closes on there. It moves before focus follows it (cursorFocusKey).
  createEffect(() => {
    const id = props.focusedID;
    if (!unshown().has(id)) return;
    const story = storyHolding(id);
    if (story) props.actions.onFocus(storyCursorID(story.story_id));
  });
  const storyHolding = (id: string) => {
    for (const row of rows())
      for (const { story } of row.cells)
        if (story?.items.some((item) => item.item_id === id)) return story;
    return undefined;
  };
  const closedEmpty = createMemo(() =>
    !props.model.archive && props.model.entries.length === 0
      ? emptyState({
          ...props.model,
          ...props.actions,
          scopeTitle: props.model.scopeCell?.title ?? props.model.scopeTitle,
          phone: mobile(),
        })
      : undefined,
  );
  // A scroll within the same set of rows doesn't change the mounted grid.
  const visible = createMemo(
    () =>
      visibleRows(
        rows(),
        scrollTop(),
        viewportHeight(),
        gridImageLookahead(viewportHeight()),
      ),
    undefined,
    {
      equals: (a, b) =>
        a.length === b.length && a.every((row, i) => row === b[i]),
    },
  );
  // The grid mounts rows by their first cell and cells by what they show, not
  // by layout object, so a relayout that moves rows or resizes cells within
  // them updates their DOM in place instead of remounting it and fetching its
  // images again (#82). A cell that changes rows still remounts.
  const visibleByKey = createMemo(() => keyLayoutRows(visible()));
  const storyList = createMemo(() => props.model.stories ?? []);
  const liveStories = createMemo(
    () => new Map(storyList().map((story) => [story.story_id, story])),
  );
  const frontSequence = createMemo(() =>
    frontPageSequence(
      props.model.entries,
      props.model.expandedStoryIDs ?? new Set<string>(),
    ),
  );
  const showEndAction = () => props.model.canFinish;
  const showEndMarkAction = createMemo(
    () => showEndAction() && props.model.unreadCount > 0,
  );
  const gridEndTop = createMemo(() => {
    if (closedEmpty()?.centered) return topSlotHeight();
    if (closedEmpty()) return topSlotHeight() + 16;
    return (
      topSlotHeight() +
      layout().height +
      (!props.model.archive && props.model.unreadOnly ? 22 : 28)
    );
  });
  const endTop = createMemo(() => gridEndTop());
  const canvasHeight = createMemo(
    () => endTop() + (props.model.hasMore ? 0 : viewportHeight()),
  );

  const updateViewport = () => {
    setWidth(scroller.clientWidth);
    setViewportHeight(scroller.clientHeight);
  };

  const cancelScrollRestore = () => {
    cancelAnimationFrame(restoreFrame);
    restoreFrame = 0;
  };

  const noteUserScroll = () => {
    stopPageScroll();
    cancelLongPress();
    userScrollIntentVersion++;
    cancelScrollRestore();
    if (programmaticScrolling) return;
    userScrolling = true;
    endRequested = false;
    window.clearTimeout(scrollIdle);
    scrollIdle = window.setTimeout(() => {
      userScrolling = false;
    }, 180);
  };

  const cancelLongPress = () => {
    window.clearTimeout(longPressTimer);
    window.clearTimeout(pressTimer);
    longPressTimer = undefined;
    pressTimer = undefined;
    if (longPress) longPress.cancelled = true;
    longPress = undefined;
    longPressItem = undefined;
    longPressStory = undefined;
    setPressedID("");
  };

  // The Reason (GLOSSARY): a Front Page Item's in interest order, while it
  // has no Signal, which speaks for it instead (#181).
  const reasonFor = (item: Item) =>
    !archive() && order() === "interest" && !item.signal ? whyText(item) : "";
  const openSheet = (item: Item, story?: Story) => {
    cancelLongPress();
    props.actions.onFocus(cursorID(item, story));
    if (!sheetItem())
      pushOverlay("action-sheet", () => {
        setSheetItem();
        setSheetStory();
      });
    // Together, so the sheet opens with its Story's rows to focus.
    batch(() => {
      setSheetItem(item);
      setSheetStory(story);
    });
    navigator.vibrate?.(10);
  };

  const closeSheet = () => {
    if (!sheetItem()) return;
    closeOverlay("action-sheet");
    setSheetItem();
    setSheetStory();
  };

  const runSheetAction = (action: () => void) => {
    closeSheet();
    action();
  };

  const clearRefreshNotice = () => {
    window.clearTimeout(refreshNoticeTimer);
    setRefreshCount(0);
    setRefreshState("idle");
    setPullDistance(0);
  };

  const runRefresh = () =>
    refreshGate.run(async () => {
      setRefreshState("fetching");
      setPullDistance(44);
      const count = await props.onRefresh();
      setRefreshCount(count);
      if (count > 0) {
        setRefreshState("landed");
        return count;
      }
      setRefreshState("up-to-date");
      refreshNoticeTimer = window.setTimeout(clearRefreshNotice, 1_400);
      return 0;
    });

  const onPullStart = (event: TouchEvent) => {
    if (
      props.model.archive ||
      event.touches.length !== 1 ||
      scroller.scrollTop > 0 ||
      refreshState() === "fetching"
    )
      return;
    pullStartY = event.touches[0].clientY;
    setPullTracking(true);
    pullWasReady = false;
  };

  const onPullMove = (event: TouchEvent) => {
    if (!pullTracking() || event.touches.length !== 1) return;
    const distance = resistedPull(event.touches[0].clientY - pullStartY);
    if (distance <= 0) return;
    event.preventDefault();
    setPullDistance(distance);
    const ready = distance >= PULL_THRESHOLD;
    setRefreshState(ready ? "ready" : "pulling");
    if (ready && !pullWasReady) navigator.vibrate?.(8);
    pullWasReady = ready;
  };

  const onPullEnd = () => {
    if (!pullTracking()) return;
    setPullTracking(false);
    pullStartY = 0;
    if (refreshState() === "ready") void runRefresh();
    else {
      setRefreshState("idle");
      setPullDistance(0);
    }
  };

  const startLongPress = (event: PointerEvent, item: Item, story?: Story) => {
    if (event.pointerType !== "touch") return;
    if (
      (event.target as HTMLElement).closest(
        ".cell-actions, .peek-pill, .video-play",
      )
    )
      return;
    cancelLongPress();
    longPress = beginLongPress(event.clientX, event.clientY, performance.now());
    longPressItem = item;
    longPressStory = story;
    const id = cursorID(item, story);
    pressTimer = window.setTimeout(() => {
      if (longPress && !longPress.cancelled) setPressedID(id);
    }, PRESS_DELAY_MS);
    longPressTimer = window.setTimeout(() => {
      if (
        longPress &&
        longPressItem &&
        longPressReady(longPress, performance.now())
      ) {
        suppressOpenID = longPressItem.item_id;
        openSheet(longPressItem, longPressStory);
      }
    }, LONG_PRESS_MS);
  };

  const moveLongPressGesture = (event: PointerEvent) => {
    if (longPress && moveLongPress(longPress, event.clientX, event.clientY))
      cancelLongPress();
  };

  const programmaticScroll = (action: () => void) => {
    pageFocus = undefined;
    userScrolling = false;
    programmaticScrolling = true;
    window.clearTimeout(scrollIdle);
    action();
    cancelAnimationFrame(programmaticFrame);
    programmaticFrame = requestAnimationFrame(() => {
      programmaticScrolling = false;
      userScrolling = false;
    });
  };

  // The Story whose shelf fades in as it mounts. Read once, so a shelf the
  // grid mounts again on a scroll back is simply there.
  let enteringShelf = "";
  const storyRowTop = (storyID: string) =>
    rows().find((row) =>
      row.cells.some((cell) => cell.story?.story_id === storyID),
    )?.top;
  // Opening a shelf closes the one open before it. Where that one lay
  // above, the scroll gives back its height, so the cell pressed stays put.
  // One batch, so the grid never mounts for the scroll between the two.
  const expandStory = (storyID: string) => {
    const scrolled = scroller.scrollTop;
    let shift = 0;
    enteringShelf = props.shelfMayAnimate() ? storyID : "";
    batch(() => {
      const before = storyRowTop(storyID);
      props.actions.onExpandStory(storyID);
      const after = storyRowTop(storyID);
      if (before !== undefined && after !== undefined) shift = after - before;
      if (shift) setScrollTop(Math.max(0, scrolled + shift));
    });
    enteringShelf = "";
    if (!shift) return;
    programmaticScroll(() => {
      scroller.scrollTop = scrolled + shift;
      setScrollTop(scroller.scrollTop);
    });
  };

  const revealShelf = (row: LayoutRow, byKey: boolean) => {
    const { shelf } = row;
    const story = shelfCell(row)?.story;
    if (!shelf || !story) return;
    const first = story.items[shelf.first + shelf.shown];
    props.actions.onRevealShelf(shelf.storyID);
    if (byKey && first) focusElement(first.item_id);
  };

  // Its Story's cell may be far above, so the grid goes back to it.
  const closeShelf = (storyID: string) => {
    expandStory(storyID);
    focusElement(storyCursorID(storyID));
  };

  /** Shows or hides the Headlines the Cursor's Story keeps back. */
  const toggleHeadlines = () => {
    const id = props.focusedID;
    const storyID = (focusedStory() ?? storyHolding(id))?.story_id;
    const cell = rows()
      .flatMap((row) => row.cells)
      .find((candidate) => storyID && candidate.story?.story_id === storyID);
    if (!storyID || !(cell?.headlineExpanded || cell?.headlineRemaining))
      return;
    expandStory(storyID);
    // A Headline that went with them hands the Cursor and focus to its Story.
    if (!navigation().rects.some((rect) => rect.id === id))
      focusElement(storyCursorID(storyID));
  };

  const reassertScrollTarget = (target: number) => {
    cancelScrollRestore();
    const intentVersion = userScrollIntentVersion;
    let state: ScrollReassertState = { frameCount: 0, stableFrames: 0 };
    const apply = () => {
      programmaticScroll(() => {
        scroller.scrollTop = target;
      });
      setScrollTop(scroller.scrollTop);
      props.onScrollPosition?.(scroller.scrollTop);
    };
    const verify = () => {
      const decision = nextScrollReassert(
        state,
        scroller.scrollTop === target,
        userScrollIntentVersion !== intentVersion,
      );
      state = decision.state;
      if (decision.reapply) apply();
      if (decision.scheduleNext) {
        restoreFrame = requestAnimationFrame(verify);
      } else {
        restoreFrame = 0;
      }
    };

    apply();
    restoreFrame = requestAnimationFrame(verify);
  };

  const processScroll = () => {
    const top = scroller.scrollTop;
    setScrollTop(top);
    props.onScrollPosition?.(top);
    if (!props.active) return;
    props.onPassed({
      rows: rows(),
      top,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      userInitiated: userScrolling && !programmaticScrolling,
    });
    if (
      shouldLoadNextPage(
        props.model.hasMore,
        top,
        scroller.clientHeight,
        scroller.scrollHeight,
      )
    )
      props.onReachedEnd();
    if (
      pageFocus &&
      Math.abs(
        top -
          Math.min(
            pageFocus.top,
            scroller.scrollHeight - scroller.clientHeight,
          ),
      ) < 1
    )
      finishPageFocus();
  };

  const onScroll = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(processScroll);
    window.clearTimeout(scrollIdle);
    scrollIdle = window.setTimeout(() => {
      userScrolling = false;
    }, 180);
  };

  onMount(() => {
    const observer = new ResizeObserver(updateViewport);
    observer.observe(scroller);
    updateViewport();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", noteUserScroll, { passive: true });
    scroller.addEventListener("pointerdown", stopPageScroll, { passive: true });
    scroller.addEventListener("touchstart", stopPageScroll, { passive: true });
    scroller.addEventListener("touchmove", noteUserScroll, { passive: true });
    scroller.addEventListener("touchstart", onPullStart, { passive: true });
    scroller.addEventListener("touchmove", onPullMove, { passive: false });
    scroller.addEventListener("touchend", onPullEnd, { passive: true });
    scroller.addEventListener("touchcancel", onPullEnd, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    const restoredTop = Math.max(0, props.layout.initialScrollTop ?? 0);
    if (restoredTop > 0) {
      restoreFrame = requestAnimationFrame(() => {
        restoreFrame = 0;
        reassertScrollTarget(restoredTop);
      });
    }
    onCleanup(() => {
      props.onScrollPosition?.(scroller.scrollTop);
      stopPageScroll();
      cancelAnimationFrame(landingFrame);
      observer.disconnect();
      scroller.removeEventListener("pointerdown", stopPageScroll);
      scroller.removeEventListener("touchstart", stopPageScroll);
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", noteUserScroll);
      scroller.removeEventListener("touchmove", noteUserScroll);
      scroller.removeEventListener("touchstart", onPullStart);
      scroller.removeEventListener("touchmove", onPullMove);
      scroller.removeEventListener("touchend", onPullEnd);
      scroller.removeEventListener("touchcancel", onPullEnd);
      window.removeEventListener("keydown", onKeyDown);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(programmaticFrame);
      cancelScrollRestore();
      window.clearTimeout(scrollIdle);
      window.clearTimeout(longPressTimer);
      window.clearTimeout(pressTimer);
      window.clearTimeout(refreshNoticeTimer);
    });
  });

  let currentScrollToTopKey = props.layout.scrollToTopKey;
  createEffect(() => {
    const nextKey = props.layout.scrollToTopKey;
    if (!scroller || nextKey === currentScrollToTopKey) return;
    stopPageScroll();
    currentScrollToTopKey = nextKey;
    endRequested = false;
    const target = Math.max(0, props.layout.scrollTarget);
    reassertScrollTarget(target);
  });

  // `layout` is rebuilt whenever any of its fields changes, so compare the key
  // itself, as for scrollToTopKey.
  let currentCursorFocusKey = props.layout.cursorFocusKey;
  createEffect(() => {
    const nextKey = props.layout.cursorFocusKey;
    if (nextKey === currentCursorFocusKey) return;
    currentCursorFocusKey = nextKey;
    const id = untrack(() => props.focusedID);
    if (id) focusElement(id);
  });

  let currentCursorFocusInPlaceKey = props.layout.cursorFocusInPlaceKey;
  createEffect(() => {
    const nextKey = props.layout.cursorFocusInPlaceKey;
    if (nextKey === currentCursorFocusInPlaceKey) return;
    currentCursorFocusInPlaceKey = nextKey;
    const id = untrack(() => props.focusedID);
    if (id) focusNextFrame(id);
  });

  createEffect(() => {
    const viewport = viewportHeight();
    // A tall story lead must not hide an empty or incomplete grid page. The
    // justified layout can withhold a trailing run until the next page arrives.
    if (
      props.active &&
      shouldLoadToFillViewport(props.model.hasMore, gridEndTop(), viewport)
    )
      props.onReachedEnd();
  });

  createEffect(
    on(
      () => props.active,
      (active) => {
        if (active) processScroll();
        else stopPageScroll();
      },
      { defer: true },
    ),
  );

  const continueToEnd = () => {
    if (!scroller || !endRequested || !props.active) return;
    programmaticScroll(() => {
      scroller.scrollTop = scroller.scrollHeight;
    });
    if (props.model.hasMore) {
      props.onReachedEnd();
      return;
    }
    endRequested = false;
    requestAnimationFrame(() => endButton?.focus({ preventScroll: true }));
  };

  createEffect(() => {
    layoutKey();
    props.model.hasMore;
    if (endRequested) requestAnimationFrame(continueToEnd);
  });

  // Build navigation geometry only when needed, once per layout.
  const navigation = createMemo(() => {
    const current = rows();
    let rects: ReturnType<typeof cellRects> | undefined;
    return {
      get rects() {
        rects ??= cellRects(current);
        return rects;
      },
    };
  });
  const move = (direction: LayoutDirection) => {
    const rect = nearestCellRect(
      navigation().rects,
      props.focusedID,
      direction,
    );
    if (!rect) return;
    const id = rect.id;
    endRequested = false;
    props.actions.onFocus(id);
    programmaticScroll(() => {
      scroller.scrollTop = cellLandingTop(
        rect,
        scroller.scrollTop,
        scroller.clientHeight,
      );
      // Mount a destination outside the current virtual window before focusing it.
      setScrollTop(scroller.scrollTop);
    });
    focusNextFrame(id);
  };

  // Focus follows the Cursor a frame later, once its cell has mounted. A
  // Headline that takes focus takes the Cursor, so one the Cursor has already
  // left is passed over, or it would pull the Cursor back (#243).
  const focusNextFrame = (id: string) => {
    requestAnimationFrame(() => {
      if (props.focusedID === id)
        focusControl(id)?.focus({ preventScroll: true });
    });
  };

  const focusControl = (id: string) => {
    const target = scroller.querySelector<HTMLElement>(
      `[data-focus-id="${CSS.escape(id)}"], [data-item-id="${CSS.escape(id)}"]`,
    );
    return target?.matches("button, a")
      ? target
      : target?.querySelector<HTMLElement>(".story-lead, .cell-main");
  };

  const finishPageFocus = () => {
    const pending = pageFocus;
    pageFocus = undefined;
    if (!pending || !props.active || sheetItem()) return;
    const viewport = scroller.getBoundingClientRect();
    const controls = Array.from(
      scroller.querySelectorAll<HTMLElement>(
        ".cell-main, .story-lead, .story-headline",
      ),
    ).filter((control) => control.getClientRects().length > 0);
    const rects = controls.map((control) => {
      const owner = control.closest<HTMLElement>(
        "[data-focus-id], [data-item-id]",
      );
      const rect = control.getBoundingClientRect();
      return {
        id: owner?.dataset.focusId ?? owner?.dataset.itemId ?? "",
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        centerX: (rect.left + rect.right) / 2,
        centerY: (rect.top + rect.bottom) / 2,
      };
    });
    const id = nearestPageCell(
      rects,
      viewport.left + pending.x,
      viewport.top + pending.y,
      viewport.top,
      viewport.bottom,
    );
    if (!id) return;
    props.actions.onFocus(id);
    focusControl(id)?.focus({ preventScroll: true });
  };

  const mountedCell = (id: string) =>
    scroller.querySelector<HTMLElement>(
      `[data-focus-id="${CSS.escape(id)}"], [data-item-id="${CSS.escape(id)}"]`,
    );

  // The grid mounts only the cells near its scroll, so a cell far from it,
  // such as the last Item of a long reader walk, has no element to focus: the
  // grid scrolls to its place in the layout first, then focuses it once it
  // mounts, however many frames that takes up to `CELL_LANDING_WAIT_MS`. A
  // Cursor that moves on, or a scroll of the user's, ends the wait (#203).
  let landingFrame = 0;
  const focusElement = (id: string) => {
    endRequested = false;
    props.actions.onFocus(id);
    cancelAnimationFrame(landingFrame);
    const intentVersion = userScrollIntentVersion;
    const deadline = performance.now() + CELL_LANDING_WAIT_MS;
    const land = () => {
      if (props.focusedID !== id || userScrollIntentVersion !== intentVersion)
        return;
      programmaticScroll(() => {
        if (!mountedCell(id)) {
          const rect = navigation().rects.find(
            (candidate) => candidate.id === id,
          );
          if (rect) {
            scroller.scrollTop = cellLandingTop(
              rect,
              scroller.scrollTop,
              scroller.clientHeight,
            );
            setScrollTop(scroller.scrollTop);
          }
        }
        const target = mountedCell(id);
        if (!target) {
          if (performance.now() < deadline)
            landingFrame = requestAnimationFrame(land);
          return;
        }
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
        focusControl(id)?.focus({ preventScroll: true });
      });
    };
    landingFrame = requestAnimationFrame(land);
  };

  const focusedEntry = () =>
    frontSequence().find((entry) => entry.id === props.focusedID);

  const focused = () =>
    focusedEntry()?.item ??
    props.model.items.find((item) => item.item_id === props.focusedID) ??
    props.model.items[0];

  const focusedStory = () => {
    const storyID = focusedEntry()?.storyID;
    return storyID
      ? storyList().find((story) => story.story_id === storyID)
      : undefined;
  };

  const goHome = () => {
    endRequested = false;
    const first = frontSequence()[0]?.id ?? rows()[0]?.cells[0]?.item.item_id;
    if (first && isStoryCursorID(first)) {
      programmaticScroll(() => {
        scroller.scrollTop = 0;
      });
      focusElement(first);
      return;
    }
    if (first) props.actions.onFocus(first);
    programmaticScroll(() => {
      scroller.scrollTop = 0;
      scroller.focus({ preventScroll: true });
    });
  };

  onMount(() => {
    props.onHomeReady?.(() => {
      setKeyboardFocus(true);
      stopPageScroll();
      goHome();
    });
    onCleanup(() => props.onHomeReady?.(undefined));
  });

  const goEnd = () => {
    endRequested = true;
    continueToEnd();
  };

  const finishAndClear = () => {
    // Undo restores the position the clear snapshots. Record it now: a scroll
    // event's position reaches the session only on the next frame (#58).
    props.onScrollPosition?.(scroller.scrollTop);
    props.onFinishAndClear();
    requestAnimationFrame(() => scroller.focus({ preventScroll: true }));
  };

  const openPrimary = (item: Item) => {
    const route = redditPrimaryRoute(item);
    if (route.kind === "external") {
      props.actions.onExternalOpen(item);
      window.open(route.url, "_blank", "noopener,noreferrer");
      return;
    }
    props.actions.onOpen(item);
  };

  const openStoryLead = (story: Story) => {
    const lead = story.items[0];
    if (!lead) return;
    if (suppressOpenID === lead.item_id) {
      suppressOpenID = "";
      return;
    }
    props.actions.onOpenStoryLead?.(story);
  };

  const openFocused = (item: Item) => {
    const entry = focusedEntry();
    const story = focusedStory();
    const route = redditPrimaryRoute(item);
    if (entry?.kind === "story" && story && route.kind !== "external") {
      openStoryLead(story);
      return;
    }
    openPrimary(item);
  };

  const openDiscussion = (item: Item) => {
    props.actions.onDiscussion(item);
    window.open(item.url, "_blank", "noopener,noreferrer");
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      isEditingTarget(event.target)
    ) {
      return;
    }
    if (
      !props.active &&
      !(sheetItem() && keyOwnership().owner === "action-sheet")
    )
      return;
    if (event.key === "Escape") imageRequest?.abort();
    setKeyboardFocus(true);
    // The sheet's own Escape closes it.
    if (sheetItem()) return;
    if (!props.active || event.metaKey || event.ctrlKey || event.altKey) return;
    if (controlKeepsKey(event)) return;
    const item = focused();
    if (
      event.key === "ContextMenu" ||
      (event.key === "F10" && event.shiftKey)
    ) {
      const story = focusedStory();
      const lead = story?.items[0] ?? item;
      if (lead) openSheet(lead, story);
      event.preventDefault();
      return;
    }
    const command = gridCommand(event.key);
    if (event.repeat && (command === "page-down" || command === "page-up")) {
      event.preventDefault();
      return;
    }
    stopPageScroll();
    if (!command) {
      return;
    }
    switch (command) {
      case "page-down":
      case "page-up": {
        noteUserScroll();
        const direction = command === "page-up" || event.shiftKey ? -1 : 1;
        const maxTop = Math.max(
          0,
          scroller.scrollHeight - scroller.clientHeight,
        );
        const top = Math.max(
          0,
          Math.min(
            maxTop,
            direction === 1
              ? nextGridPageTop(
                  rows(),
                  scroller.scrollTop,
                  scroller.clientHeight,
                )
              : previousGridPageTop(
                  rows(),
                  scroller.scrollTop,
                  scroller.clientHeight,
                ),
          ),
        );
        // Do not restart an animation against a boundary (including subpixel rounding).
        if (Math.abs(top - scroller.scrollTop) < 1) break;
        const viewport = scroller.getBoundingClientRect();
        const focusedRect = focusControl(
          props.focusedID,
        )?.getBoundingClientRect();
        pageFocus = {
          top,
          x: focusedRect
            ? (focusedRect.left + focusedRect.right) / 2 - viewport.left
            : viewport.width / 2,
          y: focusedRect
            ? Math.max(
                0,
                Math.min(
                  viewport.height,
                  (focusedRect.top + focusedRect.bottom) / 2 - viewport.top,
                ),
              )
            : viewport.height / 2,
        };
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          scroller.scrollTo({ behavior: "instant", top });
        } else {
          cancelPageScroll = animatePageScroll(scroller, top);
        }
        break;
      }
      case "down":
        move("down");
        break;
      case "up":
        move("up");
        break;
      case "left":
        move("left");
        break;
      case "right":
        move("right");
        break;
      case "open":
        if (item) openFocused(item);
        break;
      case "like": {
        const lead = focusedStory()?.items[0] ?? item;
        if (lead && props.model.cell(lead).signal)
          props.actions.onSignal(lead, lead.signal === 1 ? 0 : 1);
        break;
      }
      case "dislike": {
        const lead = focusedStory()?.items[0] ?? item;
        if (lead && props.model.cell(lead).bury)
          props.actions.onSignal(lead, lead.signal === -1 ? 0 : -1);
        break;
      }
      case "heart":
        if (item) props.actions.onHeart(item);
        break;
      case "read":
        if (item && !props.model.archive) {
          const story =
            focusedEntry()?.kind === "story" ? focusedStory() : undefined;
          if (story) props.actions.onToggleStoryRead?.(story);
          else props.actions.onToggleRead(item);
        }
        break;
      case "mark-below":
        if (item && !props.model.archive) {
          const storyID = focusedEntry()?.storyID;
          if (storyID) props.actions.onMarkStoryBelow?.(storyID);
          else props.actions.onMarkBelow(item);
        }
        break;
      case "headlines":
        if (!event.repeat) toggleHeadlines();
        break;
      case "end":
        goEnd();
        break;
      case "home":
        goHome();
        break;
      case "undo":
        // What it undoes, in the live grid or the Archive, is App's (#141).
        props.actions.onUndo();
        break;
      case "copy":
        if (item) props.actions.onCopy(item);
        break;
      case "send": {
        const lead = focusedStory()?.items[0] ?? item;
        if (lead && props.sendLabel) props.actions.onSend?.(lead);
        break;
      }
      case "image":
        if (item) void openPeek(item);
        break;
      case "original":
        if (item) props.actions.onOriginal(item);
        break;
      case "similar":
        if (item) props.actions.onSimilar(item);
        break;
      case "order":
        if (!props.model.archive) props.actions.onToggleOrder();
        break;
    }
    event.preventDefault();
  };

  return (
    <div
      class="grid-scroll"
      data-grid-images={imagesEnabled ? "on" : "off"}
      data-layout-width={width()}
      data-layout-height={viewportHeight()}
      onPointerMove={pointerMoved}
      onPointerDown={() => {
        setKeyboardFocus(false);
        pageFocus = undefined;
      }}
      classList={{
        "refined-grid": true,
        "mobile-refined-grid": mobile(),
        // The Cursor keeps its place under an Overlay but draws no ring
        // there, or the ring halos through the scrim.
        "keyboard-focus": keyboardFocus() && !overlayOnTop(),
        "reader-underlay": props.reader.readerOpen,
        "reader-underlay-dragging": props.reader.readerDragging,
        "reader-underlay-in-place": props.reader.readerUnderlayInPlace,
      }}
      style={{ "--reader-reveal": props.reader.readerReveal }}
      ref={scroller}
      tabindex="-1"
    >
      <span class="sr-only" role="status">
        {refreshState() === "landed"
          ? `${refreshCount()} new`
          : refreshState() === "up-to-date"
            ? "up to date"
            : ""}
      </span>
      <Show when={refreshState() !== "idle"}>
        <div
          class="pull-refresh"
          classList={{
            fetching: refreshState() === "fetching",
            ready: refreshState() === "ready",
            tracking: pullTracking(),
          }}
          // Centred in the gap the pull opens above the grid, at least 44px.
          style={{
            translate: `0 ${(Math.max(pullDistance(), 44) - 44) / 2}px`,
          }}
        >
          <Show
            when={
              refreshState() === "pulling" ||
              refreshState() === "ready" ||
              refreshState() === "fetching"
            }
          >
            <svg viewBox="0 0 20 20" aria-label="Checking for new items">
              <circle
                cx="10"
                cy="10"
                r="8"
                style={{
                  "stroke-dashoffset": `${50.27 * (1 - Math.min(1, pullDistance() / PULL_THRESHOLD))}`,
                }}
              />
            </svg>
          </Show>
          <Show when={refreshState() === "up-to-date"}>
            <span>up to date</span>
          </Show>
          <Show when={refreshState() === "landed"}>
            <button
              type="button"
              onClick={() => {
                clearRefreshNotice();
              }}
            >
              {refreshCount()} new
            </button>
          </Show>
        </div>
      </Show>
      <div
        class="virtual-canvas"
        classList={{ "pull-tracking": pullTracking() }}
        style={{
          // The grid's end clears the Dock while Docked (styles.css).
          height: props.model.hasMore
            ? `${canvasHeight()}px`
            : `calc(${canvasHeight()}px + var(--grid-end-clear, 0px))`,
          transform:
            pullDistance() > 0 ? `translateY(${pullDistance()}px)` : undefined,
        }}
      >
        <div class="grid-top-slot" ref={observeTopSlot}>
          {props.topSlot}
          <Show when={props.model.scopeCell} keyed>
            {(model) => (
              <h2 class="scope-cell" title={model.title}>
                <Show when={model.faviconFeed} keyed>
                  {(feed) => (
                    <SourceBadge
                      connector={feed.connector}
                      imageURL={feed.favicon_url}
                      title={model.title}
                      size={mobile() ? 20 : 22}
                    />
                  )}
                </Show>
                <span class="scope-cell__title">{model.title}</span>
                <span class="scope-cell__meta">
                  <Show when={model.count !== undefined} fallback={model.text}>
                    <span
                      class="scope-cell__count"
                      data-zero={model.count === 0}
                    >
                      {model.count?.toLocaleString("en-US")}
                    </span>
                    {model.text.slice(
                      model.count?.toLocaleString("en-US").length,
                    )}
                  </Show>
                </span>
              </h2>
            )}
          </Show>
        </div>
        <For each={[...visibleByKey().keys()]}>
          {(rowKey) => {
            const row = lastKnown(() => visibleByKey().get(rowKey));
            const cellsByKey = createMemo(
              () =>
                new Map(row().cells.map((cell) => [layoutCellKey(cell), cell])),
            );
            return (
              <div
                class="grid-row"
                style={{
                  top: `${row().top + gridCanvasPadding}px`,
                  height: `${row().height}px`,
                }}
              >
                <For each={[...cellsByKey().keys()]}>
                  {(cellKey) => {
                    const cell = lastKnown<LayoutCell>(() =>
                      cellsByKey().get(cellKey),
                    );
                    const story = cell().story;
                    if (story) {
                      const storyID = story.story_id;
                      const liveStory = createMemo(
                        () =>
                          liveStories().get(storyID) ?? cell().story ?? story,
                      );
                      return (
                        <StoryCell
                          archive={archive()}
                          phone={mobile()}
                          story={liveStory()}
                          cell={cell()}
                          row={row()}
                          focusedCell={focusedCell}
                          readContext={readContext()}
                          pressed={pressedCell(storyCursorID(storyID))}
                          onExpand={expandStory}
                          onLeadHeight={recordStoryLeadHeight}
                          onFocus={(id) => {
                            if (!pageFocus) props.actions.onFocus(id);
                          }}
                          onHover={hoverCursor}
                          onOpenLead={openStoryLead}
                          onPreparePeekLead={(story) => {
                            const lead = story.items[0];
                            if (lead) preparePeek(lead);
                          }}
                          onPeekLead={(story) => {
                            const lead = story.items[0];
                            if (!lead) return;
                            props.actions.onFocus(
                              storyCursorID(story.story_id),
                            );
                            void openPeek(lead);
                          }}
                          onOpen={props.actions.onOpen}
                          onExternalOpen={props.actions.onExternalOpen}
                          onHeart={props.actions.onHeart}
                          onSignal={props.actions.onSignal}
                          onApplyFeed={props.actions.onApplyFeed}
                          onMore={(story) => {
                            const lead = story.items[0];
                            if (lead) openSheet(lead, story);
                          }}
                          onLongPressStart={(event, story) => {
                            const lead = story.items[0];
                            if (lead) startLongPress(event, lead, story);
                          }}
                          onLongPressMove={moveLongPressGesture}
                          onLongPressEnd={cancelLongPress}
                        />
                      );
                    }
                    const item = createMemo(
                      () => props.model.members.get(cellKey) ?? cell().item,
                    );
                    const readVisuals = createMemo(() =>
                      gridCell(item(), readContext()),
                    );
                    const expiring = () =>
                      readVisuals().lifetime &&
                      itemExpiryState(item(), clockNow()) !== "none";
                    const label = (host?: string) =>
                      openLabel({
                        title: headlineText(item().title),
                        host,
                        signal: cellSignal(),
                        kept: cellKept(item(), archive()),
                        unread: readVisuals().unreadDot,
                        read: item().read && !archive(),
                        expiry: expiring()
                          ? expirySentence(item().published_ts, clockNow())
                          : undefined,
                      });
                    const cellSignal = () =>
                      readVisuals().signal ? item().signal : 0;
                    const compactCorner = () =>
                      compactExpiry(
                        cell().effectiveSize,
                        mobile(),
                        cell().width,
                      );
                    const signalFresh = createSignalFresh(cellSignal);
                    // The Reason takes an M or L cell's feed line under
                    // hover and the Cursor; an S cell shows none (#181).
                    const reason = createMemo(() =>
                      cell().effectiveSize === "S" ? "" : reasonFor(item()),
                    );
                    const primaryRoute = createMemo(() =>
                      redditPrimaryRoute(item()),
                    );
                    return (
                      <article
                        class="grid-cell"
                        classList={{
                          focused: focusedCell(cellKey),
                          read: readVisuals().dimmed,
                          "is-read": readVisuals().dimmed,
                          "all-items-cell": readContext() === "all-items",
                          "archive-cell": archive(),
                          "text-cell": !item().media_url,
                          "video-cell":
                            item().media_type === "video" ||
                            isVideoItem(item()),
                          "reddit-cell": isRedditItem(item()),
                          [`reddit-${item().post_type ?? "unknown"}`]:
                            isRedditItem(item()),
                          "span-2": cell().span === 2,
                          "tall-hero": cell().tall === true,
                          "hero-cell": row().kind === "hero",
                          "pair-cell": row().kind === "pair",
                          "sub-cell":
                            row().kind === "span" && cell().span !== 2,
                          "compact-cell": row().kind === "compact",
                          [`size-${cell().effectiveSize.toLowerCase()}`]: true,
                          pressed: pressedCell(cellKey),
                        }}
                        style={{
                          left: `${cell().left}px`,
                          top: `${cell().offsetY ?? 0}px`,
                          width: `${cell().width}px`,
                          height: `${cell().height ?? row().height}px`,
                        }}
                        data-signal={cellSignal()}
                        data-signal-fresh={
                          !archive() && signalFresh() ? "" : undefined
                        }
                        data-item-id={item().item_id}
                        onMouseEnter={() => hoverCursor(item().item_id)}
                        onDblClick={() => {
                          if (primaryRoute().kind !== "external")
                            openPrimary(item());
                        }}
                        onPointerDown={(event) => startLongPress(event, item())}
                        onPointerMove={moveLongPressGesture}
                        onPointerUp={cancelLongPress}
                        onPointerCancel={cancelLongPress}
                      >
                        <Show when={item().media_url}>
                          <ResponsiveImage
                            item={item()}
                            sizes={cell().width}
                            alt=""
                            loading="eager"
                            deferUntilVisible
                            maxDimension={768}
                            width={item().media_w}
                            height={item().media_h}
                            onError={(event) =>
                              event.currentTarget
                                .closest(".grid-cell")
                                ?.classList.add("media-failed")
                            }
                          />
                        </Show>
                        <Show when={isVideoItem(item()) && item().media_url}>
                          <VideoPlay
                            label={`Play ${headlineText(item().title)}`}
                            small={cell().effectiveSize === "S"}
                            onPlay={() => {
                              props.actions.onFocus(item().item_id);
                              void openPeek(item());
                            }}
                          />
                        </Show>
                        <div class="cell-scrim" />
                        <SignalMarker
                          value={cellSignal()}
                          kept={item().hearted}
                        />
                        <div class="cell-corner">
                          <Show
                            when={
                              !archive() && !(expiring() && compactCorner())
                            }
                          >
                            <UnreadDot visible={readVisuals().unreadDot} />
                          </Show>
                          {/* An Archive cell shows no Signal, so its Kept
                              marker leads the kept age in one flow; a cell
                              with the compact time-left marker drops the
                              word "kept", which the marker says (#95). */}
                          <Show when={archive() && item().hearted}>
                            <KeptMarker />
                          </Show>
                          <div
                            class="cell-corner-meta"
                            classList={{ "has-expiry": expiring() }}
                          >
                            <Show
                              when={archive()}
                              fallback={
                                <Show
                                  when={expiring()}
                                  fallback={
                                    <span
                                      class="cell-age"
                                      title={publishedDate(item().published_ts)}
                                    >
                                      {relativeTime(item().published_ts)}
                                    </span>
                                  }
                                >
                                  <ExpiryPill
                                    published={item().published_ts}
                                    now={clockNow()}
                                    compact={compactCorner()}
                                    unread={!item().read}
                                  />
                                </Show>
                              }
                            >
                              <span
                                class="cell-age"
                                title={publishedDate(keptAt(item()))}
                              >
                                {`${compactCorner() ? "" : "kept "}${relativeTime(
                                  keptAt(item()),
                                )}`}
                              </span>
                            </Show>
                          </div>
                        </div>
                        <Show when={!archive() && item().hearted}>
                          <KeptMarker />
                        </Show>
                        <Show
                          when={
                            primaryRoute().kind === "external" &&
                            item().external_url
                          }
                          fallback={
                            <span class="cell-main-parts">
                              <button
                                type="button"
                                class="cell-main"
                                onClick={() => {
                                  if (suppressOpenID === item().item_id) {
                                    suppressOpenID = "";
                                    return;
                                  }
                                  openPrimary(item());
                                }}
                                aria-label={label()}
                              />
                              <CellCopy
                                item={item()}
                                unreadDot={readVisuals().unreadDot}
                                archive={archive()}
                                effectiveSize={cell().effectiveSize}
                                reason={reason()}
                                dimmed={readVisuals().dimmed}
                                onUndo={() => props.actions.onSignal(item(), 0)}
                                onApplyFeed={
                                  mobile()
                                    ? undefined
                                    : () => props.actions.onApplyFeed(item())
                                }
                              />
                            </span>
                          }
                        >
                          <span class="cell-main-parts">
                            <a
                              class="cell-main"
                              href={item().external_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() =>
                                props.actions.onExternalOpen(item())
                              }
                              aria-label={label(
                                externalHost(item().external_url),
                              )}
                            >
                              <span class="sr-only">
                                Open {headlineText(item().title)}
                              </span>
                            </a>
                            <CellCopy
                              item={item()}
                              unreadDot={readVisuals().unreadDot}
                              archive={archive()}
                              effectiveSize={cell().effectiveSize}
                              reason={reason()}
                              dimmed={readVisuals().dimmed}
                              onUndo={() => props.actions.onSignal(item(), 0)}
                              onApplyFeed={
                                mobile()
                                  ? undefined
                                  : () => props.actions.onApplyFeed(item())
                              }
                            />
                          </span>
                        </Show>
                        <Show when={isRedditItem(item())}>
                          <a
                            class="reddit-discussion"
                            href={item().url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Discussion on Reddit"
                            data-tooltip="Discussion on Reddit"
                            onClick={(event) => {
                              event.stopPropagation();
                              props.actions.onDiscussion(item());
                            }}
                          >
                            <Icon name="discussion" size={13} />
                          </a>
                        </Show>
                        <Show when={!isVideoItem(item()) || !item().media_url}>
                          <PeekPill
                            item={item()}
                            size={cell().effectiveSize}
                            onPrepare={() => preparePeek(item())}
                            onPeek={() => {
                              props.actions.onFocus(item().item_id);
                              void openPeek(item());
                            }}
                          />
                        </Show>
                        <SignalActions
                          item={item()}
                          size={cell().effectiveSize}
                          archive={archive()}
                          onSignal={props.actions.onSignal}
                          onHeart={props.actions.onHeart}
                          onMore={() => openSheet(item())}
                        />
                      </article>
                    );
                  }}
                </For>
                <Show when={row().shelf?.storyID} keyed>
                  {(storyID) => {
                    const enters = enteringShelf === storyID;
                    const cell = lastKnown<LayoutCell>(() => shelfCell(row()));
                    const shelf = lastKnown(() => row().shelf);
                    const story = lastKnown<Story>(
                      () => liveStories().get(storyID) ?? cell().story,
                    );
                    return (
                      <StoryShelf
                        story={story()}
                        cell={cell()}
                        shelf={shelf()}
                        archive={archive()}
                        readContext={readContext()}
                        enters={enters}
                        focusedCell={focusedCell}
                        onFocus={(id) => {
                          if (!pageFocus) props.actions.onFocus(id);
                        }}
                        onHover={hoverCursor}
                        onOpen={props.actions.onOpen}
                        onExternalOpen={props.actions.onExternalOpen}
                        onReveal={(byKey) => revealShelf(row(), byKey)}
                        onClose={() => closeShelf(storyID)}
                      />
                    );
                  }}
                </Show>
              </div>
            );
          }}
        </For>
        <Show when={shouldShowEndCard(props.model.hasMore)}>
          <section
            class="end-of-feed"
            classList={{
              "empty-grid": props.model.entries.length === 0,
              "finish-card":
                !props.model.archive &&
                props.model.unreadOnly &&
                props.model.entries.length > 0,
              "finish-card--all-read":
                !props.model.archive &&
                props.model.unreadOnly &&
                props.model.entries.length > 0 &&
                props.model.unreadCount === 0,
              "closed-empty": Boolean(closedEmpty()),
              "closed-empty--centered": Boolean(closedEmpty()?.centered),
              "closed-empty--pending":
                Boolean(closedEmpty()?.centered) && props.pendingNewCount > 0,
              "no-action": !showEndAction(),
            }}
            style={{
              top: `${endTop()}px`,
              "min-height": closedEmpty()?.centered
                ? `${Math.max(viewportHeight(), width() < 520 ? 474 : 520)}px`
                : closedEmpty()
                  ? undefined
                  : `calc(${viewportHeight()}px + var(--grid-end-clear, 0px))`,
            }}
          >
            <div>
              <Show
                when={!closedEmpty()}
                fallback={
                  <>
                    <i class="empty-mark" aria-hidden="true" />
                    <h2>{closedEmpty()?.heading}</h2>
                    <p>{closedEmpty()?.body}</p>
                    <div class="empty-actions">
                      <For each={closedEmpty()?.actions}>
                        {(action) => (
                          <button
                            type="button"
                            aria-keyshortcuts={
                              action.key === "Esc" ? "Escape" : action.key
                            }
                            onClick={action.run}
                          >
                            {action.label}
                            <Show when={action.key}>
                              <span class="empty-key" aria-hidden="true">
                                {action.key}
                              </span>
                            </Show>
                          </button>
                        )}
                      </For>
                    </div>
                  </>
                }
              >
                <Show
                  when={props.model.archive}
                  fallback={
                    <Show
                      when={props.model.unreadOnly}
                      fallback={
                        <>
                          <h2>You&apos;re all caught up</h2>
                          <p>Everything currently loaded is behind you.</p>
                        </>
                      }
                    >
                      <Show
                        when={props.model.entries.length > 0}
                        fallback={
                          <>
                            <i class="empty-mark" aria-hidden="true" />
                            <h2>You&apos;re all caught up</h2>
                            <p>
                              Unread is empty. Anything that arrives from here
                              on shows up at the top.
                            </p>
                          </>
                        }
                      >
                        <Show
                          when={showEndMarkAction()}
                          fallback={
                            <div class="finish-card__copy finish-card__variant">
                              <h2>
                                <i
                                  class="finish-card__mark"
                                  aria-hidden="true"
                                />
                                All caught up — everything here is already read
                              </h2>
                              <p>
                                Clearing marks nothing — it just empties the
                                grid.
                                <span class="finish-card__hint">
                                  {" "}
                                  New arrivals come back as a pill.
                                </span>
                              </p>
                            </div>
                          }
                        >
                          <div class="finish-card__copy finish-card__variant">
                            <h2>Everything loaded is behind you</h2>
                            {/* No count: what is left is not debt
                                (PRODUCT Principle 1, #98). */}
                            {/* Clear marks nothing Read by itself, so the body
                                says this button does both (GLOSSARY, #184). */}
                            <p>
                              This marks the rest Read and Clears the grid.
                              <span class="finish-card__hint">
                                {" "}
                                New Items show as they arrive.
                              </span>
                            </p>
                          </div>
                        </Show>
                        <Show when={showEndAction()}>
                          <button
                            ref={endButton}
                            type="button"
                            onClick={finishAndClear}
                          >
                            <Show
                              when={showEndMarkAction()}
                              fallback={
                                <span class="finish-card__button-label">
                                  Clear grid
                                </span>
                              }
                            >
                              <span class="finish-card__button-label">
                                Mark the rest read &amp; clear
                              </span>
                            </Show>
                          </button>
                        </Show>
                      </Show>
                    </Show>
                  }
                >
                  <small>END OF ARCHIVE</small>
                  <h2>That&apos;s everything you&apos;ve kept</h2>
                  <p>
                    {props.model.items.length}{" "}
                    {props.model.items.length === 1 ? "Item" : "Items"}
                    {oldestHeartMonth(props.model.items)
                      ? `, oldest kept in ${oldestHeartMonth(props.model.items)}`
                      : ""}
                    . Nothing here expires.
                  </p>
                </Show>
              </Show>
            </div>
          </section>
        </Show>
      </div>
      <Show when={lightbox()}>
        {(state) => (
          <Lightbox
            images={state().images}
            initialIndex={state().index}
            setArriving={state().setArriving}
            title={state().item.title}
            origin={imageOrigin}
            mayAnimate={props.peekMayAnimate}
            onClose={closePeek}
            onOpenReader={
              redditPrimaryRoute(state().item).kind === "external"
                ? undefined
                : () => {
                    const item = state().item;
                    closePeek(false);
                    props.actions.onFlip(item);
                  }
            }
          />
        )}
      </Show>
      <Show when={sheetItem()} keyed>
        {(item) => (
          <ItemSheet
            item={item}
            eligible={props.model.cell(item)}
            mayAnimate={props.sheetMayAnimate}
            returnFocus={() => focusControl(props.focusedID)}
            onClose={closeSheet}
            onSignal={(value) => props.actions.onSignal(item, value)}
            onHeart={() => props.actions.onHeart(item)}
            onSimilar={() => props.actions.onSimilar(item)}
            onCopy={() => props.actions.onCopy(item)}
            // A Story shows no Reason, for now (#181).
            reason={sheetStory() ? undefined : reasonFor(item)}
            context={
              <Show when={sheetStory()} keyed>
                {(story) => (
                  <>
                    {story.source_count}{" "}
                    {story.source_count === 1 ? "source" : "sources"} ·{" "}
                  </>
                )}
              </Show>
            }
            lead={
              <>
                <Show when={sheetStory()} keyed>
                  {(story) => {
                    const headlines = sheetHeadlineSlice(story);
                    return (
                      <Show when={story.items.length > 1}>
                        <div class="sheet-headlines">
                          <For each={headlines.items}>
                            {(headline) => {
                              const repeats = repeatsLeadHeadline(
                                story.items[0].title,
                                headline.title,
                              );
                              return (
                                <button
                                  type="button"
                                  class="sheet-headline"
                                  classList={{
                                    read: props.model.cell(headline).dimmed,
                                    "related-also": repeats,
                                  }}
                                  aria-label={`Open ${headlineText(headline.title)}`}
                                  onClick={() =>
                                    runSheetAction(() =>
                                      props.actions.onOpen(headline),
                                    )
                                  }
                                >
                                  <RelatedCoverage
                                    repeats={repeats}
                                    item={headline}
                                    age={relativeTime(headline.published_ts)}
                                  />
                                </button>
                              );
                            }}
                          </For>
                          <Show when={headlines.remaining > 0}>
                            <button
                              type="button"
                              class="sheet-headline sheet-headline-more"
                              onClick={() =>
                                runSheetAction(() =>
                                  props.actions.onOpenStoryLead?.(story),
                                )
                              }
                            >
                              +{headlines.remaining} more
                            </button>
                          </Show>
                        </div>
                      </Show>
                    );
                  }}
                </Show>
                <Show when={sheetStory() && !props.model.archive}>
                  <button
                    type="button"
                    onClick={() => {
                      const story = sheetStory();
                      if (story)
                        runSheetAction(() =>
                          props.actions.onToggleStoryRead?.(story),
                        );
                    }}
                  >
                    <Icon name="check" size={20} />
                    {sheetStory()?.items.some((member) => !member.read)
                      ? "Mark read"
                      : "Mark unread"}
                  </button>
                </Show>
                <Show
                  when={
                    isVideoItem(item) ||
                    item.has_body ||
                    (item.media_url &&
                      item.media_type !== "video" &&
                      item.post_type !== "video")
                  }
                >
                  <button
                    type="button"
                    onClick={() => runSheetAction(() => void openPeek(item))}
                  >
                    <Icon name="expand" size={20} />
                    {isVideoItem(item) ? "Play" : "View images"}
                  </button>
                </Show>
                <Show when={!isRedditItem(item)}>
                  <button
                    type="button"
                    onClick={() =>
                      runSheetAction(() => props.actions.onOriginal(item))
                    }
                  >
                    <Icon name="open-original" size={20} />
                    Open original
                  </button>
                </Show>
                <Show when={isRedditItem(item) && item.external_url}>
                  <button
                    type="button"
                    onClick={() =>
                      runSheetAction(() => {
                        props.actions.onExternalOpen(item);
                        window.open(
                          item.external_url,
                          "_blank",
                          "noopener,noreferrer",
                        );
                      })
                    }
                  >
                    <Icon name="open-original" size={20} />
                    Open linked site
                  </button>
                </Show>
                <Show when={isRedditItem(item)}>
                  <button
                    type="button"
                    onClick={() => runSheetAction(() => openDiscussion(item))}
                  >
                    <Icon name="discussion" size={20} />
                    Open discussion
                  </button>
                </Show>
              </>
            }
            middle={
              <Show when={!props.model.archive}>
                <button
                  type="button"
                  onClick={() =>
                    runSheetAction(() => props.actions.onApplyFeed(item))
                  }
                >
                  <Icon name="scope-filter" size={20} />
                  Show only {gridSourceName(item)}
                </button>
              </Show>
            }
            tail={
              <Show when={props.sendLabel}>
                {(label) => (
                  <button
                    type="button"
                    onClick={() =>
                      runSheetAction(() => props.actions.onSend?.(item))
                    }
                  >
                    <Icon name="send" size={20} />
                    {label()}
                  </button>
                )}
              </Show>
            }
          />
        )}
      </Show>
    </div>
  );
}

/** A video's Play, centred in the part of the photo above the title and
 * below the top band, so it sits on neither the title nor the band's
 * controls: centred on the photo, it covered a phone two-up cell's title
 * (#95). Where that part is shorter than the Play, as on a phone, whose
 * titles start a few dozen pixels down, it takes the Peek's place in the
 * band, which a video cell, whose Play opens the Peek, leaves free. */
function VideoPlay(props: { label: string; small: boolean; onPlay(): void }) {
  let button!: HTMLButtonElement;
  const [top, setTop] = createSignal<number>();
  onMount(() => {
    const cell = button.parentElement;
    if (!cell) return;
    // The title's top moves with its wrap and the cell's size.
    const measure = () => {
      const copy = cell.querySelector<HTMLElement>(".cell-copy");
      const title = copy?.querySelector<HTMLElement>("h2");
      const titleTop =
        copy && title ? copy.offsetTop + title.offsetTop : cell.clientHeight;
      // The band's depth, the clearance a text-only title takes under it.
      const band =
        Number.parseFloat(
          getComputedStyle(cell).getPropertyValue("--cell-badge-clear"),
        ) || 0;
      // The Play's own size over the photo, from its CSS, with 8px of air
      // above and below it.
      const size =
        Number.parseFloat(
          getComputedStyle(button).getPropertyValue("--video-play-size"),
        ) || 0;
      const room = size + 16;
      setTop(titleTop - band >= room ? (band + titleTop) / 2 : undefined);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(cell);
    // The Signal line makes its room in the copy's padding, which moves the
    // title without resizing the copy's content box (#186).
    const copy = cell.querySelector(".cell-copy");
    if (copy) observer.observe(copy, { box: "border-box" });
    onCleanup(() => observer.disconnect());
  });
  const inBand = () => top() === undefined;
  return (
    <button
      ref={button}
      type="button"
      class="video-play"
      data-place={inBand() ? "band" : "photo"}
      style={{ top: inBand() ? undefined : `${top()}px` }}
      aria-label={props.label}
      onPointerDown={(event) => event.stopPropagation()}
      onDblClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        props.onPlay();
      }}
    >
      <Icon name="play" size={inBand() ? 16 : props.small ? 20 : 24} filled />
    </button>
  );
}

/** When an Archive Item was Kept, or else published. */
function keptAt(item: Item) {
  return item.hearted_ts || item.published_ts;
}

export function CellCopy(props: {
  item: Item;
  unreadDot: boolean;
  archive: boolean;
  effectiveSize: "S" | "M" | "L";
  /** The Reason, which takes the feed line's place under hover and the
   * Cursor where the line holds it whole; none on an S cell or a Story
   * (#181). */
  reason: string | undefined;
  dimmed?: boolean;
  /** Makes the feed name a Scope target; withheld on a phone, where Scope
   * by Feed is in the long-press sheet (#97). */
  onApplyFeed?(): void;
  story?: boolean;
  /** An M Story's Source count, which ends its feed line (#84, #87). */
  sourceCount?: number;
  onUndo?(): void;
}) {
  const reddit = () => isRedditItem(props.item);
  const domain = () =>
    props.item.post_type === "link"
      ? externalHost(props.item.external_url)
      : "";
  // Text-only cells, M Stories among them, give their spare height to the summary.
  const textOnly = () => !props.item.media_url;
  let meta!: HTMLDivElement;
  createLineFit(
    () => meta,
    "data-reason",
    ["whole", "none"],
    (line) => fitsWhole(line.querySelector(".cell-reason")),
    () => props.reason,
  );
  return (
    <div class="cell-copy">
      <h2 dir="auto" classList={{ read: props.dimmed }}>
        {headlineText(props.item.title)}
      </h2>
      <Show when={reddit() && domain()}>
        <div class="reddit-domain">{domain()}</div>
      </Show>
      <Show
        when={
          (textOnly() || props.effectiveSize !== "S") &&
          props.item.summary &&
          (!reddit() || props.item.post_type === "text")
        }
      >
        <Show when={textOnly()} fallback={<p>{props.item.summary}</p>}>
          <FittedSummary text={props.item.summary ?? ""} />
        </Show>
      </Show>
      <div class="cell-meta" ref={meta}>
        <Show when={!props.archive}>
          <UnreadDot visible={props.unreadDot} />
        </Show>
        <SourceBadge
          connector={props.item.connector}
          imageURL={props.item.favicon_url}
          title={props.item.feed_title}
          size={16}
        />
        <Show
          when={!props.archive && props.onApplyFeed}
          fallback={<span class="cell-feed">{gridSourceName(props.item)}</span>}
        >
          <button
            type="button"
            class="cell-feed cell-feed-filter"
            aria-label={`Scope to ${gridSourceName(props.item)}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              props.onApplyFeed?.();
            }}
          >
            {gridSourceName(props.item)}
          </button>
        </Show>
        <Show when={props.sourceCount}>
          {(count) => (
            <small
              class="cell-source-count"
              role="img"
              aria-label={`${count()} sources`}
            >
              <Icon name="stack" size={13} />
              <b>{count()}</b>
            </small>
          )}
        </Show>
        <Show
          when={props.archive}
          fallback={
            <span class="refined-age">
              <span class="age-separator">· </span>
              {relativeTime(props.item.published_ts)}
            </span>
          }
        >
          <KeptAge at={keptAt(props.item)} />
        </Show>
        <Show when={props.item.read && !props.archive}>
          <ReadMark />
        </Show>
        <Show when={props.reason}>
          <span class="cell-reason">{props.reason}</span>
        </Show>
      </div>
      <Show
        when={
          !props.archive &&
          props.effectiveSize !== "S" &&
          !props.dimmed &&
          props.item.signal !== 0
        }
      >
        <div class="why-hint has-signal">
          <SignalWhy
            value={props.item.signal}
            story={props.story}
            onUndo={() => props.onUndo?.()}
          />
        </div>
      </Show>
    </div>
  );
}

export function FittedSummary(props: { text: string }) {
  let summary!: HTMLParagraphElement;
  onMount(() => onCleanup(fitSummaryLines(summary)));
  return <p ref={summary}>{props.text}</p>;
}

/** An Archive cell's kept age on its bottom line, which a text-only cell
 * shows, its corner holding the Kept marker alone (#180). Where "kept" would
 * cut the feed name, the age stands alone (`data-kept` on the line), the
 * corner's fitted form (#93, #181). */
function KeptAge(props: { at: string }) {
  let age!: HTMLSpanElement;
  createFeedLineFit(() => age, "data-kept", ["word", "age"]);
  return (
    <span class="refined-age" ref={age}>
      <span class="age-separator">· </span>
      <span class="refined-kept-word">kept </span>
      {relativeTime(props.at)}
    </span>
  );
}

/** A Read cell's "✓ read", which ends its feed line. Where the word would
 * cut the feed name, at any width, the glyph stands alone (`data-read` on
 * the line), and the cell's Open label still says "read" (#98, #181). */
export function ReadMark() {
  let mark!: HTMLSpanElement;
  createFeedLineFit(() => mark, "data-read", ["word", "glyph"]);
  return (
    <span class="refined-read-label" ref={mark}>
      <Icon name="check" size={13} />
      <span class="refined-read-word">read</span>
    </span>
  );
}

export function UnreadDot(props: { visible: boolean }) {
  let exitTimer: number | undefined;
  const [rendered, setRendered] = createSignal(props.visible);
  const [exiting, setExiting] = createSignal(false);

  createEffect(() => {
    const visible = props.visible;
    window.clearTimeout(exitTimer);
    if (visible) {
      setRendered(true);
      setExiting(false);
      return;
    }
    if (!untrack(rendered)) return;
    setExiting(true);
    exitTimer = window.setTimeout(() => {
      setRendered(false);
      setExiting(false);
    }, 140);
  });
  onCleanup(() => window.clearTimeout(exitTimer));

  return (
    <Show when={rendered()}>
      <span class="unread-dot" classList={{ exiting: exiting() }} />
    </Show>
  );
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
});
function publishedDate(value: string): string {
  return dateFormatter.format(new Date(value));
}

function oldestHeartMonth(items: Item[]): string {
  const value = items.at(-1)?.hearted_ts;
  if (!value) return "";
  return new Intl.DateTimeFormat(undefined, { month: "long" }).format(
    new Date(value),
  );
}
