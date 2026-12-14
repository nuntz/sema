import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { Portal, render } from "solid-js/web";
import { isOlderThanThirtyDays } from "../archive";
import { relativeTime, relativeTimeAgo, useClock } from "../clock";
import { AppHeader } from "../components/AppHeader";
import { Icon } from "../components/Icon";
import { TooltipBubble } from "../components/Tooltip";
import { hoursLeft } from "../expiry";
import { feedbackEligibility } from "../feedback";
import { feedName } from "../grid-display";
import { decodeImageWithin } from "../image-decode";
import { createMediaQuery } from "../media-query";
import { readerDeadlineLine } from "../reader-expiry";
import { stripSummaryEcho } from "../reader-item";
import {
  externalHost,
  isRedditGallery,
  isRedditItem,
  type RedditReaderImageSource,
  redditReaderImageSources,
  redditReaderOriginalURL,
  redditSummaryProvenance,
  showsReaderOriginalFallback,
} from "../reddit-item";
import { signalActionLabel } from "../signal-feedback";
import type { Item } from "../types";
import { isVideoItem, videoItemID, videoItemURL } from "../video-item";
import { phoneViewportQuery } from "../viewport";
import {
  type PlaybackState,
  type VideoPlayer as Player,
  videoDwellActive,
} from "../youtube-player";
import { ExpiryPill } from "./ExpiryPill";
import {
  isEditingTarget,
  isFocusedControl,
  isVideoToggleKey,
  readerCommand,
} from "./keyboard";
import { Lightbox } from "./Lightbox";
import { buildLightboxSet, type LightboxImage } from "./lightbox-set";
import { closeOverlay, pushOverlay } from "./overlay-history";
import { animatePageScroll } from "./page-scroll";
import { ResponsiveImage } from "./ResponsiveImage";
import {
  markImageFailed,
  type PreparedReaderBody,
  prepareReaderBody,
} from "./reader-content";
import { mountReaderVideos } from "./reader-videos";
import { SourceBadge } from "./SourceBadge";
import { StorySources } from "./StorySources";
import { keepTabInside } from "./sheet-focus";
import {
  expandToolbar,
  initialToolbarCollapseState,
  updateToolbarCollapse,
} from "./toolbar-collapse";
import {
  beginSwipe,
  moveSwipe,
  panelOffset,
  type SwipeGesture,
  swipeCommit,
  swipeOffset,
} from "./touch-gestures";
import { useSheetDrag } from "./use-sheet-drag";
import { VideoPlayer } from "./VideoPlayer";
import {
  type DescriptionToken,
  parseVideoDescription,
} from "./video-description";

interface ReaderProps {
  loadBody(url: string, signal?: AbortSignal): Promise<string>;
  item: Item;
  active: boolean;
  /** A change moves focus to the article, as opening the reader does (#134). */
  focusKey: number;
  /** Resumes a Flipped or Docked video, with the dwell it already earned. */
  initialPlayback?: { itemID: string; seconds: number; dwellMS?: number };
  archive: boolean;
  hearted: boolean;
  linkActionActive: boolean;
  canPrevious: boolean;
  canNext: boolean;
  closing: boolean;
  /** Came in without its slide-in (input-modality.ts, or a Flip), for the whole visit. */
  enteredInPlace: boolean;
  /** Leaves without its slide-out (input-modality.ts). */
  leavesInPlace: boolean;
  /** Whether the reader's Peek opening or closing now may move (input-modality.ts). */
  lightboxMayAnimate(): boolean;
  /** Whether the More sheet may slide in as it opens (input-modality.ts). */
  sheetMayAnimate(): boolean;
  /** Whether the phone toolbar may move as it collapses or expands now, and
   * the read-progress fill as it follows the scroll (input-modality.ts), as
   * the Tag strip may (#206). */
  toolbarMayAnimate(): boolean;
  onClose(): void;
  onReveal(progress: number, dragging: boolean): void;
  onHome(): void;
  onPrevious(): void;
  onNext(): void;
  onSignal(value: -1 | 0 | 1): void;
  onHeart(): void;
  onCopy(): void;
  /** Names the Send action; absent when the user has no enabled Destination. */
  sendLabel?: string;
  sending?: boolean;
  onSend?(): void;
  onOriginal(): void;
  onSimilar(): void;
  onApplyFeed(): void;
  onRetry(): void;
  /** Try again on a body that didn't load failed again, with why. */
  onReloadFailed(error: unknown): void;
  /** One Member per other Source of the Front Page Story this Item belongs
   * to, the Lead's first; empty outside one, so in Chrono order and in the
   * Archive (#123). */
  storySources: Item[];
  /** Opens a Member named under the byline, as its grid cell would. */
  onOpenMember(item: Item): void;
  onDwell(itemID: string, dwellMS: number): void;
  /** Any Play starting in the reader, so another video can stop. */
  onPlay?(): void;
  /** The lead video was live when the reader left its Item. */
  onDock?(item: Item, seconds: number, dwellMS: number, archive: boolean): void;
}

/** Whether `target` sits in an element, inside the reader's scroller, that can
 * scroll sideways. */
function startsOnSideScroller(target: EventTarget | null, root: Element) {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== root;
    element = element.parentElement
  ) {
    if (element.scrollWidth <= element.clientWidth) continue;
    const overflow = getComputedStyle(element).overflowX;
    if (overflow === "auto" || overflow === "scroll") return true;
  }
  return false;
}

export function Reader(props: ReaderProps) {
  const now = useClock();
  const [playback, setPlayback] = createSignal<{
    itemID: string;
    seconds: number;
  }>();
  const playbackForItem = () =>
    playback()?.itemID === props.item.item_id ? playback() : undefined;
  let player: Player | undefined;
  let playbackState: PlaybackState | "poster" | "loading" | "failed" = "poster";
  const inlinePlayback = new Map<
    Element,
    PlaybackState | "loading" | "failed"
  >();
  let playbackArchive = false;
  let refocusFrame = 0;
  /** A control that goes as it is pressed, such as Play or Try again, takes
   * focus with it; once it has gone, focus returns to the article, not the
   * page, so Tab starts inside the reader (#202). */
  const keepFocusInside = () => {
    cancelAnimationFrame(refocusFrame);
    refocusFrame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!props.closing && (!active || active === document.body))
        article.focus({ preventScroll: true });
    });
  };
  /** Only a start from the Poster is a Play; on a Played video this resumes or seeks. */
  const play = (seconds?: number) => {
    if (!isVideoItem(props.item)) return;
    if (playbackForItem()) {
      player?.play(seconds);
      return;
    }
    props.onPlay?.();
    props.onOriginal();
    keepFocusInside();
    playbackArchive = props.archive;
    playbackState = "loading";
    syncDwell();
    setPlayback({ itemID: props.item.item_id, seconds: seconds ?? 0 });
  };
  createEffect(() => {
    const initial = props.initialPlayback;
    if (initial?.itemID === props.item.item_id && !playbackForItem()) {
      playbackArchive = props.archive;
      playbackState = "loading";
      syncDwell();
      setPlayback(initial);
    }
  });
  let videoCard: HTMLDivElement | undefined;
  const videoMedia = () => (
    <VideoMediaCard
      cardRef={(element) => {
        videoCard = element;
      }}
      item={props.item}
      onOriginal={props.onOriginal}
      onPlay={() => play()}
      playing={!!playbackForItem()}
      renderPlayer={() => (
        <VideoPlayer
          videoID={videoItemID(props.item) || ""}
          title={props.item.title}
          start={playbackForItem()?.seconds ?? 0}
          tabbable={false}
          onOriginal={props.onOriginal}
          onReady={(value) => {
            player = value;
          }}
          onState={(state) => {
            playbackState = state;
            syncDwell();
          }}
        />
      )}
    />
  );

  const showLifetime = () =>
    feedbackEligibility(
      { ...props.item, hearted: props.hearted || props.item.hearted },
      props.archive,
    ).lifetime;
  let article!: HTMLDivElement;
  let articleContent!: HTMLElement;
  let cancelPageScroll = () => {};
  const stopPageScroll = () => cancelPageScroll();
  let heading!: HTMLHeadingElement;
  let readerHeader!: HTMLElement;
  let toolbar!: HTMLElement;
  let moreButton!: HTMLButtonElement;
  let overflowButton: HTMLButtonElement | undefined;
  let overflowMenu: HTMLDivElement | undefined;
  let sheetPanel!: HTMLElement;
  let sheetFirstAction!: HTMLButtonElement;
  const [lightbox, setLightbox] = createSignal<{
    images: LightboxImage[];
    index: number;
  }>();
  const lightboxOpen = () => !!lightbox();
  const [redditImageAttempt, setRedditImageAttempt] =
    createSignal<RedditResolvedImageAttempt>();
  const [body, setBody] = createSignal<PreparedReaderBody>();
  /** The stored body didn't load; Try again fetches it again. */
  const [bodyFailed, setBodyFailed] = createSignal(false);
  const [bodyAttempt, setBodyAttempt] = createSignal(0);
  const [loading, setLoading] = createSignal(
    !!props.item.body_url && props.item.has_body,
  );
  const [progress, setProgress] = createSignal(0);
  const [scrolled, setScrolled] = createSignal(false);
  const [headlineVisible, setHeadlineVisible] = createSignal(true);
  const [overflowOpen, setOverflowOpen] = createSignal(false);
  /** What the reader's live region says: the title of the Item it moved to. */
  const [announcement, setAnnouncement] = createSignal("");
  const [sheetOpen, setSheetOpen] = createSignal(false);
  const [toolbarState, setToolbarState] = createSignal(
    initialToolbarCollapseState(),
  );
  // Whether the toolbar moves as it collapses or expands: in place for a key
  // (PageDown, Space, a key Next), with motion for a wheel or a finger,
  // settled by the input behind each change (#206).
  const [toolbarSlides, setToolbarSlides] = createSignal(true);
  createEffect(
    on(
      () => toolbarState().collapsed,
      () => setToolbarSlides(props.toolbarMayAnimate()),
      { defer: true },
    ),
  );
  // The read-progress fill too: a key that pages the article moves nothing
  // under it, so the fill jumps to its width (#206).
  const [progressSlides, setProgressSlides] = createSignal(true);
  createEffect(
    on(progress, () => setProgressSlides(props.toolbarMayAnimate()), {
      defer: true,
    }),
  );
  const [dragOffset, setDragOffset] = createSignal(0);
  const [panelX, setPanelX] = createSignal(0);
  const [swiping, setSwiping] = createSignal(false);
  // Judgment updates replace the item object without changing article content.
  const bodySource = createMemo(
    () => ({
      itemID: props.item.item_id,
      url: props.item.body_url,
      hasBody: props.item.has_body,
      video: isVideoItem(props.item),
    }),
    undefined,
    {
      equals: (previous, next) =>
        previous?.itemID === next.itemID &&
        previous?.url === next.url &&
        previous?.hasBody === next.hasBody &&
        previous?.video === next.video,
    },
  );
  createEffect(() => {
    if (!props.active || props.closing) stopPageScroll();
  });
  const narrowHeader = createMediaQuery(phoneViewportQuery);
  const showExpiryPill = () =>
    showLifetime() && hoursLeft(props.item.published_ts, now()) <= 48;
  const [secondaryInMore, setSecondaryInMore] = createSignal(false);
  let trackedID = props.item.item_id;
  let dwellMS = 0;
  let activeSince = 0;
  let lastReported = 0;
  let thresholdReported = false;
  let dwellTimer: number | undefined;
  let carryTimer: number | undefined;
  let carryFrame = 0;
  let sheetFocusFrame = 0;
  let toolbarTapTimer: number | undefined;
  let suppressToolbarAction = false;
  let carryingNext = false;
  let swipe: SwipeGesture | undefined;
  /** The next body load is Try again's, so its failure is told. */
  let reloading = false;

  const displaySummary = createMemo(() =>
    stripSummaryEcho(props.item.summary ?? "", props.item.title),
  );
  const headerScrolled = createMemo(() =>
    narrowHeader() ? !headlineVisible() : scrolled(),
  );

  /** Why the reader shows no body, which decides the note and its remedy
   * (#121, R4). An Item stored before ingest flagged Link Items omits
   * `link_item`, so it reads as a failed extraction. */
  const missingBody = (): MissingBody => {
    if (bodyFailed()) return "unloaded";
    if (props.item.link_item === true) return "link";
    return !displaySummary() && props.item.extract_quality === 0
      ? "titles-only"
      : "extraction";
  };
  /** The note a missing body shows and the retry it offers; a Link Item has
   * none, since it never had a body. */
  const missingBodyNote = createMemo(
    (): { sentence: string; retry?: () => void } | undefined => {
      switch (missingBody()) {
        case "link":
          return undefined;
        case "titles-only":
          return {
            sentence:
              "This feed publishes titles only — there was never a body to fetch.",
          };
        case "unloaded":
          return {
            sentence: "The article didn't load.",
            retry: () => {
              reloading = true;
              setBodyAttempt((attempt) => attempt + 1);
              keepFocusInside();
            },
          };
        case "extraction":
          // Only the live grid can ask the server to extract it again.
          return {
            sentence: "Sema couldn't extract this page's text.",
            retry: props.archive ? undefined : props.onRetry,
          };
      }
    },
  );

  const canDwell = (focused = document.hasFocus()) => {
    const states = [playbackState, ...inlinePlayback.values()];
    const visible = document.visibilityState !== "hidden";
    return states.some((state) => state === "playing" || state === "buffering")
      ? visible
      : states.every((state) => videoDwellActive(state, visible, focused));
  };

  const startDwell = () => {
    if (activeSince || !canDwell()) return;
    activeSince = performance.now();
  };

  const pauseDwell = () => {
    if (!activeSince) return;
    dwellMS += performance.now() - activeSince;
    activeSince = 0;
  };

  const currentDwell = () =>
    dwellMS + (activeSince ? performance.now() - activeSince : 0);

  const reportDwell = () => {
    const elapsed = Math.round(currentDwell());
    if (elapsed <= lastReported) return;
    lastReported = elapsed;
    props.onDwell(trackedID, elapsed);
  };

  const seedDwell = () => {
    const initial = untrack(() => props.initialPlayback);
    if (initial?.itemID !== props.item.item_id || !initial.dwellMS) return;
    dwellMS = initial.dwellMS;
    lastReported = initial.dwellMS;
    thresholdReported = initial.dwellMS >= 30_000;
  };

  const handOff = (item: Item) => {
    if (
      !player ||
      playback()?.itemID !== item.item_id ||
      (playbackState !== "playing" && playbackState !== "buffering")
    )
      return;
    props.onDock?.(
      item,
      player.position(),
      Math.round(currentDwell()),
      playbackArchive,
    );
  };

  // Runs before the item effects below reset the lead player's state.
  let leavingItem = props.item;
  createRenderEffect(
    on(
      () => props.item,
      (item) => {
        if (item.item_id !== leavingItem.item_id) handOff(leavingItem);
        leavingItem = item;
      },
      { defer: true },
    ),
  );

  const syncDwell = () => {
    if (canDwell()) startDwell();
    else {
      pauseDwell();
      reportDwell();
    }
  };

  createEffect(() => {
    const itemID = props.item.item_id;
    if (itemID === trackedID) return;
    stopPageScroll();
    pauseDwell();
    reportDwell();
    trackedID = itemID;
    player = undefined;
    playbackState = "poster";
    inlinePlayback.clear();
    setPlayback(undefined);
    dwellMS = 0;
    lastReported = 0;
    thresholdReported = false;
    seedDwell();
    setProgress(0);
    setScrolled(false);
    setHeadlineVisible(true);
    closeMenu();
    setToolbarState(initialToolbarCollapseState());
    if (sheetOpen()) {
      closeOverlay("action-sheet");
      setSheetOpen(false);
    }
    if (!carryingNext) setDragOffset(0);
    if (article) article.scrollTop = 0;
    // Whatever changed the Item, a Next, a key, a swipe or a Story Source,
    // the keys act on its article, as on open, and the change is announced
    // (#202).
    if (!props.closing) article?.focus({ preventScroll: true });
    setAnnouncement(props.item.title);
    startDwell();
  });

  createEffect(() => {
    const source = bodySource();
    bodyAttempt();
    const retried = reloading;
    reloading = false;
    const url = source.url;
    setBody(undefined);
    setBodyFailed(false);
    setLoading(false);
    if (!url || !source.hasBody) return;
    const controller = new AbortController();
    setLoading(true);
    props
      .loadBody(url, controller.signal)
      .then(async (markup) => {
        if (controller.signal.aborted) return;
        const prepared = markup.trim()
          ? await prepareReaderBody(markup)
          : undefined;
        if (source.video && prepared?.leadingImage)
          prepared.element.querySelector("img")?.remove();
        if (!controller.signal.aborted) setBody(prepared);
      })
      .catch((error) => {
        if (!controller.signal.aborted && error.name !== "AbortError") {
          setBody(undefined);
          setBodyFailed(true);
          if (retried) props.onReloadFailed(error);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    onCleanup(() => controller.abort());
  });

  createEffect(() => {
    const prepared = body();
    if (!prepared) return;
    const dispose = mountReaderVideos(prepared.element, {
      onPlay: () => {
        props.onPlay?.();
        props.onOriginal();
        keepFocusInside();
      },
      onState: (card, state) => {
        inlinePlayback.set(card, state);
        syncDwell();
      },
    });
    onCleanup(() => {
      dispose();
      inlinePlayback.clear();
    });
  });

  const focusMoreButton = () => {
    cancelAnimationFrame(sheetFocusFrame);
    sheetFocusFrame = requestAnimationFrame(() =>
      moreButton?.focus({ preventScroll: true }),
    );
  };

  const hideSheet = () => {
    setSheetOpen(false);
    focusMoreButton();
  };

  const openSheet = () => {
    if (sheetOpen()) return;
    pushOverlay("action-sheet", hideSheet);
    setSheetOpen(true);
    cancelAnimationFrame(sheetFocusFrame);
    sheetFocusFrame = requestAnimationFrame(() =>
      sheetFirstAction?.focus({ preventScroll: true }),
    );
  };

  // Whether the press now ending began on the sheet's scrim.
  let sheetScrimPressed = false;
  const closeSheet = () => {
    if (!sheetOpen()) return;
    closeOverlay("action-sheet");
    hideSheet();
  };

  const runSheetAction = (action: () => void) => {
    closeSheet();
    action();
  };

  // The desktop header's More menu is an Overlay: Escape and Back close it
  // rather than the reader, as does a pointerdown outside it, and the arrow
  // keys move between its items (#117).
  const menuItems = () =>
    Array.from(
      overflowMenu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
  let menuFocusFrame = 0;
  const focusMenuItem = (index: number) => {
    const items = menuItems();
    items.at(index % items.length)?.focus({ preventScroll: true });
  };
  const hideMenu = (restoreFocus: boolean) => {
    setOverflowOpen(false);
    cancelAnimationFrame(menuFocusFrame);
    if (restoreFocus) overflowButton?.focus({ preventScroll: true });
  };
  const openMenu = () => {
    if (overflowOpen()) return;
    pushOverlay("reader-menu", () => hideMenu(true));
    setOverflowOpen(true);
    cancelAnimationFrame(menuFocusFrame);
    menuFocusFrame = requestAnimationFrame(() => focusMenuItem(0));
  };
  const closeMenu = (restoreFocus = false) => {
    if (!overflowOpen()) return;
    closeOverlay("reader-menu");
    hideMenu(restoreFocus);
  };
  const runMenuAction = (action: () => void) => {
    closeMenu();
    action();
  };
  const onMenuKey = (event: KeyboardEvent) => {
    const items = menuItems();
    const index = items.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "Escape":
        closeMenu(true);
        break;
      case "ArrowDown":
        focusMenuItem(index + 1);
        break;
      case "ArrowUp":
        focusMenuItem(index < 0 ? -1 : index - 1 + items.length);
        break;
      case "Home":
        focusMenuItem(0);
        break;
      case "End":
        focusMenuItem(-1);
        break;
      case "Tab":
        closeMenu();
        return;
      default:
        return;
    }
    event.preventDefault();
  };
  createEffect(() => {
    if (!overflowOpen()) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (overflowMenu?.contains(target) || overflowButton?.contains(target))
        return;
      closeMenu();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    onCleanup(() =>
      document.removeEventListener("pointerdown", onPointerDown, true),
    );
  });
  createEffect(() => {
    if (!secondaryInMore()) closeMenu();
  });

  let crumb!: HTMLSpanElement;
  /** The desktop header gives up space in a fixed order until the crumb fits
   * (#120): Send's label, then the other labels, then copy link, similar and
   * original move into More. Only then is the feed name left cut, at no less
   * than the floor `--feed-name-floor` sets, and the time-left pill never is.
   * Each step is a token of the header's `data-yield`, which styles.css keys
   * on. Scrolled, the header hides its labels and crumb, so it keeps the steps
   * it had until the crumb shows again. */
  const yieldSteps = ["", "send", "send labels", "send labels secondary"];
  /** Whether the pill shows whole and the feed name uncut. The name may
   * shrink at every step, so its text is measured against its box. */
  const crumbFits = () => {
    if (crumb.scrollWidth > crumb.clientWidth) return false;
    const name = crumb.querySelector(".reader-crumb__source");
    if (!name) return true;
    const text = document.createRange();
    text.selectNodeContents(name);
    return (
      text.getBoundingClientRect().width <=
      name.getBoundingClientRect().width + 0.01
    );
  };
  const fitHeader = () => {
    if (!readerHeader || !crumb || headerScrolled()) return;
    if (narrowHeader()) {
      delete readerHeader.dataset.yield;
      setSecondaryInMore(false);
      return;
    }
    let step = 0;
    for (; step < yieldSteps.length - 1; step += 1) {
      readerHeader.dataset.yield = yieldSteps[step];
      if (crumbFits()) break;
    }
    readerHeader.dataset.yield = yieldSteps[step];
    setSecondaryInMore(step === yieldSteps.length - 1);
  };
  createEffect(() => {
    // What the crumb and the controls show, and so how wide they are.
    void [
      props.item.feed_title,
      props.item.signal,
      props.archive,
      props.hearted,
      props.sendLabel,
      showExpiryPill() && now(),
      narrowHeader(),
      headerScrolled(),
    ];
    fitHeader();
  });
  onMount(() => {
    if (typeof ResizeObserver === "undefined") return;
    // The header's own size; the steps change only what is inside it.
    const resize = new ResizeObserver(() => fitHeader());
    resize.observe(readerHeader);
    document.fonts?.addEventListener("loadingdone", fitHeader);
    onCleanup(() => {
      resize.disconnect();
      document.fonts?.removeEventListener("loadingdone", fitHeader);
    });
  });

  const sheetDrag = useSheetDrag({
    panel: () => sheetPanel,
    onDismiss: closeSheet,
  });

  const revealToolbar = () => setToolbarState((state) => expandToolbar(state));

  const onToolbarPointerDown = (event: PointerEvent) => {
    if (!toolbarState().collapsed) return;
    suppressToolbarAction = true;
    event.preventDefault();
    revealToolbar();
  };

  const onToolbarPointerUp = (event: PointerEvent) => {
    if (!suppressToolbarAction) return;
    event.preventDefault();
    window.clearTimeout(toolbarTapTimer);
    toolbarTapTimer = window.setTimeout(() => {
      suppressToolbarAction = false;
    }, 0);
  };

  const onToolbarPointerCancel = () => {
    suppressToolbarAction = false;
    window.clearTimeout(toolbarTapTimer);
  };

  const onToolbarClick = (event: MouseEvent) => {
    if (!suppressToolbarAction) return;
    suppressToolbarAction = false;
    event.preventDefault();
    event.stopPropagation();
  };

  createEffect(() => {
    if (!narrowHeader()) {
      setHeadlineVisible(true);
      setToolbarState((state) => expandToolbar(state));
      if (sheetOpen()) closeSheet();
      return;
    }
    if (typeof IntersectionObserver === "undefined") return;

    let observer: IntersectionObserver | undefined;
    let navHeight = -1;
    const observeHeadline = () => {
      const height = Math.ceil(readerHeader.getBoundingClientRect().height);
      if (height === navHeight) return;
      navHeight = height;
      observer?.disconnect();
      observer = new IntersectionObserver(
        // Several entries can arrive at once, oldest first; the last is now (#178).
        (entries) => setHeadlineVisible(entries.at(-1)?.isIntersecting ?? true),
        {
          root: article,
          rootMargin: `-${height}px 0px 0px 0px`,
          threshold: 0,
        },
      );
      observer.observe(heading);
    };
    observeHeadline();
    // The bar grows with the status-bar inset, which can change while the reader stays open.
    const resize =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(observeHeadline);
    resize?.observe(readerHeader, { box: "border-box" });
    onCleanup(() => {
      resize?.disconnect();
      observer?.disconnect();
    });
  });

  const updateProgress = () => {
    const range = article.scrollHeight - article.clientHeight;
    // The fill gauges reading through a body, so an article with nothing to
    // scroll reads whole only once it holds one: not while one is on its way,
    // such as the next Item's as Next resets the scroll, not beside a missing
    // body's note, and never for an Item without a body, such as a Link Item,
    // a video or a Reddit post (#206, #201).
    setProgress(
      range <= 0 ? (body() && !loading() ? 1 : 0) : article.scrollTop / range,
    );
    if (narrowHeader()) {
      setToolbarState((state) =>
        updateToolbarCollapse(
          state,
          article.scrollTop,
          range <= 0 || article.scrollTop >= range - 1,
        ),
      );
    } else {
      setScrolled((current) =>
        current ? article.scrollTop > 160 : article.scrollTop >= 180,
      );
    }
  };
  // The fill follows what the article holds as well as its scroll. It is
  // measured a frame after each Item change and each body change, once the
  // new content is laid out, and again whenever that content changes size,
  // as an image without a stored size loads or a failed one collapses (#201).
  onMount(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => updateProgress());
    observer.observe(articleContent);
    onCleanup(() => observer.disconnect());
  });
  createEffect(
    on(
      [() => props.item.item_id, body, loading],
      () => {
        const frame = requestAnimationFrame(updateProgress);
        onCleanup(() => cancelAnimationFrame(frame));
      },
      { defer: true },
    ),
  );

  const onTouchStart = (event: TouchEvent) => {
    // A second finger makes the touch a pinch, and a page pinched in pans
    // under one; either is the browser's (#204).
    if (event.touches.length > 1 || pinchedIn()) {
      if (swipe) cancelSwipe();
      return;
    }
    if (lightboxOpen()) return;
    // A touch on content that scrolls sideways, such as a wide table or a
    // `pre`, is that content's for the whole gesture, even at its edge (#117).
    if (startsOnSideScroller(event.target, article)) {
      swipe = undefined;
      return;
    }
    const touch = event.touches[0];
    swipe = beginSwipe(
      touch.clientX,
      touch.clientY,
      performance.now(),
      window.innerWidth,
    );
  };

  const onTouchMove = (event: TouchEvent) => {
    if (!swipe) return;
    if (event.touches.length !== 1 || pinchedIn()) {
      cancelSwipe();
      return;
    }
    const touch = event.touches[0];
    const axis = moveSwipe(
      swipe,
      touch.clientX,
      touch.clientY,
      performance.now(),
    );
    if (axis !== "horizontal") return;
    event.preventDefault();
    setSwiping(true);
    const offset = panelOffset(swipe, touch.clientX, window.innerWidth);
    setPanelX(offset);
    setDragOffset(
      offset > 0 ? 0 : swipeOffset(swipe, touch.clientX, props.canNext),
    );
    props.onReveal(offset / window.innerWidth, true);
  };

  const carryToNext = () => {
    carryingNext = true;
    setDragOffset(-window.innerWidth);
    const duration = window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches
      ? 0
      : 200;
    carryTimer = window.setTimeout(() => {
      setSwiping(true);
      setDragOffset(window.innerWidth);
      props.onNext();
      carryFrame = requestAnimationFrame(() => {
        carryFrame = requestAnimationFrame(() => {
          carryingNext = false;
          setSwiping(false);
          setDragOffset(0);
        });
      });
    }, duration);
  };

  const finishSwipe = () => {
    if (!swipe) return;
    const command = swipeCommit(swipe, performance.now(), window.innerWidth);
    swipe = undefined;
    setSwiping(false);
    if (command === "close") {
      setPanelX(window.innerWidth);
      props.onReveal(1, false);
      props.onClose();
      return;
    }
    setPanelX(0);
    props.onReveal(0, false);
    if (command === "next" && props.canNext) carryToNext();
    else setDragOffset(0);
  };

  /** Whether the page is pinch-zoomed in, so a sideways drag pans it. */
  const pinchedIn = () => (window.visualViewport?.scale ?? 1) > 1;
  const [zoomed, setZoomed] = createSignal(pinchedIn());
  onMount(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const sync = () => setZoomed(pinchedIn());
    viewport.addEventListener("resize", sync);
    onCleanup(() => viewport.removeEventListener("resize", sync));
  });

  const cancelSwipe = () => {
    swipe = undefined;
    setSwiping(false);
    setDragOffset(0);
    setPanelX(0);
    props.onReveal(0, false);
  };

  createEffect(() => {
    body();
    redditImageAttempt();
    const item = props.item;
    let disposed = false;
    let removeAffordances = () => {};
    let decorated: HTMLImageElement[] = [];
    const rebuild = () => {
      if (disposed) return;
      const lead =
        item.media_type !== "video"
          ? article.querySelector<HTMLImageElement>(
              isRedditItem(item)
                ? ".lb-lead-host img.reddit-lead-image"
                : ".article-lead:not([data-load-failed])",
            )
          : null;
      const images = buildLightboxSet(
        article.querySelector(".article-body"),
        lead
          ? {
              element: lead,
              src: new URL(item.media_url || lead.src, document.baseURI).href,
              alt: lead.alt,
              caption: "",
              width: item.media_w,
              height: item.media_h,
              variants: item.media_variants ?? [],
            }
          : undefined,
      );
      if (
        images.length === decorated.length &&
        images.every((member, index) => member.element === decorated[index])
      )
        return;
      removeAffordances();
      decorated = images.map((member) => member.element);
      const cleanups = images.map((member, index) => {
        const element = member.element;
        const previousTab = element.getAttribute("tabindex");
        // The lead remains in its Solid-owned parent; only injected body nodes move.
        const leadHost = element.closest<HTMLElement>(".lb-lead-host");
        const wrapper = leadHost ?? document.createElement("span");
        wrapper.classList.add("lb-inline");
        if (!leadHost) {
          element.before(wrapper);
          wrapper.append(element);
        }
        const pill = document.createElement("span");
        pill.className = "lb-hover-pill";
        pill.setAttribute("aria-hidden", "true");
        const disposePill = render(
          () => <Icon name="expand" size={13} />,
          pill,
        );
        if (images.length > 1) pill.append(` ${index + 1} / ${images.length}`);
        wrapper.append(pill);
        element.classList.add("lb-openable");
        element.tabIndex = 0;
        const open = () => setLightbox({ images, index });
        const click = (event: MouseEvent) => {
          if (
            event.button !== 0 ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          open();
        };
        const key = (event: KeyboardEvent) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          open();
        };
        wrapper.addEventListener("click", click);
        element.addEventListener("keydown", key);
        return () => {
          disposePill();
          wrapper.removeEventListener("click", click);
          element.removeEventListener("keydown", key);
          element.classList.remove("lb-openable");
          if (previousTab === null) element.removeAttribute("tabindex");
          else element.setAttribute("tabindex", previousTab);
          pill.remove();
          if (leadHost) wrapper.classList.remove("lb-inline");
          else if (wrapper.parentNode) wrapper.replaceWith(element);
        };
      });
      removeAffordances = () =>
        cleanups.forEach((cleanup) => {
          cleanup();
        });
    };
    // A failed Lead Image or body image collapses and loses its pill.
    const failed = (event: Event) => {
      const image = event.target;
      if (
        !(image instanceof HTMLImageElement) ||
        !image.matches(".article-lead, .article-body img")
      )
        return;
      markImageFailed(image);
      rebuild();
    };
    queueMicrotask(rebuild);
    // Extracted images may have no dimensions until their first inline load.
    article.addEventListener("load", rebuild, true);
    article.addEventListener("error", failed, true);
    onCleanup(() => {
      article.removeEventListener("load", rebuild, true);
      article.removeEventListener("error", failed, true);
      disposed = true;
      removeAffordances();
      setLightbox(undefined);
    });
  });

  /** The article area left between the header and the toolbar. */
  const visibleBounds = () => {
    const viewport = article.getBoundingClientRect();
    const header = article.parentElement
      ?.querySelector(".app-header")
      ?.getBoundingClientRect();
    const toolbarRect = toolbar.getBoundingClientRect();
    return {
      top: Math.max(viewport.top, header?.bottom ?? viewport.top),
      bottom:
        toolbarRect.height > 0
          ? Math.min(viewport.bottom, toolbarRect.top)
          : viewport.bottom,
    };
  };
  /** Space pauses or resumes the reader's player while at least half of it shows. */
  const toggleReaderPlayer = () => {
    const embed = videoCard?.querySelector(".video-embed");
    if (!player || !playbackForItem() || !embed) return false;
    const box = embed.getBoundingClientRect();
    const visible = visibleBounds();
    const shown =
      Math.min(box.bottom, visible.bottom) - Math.max(box.top, visible.top);
    return box.height > 0 && shown >= box.height / 2 && player.toggle();
  };
  const onKey = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      isEditingTarget(event.target)
    )
      return;
    if (!props.active || lightboxOpen()) return;
    if (sheetOpen() && event.key === "Escape") {
      closeSheet();
      event.preventDefault();
      return;
    }
    // Outside the sheet, Tab walks the page: the shell behind the reader is
    // inert, so it stays in the reader and the layers laid beside it, the
    // Dock and the notice stack (#202).
    if (sheetOpen()) keepTabInside(sheetPanel, event);
    if (overflowOpen()) {
      onMenuKey(event);
      return;
    }
    if (sheetOpen() || event.metaKey || event.ctrlKey || event.altKey) return;
    const command = readerCommand(event.key);
    if (event.repeat && (command === "page-down" || command === "page-up")) {
      event.preventDefault();
      return;
    }
    stopPageScroll();
    if (
      command === "page-down" &&
      event.key === " " &&
      isFocusedControl(event.target)
    )
      return;
    if (isVideoToggleKey(event) && toggleReaderPlayer()) {
      event.preventDefault();
      return;
    }
    switch (command) {
      case "close":
        props.onClose();
        break;
      case "next":
        if (props.canNext) props.onNext();
        break;
      case "previous":
        if (props.canPrevious) props.onPrevious();
        break;
      case "page-down":
      case "page-up": {
        const direction = command === "page-up" || event.shiftKey ? -1 : 1;
        const { top: visibleTop, bottom: visibleBottom } = visibleBounds();
        const text = article.querySelector(
          ".article-body, .article-fallback > p, .video-description",
        );
        const lineHeight = text
          ? Number.parseFloat(getComputedStyle(text).lineHeight)
          : 0;
        // Keep the last two lines near the top, clear of the phone's overlay bars.
        const visibleHeight = Math.max(1, visibleBottom - visibleTop);
        const overlap =
          2 * (Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 32);
        const pageHeight = Math.max(
          1,
          visibleHeight - Math.min(overlap, visibleHeight / 2),
        );
        const maxTop = Math.max(0, article.scrollHeight - article.clientHeight);
        const top = Math.max(
          0,
          Math.min(maxTop, article.scrollTop + pageHeight * direction),
        );
        // Do not restart an animation against a boundary (including subpixel rounding).
        if (Math.abs(top - article.scrollTop) < 1) break;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          article.scrollTo({ behavior: "instant", top });
        } else {
          cancelPageScroll = animatePageScroll(article, top);
        }
        break;
      }
      case "like":
        if (!props.archive) props.onSignal(props.item.signal === 1 ? 0 : 1);
        break;
      case "dislike":
        if (!props.archive && !props.hearted)
          props.onSignal(props.item.signal === -1 ? 0 : -1);
        break;
      case "heart":
        props.onHeart();
        break;
      case "copy":
        props.onCopy();
        break;
      case "send":
        if (props.sendLabel) props.onSend?.();
        break;
      case "play":
        play();
        break;
      case "original":
        props.onOriginal();
        window.open(props.item.url, "_blank", "noopener,noreferrer");
        break;
      case "similar":
        props.onSimilar();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  createEffect(
    on(
      () => props.focusKey,
      () => article.focus({ preventScroll: true }),
      { defer: true },
    ),
  );

  onMount(() => {
    const pauseAndReport = () => {
      pauseDwell();
      reportDwell();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") pauseAndReport();
      else startDwell();
    };
    const onFocus = () => startDwell();
    // YouTube's cross-origin controls keep every key, Escape included. Take
    // focus straight back unless fullscreen leaves the player as the only UI;
    // reader players stay out of the Tab order so Tab cannot loop into them.
    let reclaimTimer = 0;
    const reclaimFocus = () => {
      const active = document.activeElement;
      if (
        props.active &&
        !document.fullscreenElement &&
        active instanceof HTMLIFrameElement &&
        article.contains(active)
      )
        article.focus({ preventScroll: true });
    };
    const onBlur = () => {
      if (!canDwell(false)) pauseAndReport();
      // Focus reaches the iframe only after the window blurs.
      window.clearTimeout(reclaimTimer);
      reclaimTimer = window.setTimeout(reclaimFocus);
    };

    // The keys act on the article from the moment it opens, by click or by
    // key, rather than on the grid cell behind it (#117).
    article.focus({ preventScroll: true });
    seedDwell();
    startDwell();
    dwellTimer = window.setInterval(() => {
      if (!thresholdReported && currentDwell() >= 30_000) {
        thresholdReported = true;
        reportDwell();
      }
    }, 1_000);
    window.addEventListener("keydown", onKey);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("fullscreenchange", reclaimFocus);
    document.addEventListener("visibilitychange", onVisibility);
    article.addEventListener("scroll", updateProgress, { passive: true });
    article.addEventListener("wheel", stopPageScroll, { passive: true });
    article.addEventListener("pointerdown", stopPageScroll, { passive: true });
    article.addEventListener("touchstart", stopPageScroll, { passive: true });
    article.addEventListener("touchstart", onTouchStart, { passive: true });
    article.addEventListener("touchmove", onTouchMove, { passive: false });
    article.addEventListener("touchend", finishSwipe, { passive: true });
    article.addEventListener("touchcancel", cancelSwipe, { passive: true });
    toolbar.addEventListener("click", onToolbarClick, true);
    onCleanup(() => {
      // Props may already be stale here; the last tracked Item is not.
      handOff(leavingItem);
      pauseAndReport();
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("fullscreenchange", reclaimFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      stopPageScroll();
      article.removeEventListener("wheel", stopPageScroll);
      article.removeEventListener("pointerdown", stopPageScroll);
      article.removeEventListener("touchstart", stopPageScroll);
      article.removeEventListener("scroll", updateProgress);
      article.removeEventListener("touchstart", onTouchStart);
      article.removeEventListener("touchmove", onTouchMove);
      article.removeEventListener("touchend", finishSwipe);
      article.removeEventListener("touchcancel", cancelSwipe);
      toolbar.removeEventListener("click", onToolbarClick, true);
      window.clearInterval(dwellTimer);
      window.clearTimeout(carryTimer);
      window.clearTimeout(toolbarTapTimer);
      window.clearTimeout(reclaimTimer);
      cancelAnimationFrame(carryFrame);
      cancelAnimationFrame(sheetFocusFrame);
      cancelAnimationFrame(menuFocusFrame);
      cancelAnimationFrame(refocusFrame);
      if (sheetOpen()) closeOverlay("action-sheet");
      if (overflowOpen()) closeOverlay("reader-menu");
    });
  });

  return (
    <section
      class="reader"
      classList={{
        closing: props.closing,
        swiping: swiping(),
        "entered-in-place": props.enteredInPlace,
        "leaves-in-place": props.leavesInPlace,
      }}
      style={{ "--reader-panel-x": `${panelX()}px` }}
      role="dialog"
      aria-modal="true"
      aria-label={props.item.title}
    >
      <AppHeader
        ref={(element) => {
          readerHeader = element;
        }}
        view="reader"
        onHome={props.onHome}
        scrolled={headerScrolled()}
        progress={progress()}
        progressInstant={!progressSlides()}
      >
        <button
          type="button"
          class="reader-back"
          onClick={props.onClose}
          aria-label="Back to grid"
        >
          {/* Its own glyph at every width, never Previous's chevron (#120). */}
          <Icon name="back-to-grid" />
        </button>
        <div class="reader-slot">
          <SourceBadge
            connector={props.item.connector}
            imageURL={props.item.favicon_url}
            title={props.item.feed_title}
            size={20}
            class="reader-favicon reader-badge"
          />
          <span class="reader-slot__text">
            <span
              ref={crumb}
              class="reader-crumb"
              aria-hidden={headerScrolled()}
            >
              <span
                class="reader-crumb__identity"
                style={{
                  // Ten characters and the ellipsis, or the whole name.
                  "--feed-name-floor": `calc(${Math.min([...feedName(props.item)].length, 11)}ch + 1px)`,
                }}
              >
                <Show
                  when={!narrowHeader() && !props.archive}
                  fallback={
                    <span class="reader-crumb__source">
                      {feedName(props.item)}
                    </span>
                  }
                >
                  <button
                    type="button"
                    class="reader-crumb__source reader-feed-filter"
                    aria-label={`Scope to ${feedName(props.item)}`}
                    tabIndex={headerScrolled() ? -1 : 0}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      props.onApplyFeed();
                    }}
                  >
                    {feedName(props.item)}
                  </button>
                </Show>
                <Show when={!showExpiryPill()}>
                  <span class="reader-crumb__meta">
                    {" "}
                    ·{" "}
                    {relativeTimeAgo(
                      props.item.display_date || props.item.published_ts,
                    )}
                  </span>
                </Show>
              </span>
              <Show when={showExpiryPill()}>
                <span class="reader-life">
                  <ExpiryPill
                    labelled
                    published={props.item.published_ts}
                    now={now()}
                  />
                </span>
              </Show>
            </span>
            <span class="reader-title" aria-hidden={!headerScrolled()}>
              {props.item.title}
            </span>
          </span>
        </div>
        <div class="chrome-group chrome-group--judge">
          <Show when={!props.archive}>
            <button
              type="button"
              class="chrome-btn chrome-btn--quiet"
              classList={{ "chrome-btn--on": props.item.signal === 1 }}
              aria-label={signalActionLabel(
                props.item.signal,
                "boost",
                props.hearted,
              )}
              data-action="boost"
              aria-pressed={props.item.signal === 1}
              onClick={() => props.onSignal(props.item.signal === 1 ? 0 : 1)}
            >
              <Icon name="boost" />
              <span class="chrome-btn__label">
                {props.item.signal === 1 ? "boosted" : "boost"}
              </span>
            </button>
            <button
              type="button"
              class="chrome-btn chrome-btn--quiet"
              classList={{ "chrome-btn--on": props.item.signal === -1 }}
              aria-label={signalActionLabel(
                props.item.signal,
                "bury",
                props.hearted,
              )}
              data-action="bury"
              disabled={props.hearted}
              aria-pressed={props.item.signal === -1}
              onClick={() => props.onSignal(props.item.signal === -1 ? 0 : -1)}
            >
              <Icon name="bury" />
              <span class="chrome-btn__label">
                {props.item.signal === -1 ? "buried" : "bury"}
              </span>
            </button>
          </Show>
          {/* Scrolled or narrow, the header hides these labels, so each
              control names itself and shows its key (#117). */}
          <button
            type="button"
            class="chrome-btn chrome-btn--hold has-tooltip"
            classList={{ "chrome-btn--on": props.hearted }}
            aria-label="Keep"
            aria-pressed={props.hearted}
            onClick={props.onHeart}
          >
            <Icon name="keep" filled={props.hearted} />
            <span class="chrome-btn__label">
              {props.hearted ? "kept" : "keep"}
            </span>
            <TooltipBubble name="Keep" shortcut="f" visualOnly />
          </button>
          <Show when={props.sendLabel}>
            {(label) => (
              <button
                type="button"
                class="chrome-btn chrome-btn--quiet has-tooltip"
                data-action="send"
                aria-label={label()}
                aria-busy={props.sending}
                disabled={props.sending}
                onClick={() => props.onSend?.()}
              >
                <Icon name="send" />
                {/* As the user wrote it: it is their name (#121). */}
                <span class="chrome-btn__label">{label()}</span>
                <TooltipBubble name={label()} shortcut="s" visualOnly />
              </button>
            )}
          </Show>
        </div>
        <div class="chrome-group chrome-group--secondary">
          <button
            type="button"
            class="chrome-btn chrome-btn--quiet has-tooltip"
            classList={{ "chrome-btn--on": props.linkActionActive }}
            aria-label="Copy link"
            onClick={props.onCopy}
          >
            {props.linkActionActive ? (
              <Icon name="check" />
            ) : (
              <Icon name="copy-link" />
            )}
            <span class="chrome-btn__label">copy link</span>
            <TooltipBubble name="Copy link" shortcut="c" visualOnly />
          </button>
          <button
            type="button"
            class="chrome-btn chrome-btn--quiet has-tooltip"
            aria-label="Similar"
            onClick={props.onSimilar}
          >
            <Icon name="similar" />
            <span class="chrome-btn__label">similar</span>
            <TooltipBubble name="Similar" shortcut="r" visualOnly />
          </button>
        </div>
        <span class="chrome-divider reader-leave-divider" aria-hidden="true" />
        <a
          href={props.item.url}
          target="_blank"
          rel="noopener noreferrer"
          class="chrome-btn chrome-btn--quiet chrome-btn--original has-tooltip"
          aria-label="Open original"
          onClick={props.onOriginal}
        >
          {/* The Original has one name, a Reddit post's included (#121). */}
          <span class="chrome-btn__label">original</span>
          <Icon name="open-original" />
          <TooltipBubble name="Open original" shortcut="v" visualOnly />
        </a>
        <button
          ref={overflowButton}
          type="button"
          class="chrome-btn chrome-btn--icon chrome-overflow"
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={overflowOpen()}
          onClick={() => (overflowOpen() ? closeMenu(true) : openMenu())}
        >
          <Icon name="more" />
        </button>
        <div class="chrome-group chrome-group--page">
          <button
            type="button"
            class="chrome-btn chrome-btn--icon chrome-btn--prev"
            onClick={props.onPrevious}
            disabled={!props.canPrevious}
            aria-label="Previous Item"
          >
            <Icon name="previous-item" />
            <span class="chrome-btn__label">prev</span>
          </button>
          <button
            type="button"
            class="chrome-btn chrome-btn--emphasis"
            onClick={props.onNext}
            disabled={!props.canNext}
            aria-label="Next Item"
          >
            <span class="chrome-btn__label">next</span>
            <Icon name="next-item" />
          </button>
        </div>
        <Show when={overflowOpen() && secondaryInMore()}>
          <div
            ref={overflowMenu}
            class="reader-overflow-menu"
            role="menu"
            aria-label="More actions"
          >
            <button
              type="button"
              class="chrome-btn"
              role="menuitem"
              onClick={() => runMenuAction(props.onCopy)}
            >
              {props.linkActionActive ? (
                <Icon name="check" />
              ) : (
                <Icon name="copy-link" />
              )}
              <span>copy link</span>
            </button>
            <button
              type="button"
              class="chrome-btn"
              role="menuitem"
              onClick={() => runMenuAction(props.onSimilar)}
            >
              <Icon name="similar" />
              <span>similar</span>
            </button>
            <a
              href={props.item.url}
              target="_blank"
              rel="noopener noreferrer"
              class="chrome-btn"
              role="menuitem"
              onClick={() => runMenuAction(props.onOriginal)}
            >
              <span>original</span>
              <Icon name="open-original" />
            </a>
          </div>
        </Show>
      </AppHeader>
      {/* The dialog's name changes with the Item too, but only this says so. */}
      <p class="sr-only" aria-live="polite">
        {announcement()}
      </p>
      <div
        class="reader-scroll"
        classList={{ swiping: swiping(), zoomed: zoomed() }}
        tabIndex={-1}
        style={{ transform: `translate3d(${dragOffset()}px, 0, 0)` }}
        ref={article}
      >
        <article class="article" ref={articleContent}>
          <Show when={!isVideoItem(props.item) && !isRedditItem(props.item)}>
            {/* The reading time counts the text shown, and only a body has one (#121). */}
            <div class="article-kicker">
              ARTICLE
              <Show when={body()}>
                {(prepared) =>
                  ` · ${Math.max(1, Math.round(prepared().words / 220))} MIN READ`
                }
              </Show>
            </div>
          </Show>
          {/* The title, byline and summary take their own direction (#122). */}
          <h1 ref={heading} dir="auto">
            {props.item.title}
          </h1>
          {/* Only near the end, as the pill, so a fresh Item doesn't read as debt (#121). */}
          <Show when={showExpiryPill()}>
            <p
              class="reader-deadline"
              classList={{
                "reader-deadline--urgent":
                  hoursLeft(props.item.published_ts, now()) < 6,
              }}
            >
              {readerDeadlineLine(props.item.published_ts, now())}
            </p>
          </Show>
          <Show when={!isRedditItem(props.item)}>
            <Show
              when={isVideoItem(props.item)}
              fallback={
                <p class="byline" dir="auto">
                  {/* Isolated, so an Arabic name can't pull the date into its run. */}
                  {props.item.author ? "By " : ""}
                  <bdi>{props.item.author || props.item.feed_title}</bdi>
                  <Show when={props.item.display_date}>
                    {` · ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(props.item.display_date ?? ""))}`}
                  </Show>
                </p>
              }
            >
              {videoMedia()}
              <div class="video-channel-line">
                <SourceBadge
                  connector={props.item.connector}
                  imageURL={props.item.favicon_url}
                  title={props.item.feed_title}
                  size={28}
                />
                <strong>{props.item.feed_title || props.item.author}</strong>
                <span>
                  ·{" "}
                  {new Intl.DateTimeFormat(undefined, {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  }).format(
                    new Date(
                      props.item.display_date || props.item.published_ts,
                    ),
                  )}
                </span>
              </div>
            </Show>
          </Show>
          {/* A sibling under the byline, not inside it (#123). Keyed, so
              "+N more" closes again on the next Item. */}
          <Show
            when={
              props.storySources.length > 0 ? props.item.item_id : undefined
            }
            keyed
          >
            {(_itemID) => (
              <StorySources
                members={props.storySources}
                onOpen={props.onOpenMember}
              />
            )}
          </Show>
          <Show
            when={isRedditItem(props.item) ? props.item.item_id : undefined}
            keyed
          >
            {(_itemID) => (
              <RedditReaderIntro
                item={props.item}
                onClickThrough={props.onOriginal}
                video={isVideoItem(props.item)}
                renderVideo={videoMedia}
                onImageChange={setRedditImageAttempt}
              />
            )}
          </Show>
          <Show when={displaySummary()} keyed>
            {(summary) => (
              <div class="article-summary">
                <Show when={props.item.summary_source === "generated"}>
                  <div class="summary-provenance">
                    {isRedditItem(props.item)
                      ? redditSummaryProvenance(props.item)
                      : "summary · generated"}
                  </div>
                </Show>
                <p dir="auto">{summary}</p>
              </div>
            )}
          </Show>
          <Show
            when={
              !isVideoItem(props.item) &&
              !isRedditItem(props.item) &&
              props.item.media_url &&
              !loading() &&
              !body()?.leadingImage &&
              props.item.item_id
            }
            keyed
          >
            {(_itemID) => (
              <div class="lb-lead-host">
                <ResponsiveImage
                  class="article-lead"
                  style={{
                    "--article-lead-width":
                      props.item.media_w && props.item.media_h
                        ? `min(${props.item.media_w}px, calc(var(--article-lead-max-height) * ${props.item.media_w / props.item.media_h}))`
                        : undefined,
                  }}
                  item={props.item}
                  sizes={`${phoneViewportQuery} calc(100vw - 44px), 640px`}
                  alt=""
                  width={props.item.media_w}
                  height={props.item.media_h}
                />
              </div>
            )}
          </Show>
          <Show
            when={props.item.connector === "youtube" && isVideoItem(props.item)}
          >
            <VideoDescription
              description={props.item.description || ""}
              videoURL={props.item.url}
              onSeek={play}
              onOriginal={props.onOriginal}
            />
          </Show>
          <Show
            when={props.item.connector !== "youtube" && body()}
            fallback={
              <Show
                when={props.item.connector === "youtube" || !loading()}
                fallback={
                  <p class="extraction-loading">
                    Loading the extracted article…
                  </p>
                }
              >
                <Show
                  when={
                    !isVideoItem(props.item) &&
                    showsReaderOriginalFallback(props.item)
                  }
                >
                  <Show
                    when={missingBodyNote()}
                    fallback={
                      // A Link Item has no body by nature: no note, and the
                      // Archive already ends on its own Open original.
                      <Show when={!props.archive}>
                        <div class="link-original">
                          <OriginalLink
                            url={redditReaderOriginalURL(props.item)}
                            onOriginal={props.onOriginal}
                          />
                        </div>
                      </Show>
                    }
                  >
                    {(note) => (
                      <OriginalRequired
                        sentence={note().sentence}
                        url={redditReaderOriginalURL(props.item)}
                        retry={note().retry}
                        onOriginal={props.onOriginal}
                      />
                    )}
                  </Show>
                </Show>
              </Show>
            }
          >
            {body()?.element}
          </Show>
          <Show
            when={
              props.archive &&
              !isVideoItem(props.item) &&
              !isRedditItem(props.item)
            }
          >
            <div class="archive-original">
              <Show when={isOlderThanThirtyDays(props.item.published_ts)}>
                <p class="archive-stale-note">
                  <b>!</b>
                  <span>
                    Published over 30 days ago; the original may have moved.
                  </span>
                </p>
              </Show>
              <a
                class="original-cta"
                href={props.item.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={props.onOriginal}
              >
                Open original
                <Icon name="open-original" />
              </a>
            </div>
          </Show>
          <footer class="article-next">
            {/* Next walks the grid in view, Read Items included (#121). */}
            <span>{props.archive ? "NEXT KEPT" : "NEXT"}</span>
            <button
              type="button"
              onClick={props.onNext}
              disabled={!props.canNext}
            >
              <span>
                {props.canNext
                  ? "Continue to the next Item"
                  : "You’re at the end"}
              </span>
              <Show when={props.canNext}>
                <Icon name="next-item" />
              </Show>
            </button>
          </footer>
        </article>
      </div>
      <nav
        ref={toolbar}
        class="reader-bottom-actions"
        classList={{ collapsed: toolbarState().collapsed }}
        data-instant={toolbarSlides() ? undefined : ""}
        aria-label="Article actions"
        onPointerDown={onToolbarPointerDown}
        onPointerUp={onToolbarPointerUp}
        onPointerCancel={onToolbarPointerCancel}
        onFocusIn={revealToolbar}
      >
        <div class="reader-bottom-actions__row">
          <Show when={!props.archive}>
            <button
              type="button"
              class="reader-toolbar-action"
              aria-label={signalActionLabel(
                props.item.signal,
                "boost",
                props.hearted,
              )}
              data-action="boost"
              aria-pressed={props.item.signal === 1}
              onClick={() => props.onSignal(props.item.signal === 1 ? 0 : 1)}
            >
              <Icon name="boost" />
            </button>
            <button
              type="button"
              class="reader-toolbar-action"
              aria-label={signalActionLabel(
                props.item.signal,
                "bury",
                props.hearted,
              )}
              data-action="bury"
              disabled={props.hearted}
              aria-pressed={props.item.signal === -1}
              onClick={() => props.onSignal(props.item.signal === -1 ? 0 : -1)}
            >
              <Icon name="bury" />
            </button>
          </Show>
          <button
            type="button"
            class="reader-toolbar-action"
            data-action="keep"
            aria-label="Keep"
            aria-pressed={props.hearted}
            onClick={props.onHeart}
          >
            <Icon name="keep" filled={props.hearted} />
          </button>
          <Show when={props.sendLabel}>
            {(label) => (
              <button
                type="button"
                class="reader-toolbar-action"
                data-action="send"
                aria-label={label()}
                aria-busy={props.sending}
                disabled={props.sending}
                onClick={() => props.onSend?.()}
              >
                <Icon name="send" />
              </button>
            )}
          </Show>
          <button
            ref={moreButton}
            type="button"
            class="reader-toolbar-action"
            aria-label="More actions"
            aria-haspopup="dialog"
            aria-expanded={sheetOpen()}
            onClick={openSheet}
          >
            <Icon name="more" />
          </button>
          <span class="reader-bottom-actions__gap" aria-hidden="true" />
          <button
            type="button"
            class="reader-toolbar-action"
            onClick={props.onPrevious}
            disabled={!props.canPrevious}
            aria-label="Previous Item"
          >
            <Icon name="previous-item" />
          </button>
          <button
            type="button"
            class="reader-toolbar-action"
            onClick={props.onNext}
            disabled={!props.canNext}
            aria-label="Next Item"
          >
            <Icon name="next-item" />
          </button>
        </div>
      </nav>
      <Show when={lightbox()}>
        {(state) => (
          <Lightbox
            images={state().images}
            initialIndex={state().index}
            title={props.item.title}
            // The set always holds the image clicked, which it grows from.
            origin={undefined}
            mayAnimate={props.lightboxMayAnimate}
            onClose={() => setLightbox(undefined)}
          />
        )}
      </Show>
      <Portal>
        <Show when={sheetOpen()}>
          <div
            class="action-sheet-layer reader-action-sheet-layer"
            role="presentation"
            // Decided as it mounts, so the skipped entrance never restarts.
            data-instant={untrack(props.sheetMayAnimate) ? undefined : ""}
            onPointerDown={(event) => {
              sheetScrimPressed = event.target === event.currentTarget;
            }}
            // Closing on the press handed the rest of the tap to whatever lay
            // under the scrim, such as Back, which closed the reader (#147).
            // A native listener, so iOS treats the layer as clickable.
            on:click={(event) => {
              if (sheetScrimPressed && event.target === event.currentTarget)
                closeSheet();
              sheetScrimPressed = false;
            }}
          >
            <div
              class="sheet-scrim-visual"
              aria-hidden="true"
              style={{ opacity: sheetDrag.scrimOpacity() }}
            />
            <section
              ref={sheetPanel}
              class="action-sheet reader-action-sheet"
              classList={{ "sheet-dragging": sheetDrag.dragging() }}
              role="dialog"
              aria-modal="true"
              aria-label={`Actions for ${props.item.title}`}
              style={{ transform: `translateY(${sheetDrag.offset()}px)` }}
              onPointerDown={sheetDrag.onPointerDown}
              onPointerMove={sheetDrag.onPointerMove}
              onPointerUp={sheetDrag.onPointerUp}
              onPointerCancel={sheetDrag.onPointerCancel}
            >
              <i class="sheet-handle" aria-hidden="true" />
              <header>
                <strong>{props.item.title}</strong>
                <span>{feedName(props.item)}</span>
              </header>
              <button
                ref={sheetFirstAction}
                type="button"
                onClick={() => runSheetAction(props.onCopy)}
              >
                <Icon
                  name={props.linkActionActive ? "check" : "copy-link"}
                  size={20}
                />
                Copy link
              </button>
              <button
                type="button"
                onClick={() => runSheetAction(props.onSimilar)}
              >
                <Icon name="similar" size={20} />
                Similar
              </button>
              <button
                type="button"
                onClick={() =>
                  runSheetAction(() => {
                    props.onOriginal();
                    window.open(
                      props.item.url,
                      "_blank",
                      "noopener,noreferrer",
                    );
                  })
                }
              >
                <Icon name="open-original" size={20} />
                Open original
              </button>
            </section>
          </div>
        </Show>
      </Portal>
    </section>
  );
}

function RedditReaderIntro(props: {
  item: Item;
  onClickThrough(): void;
  onImageChange(attempt: RedditResolvedImageAttempt | undefined): void;
  video: boolean;
  renderVideo(): JSX.Element;
}) {
  const destination = () => props.item.external_url || "";
  const textPost = () => props.item.post_type === "text";
  const imagePost = () =>
    props.item.post_type === "image" || isRedditGallery(props.item);
  return (
    <>
      <Show when={textPost()}>
        <RedditSourceLine item={props.item} />
      </Show>
      <Show
        when={props.video}
        fallback={
          <Show
            when={imagePost()}
            fallback={
              <Show when={destination()}>
                <RedditDestinationCard
                  item={props.item}
                  onClickThrough={props.onClickThrough}
                />
              </Show>
            }
          >
            <RedditImageCard
              onImageChange={props.onImageChange}
              item={props.item}
              onClickThrough={props.onClickThrough}
            />
          </Show>
        }
      >
        {props.renderVideo()}
      </Show>
      <div class="reddit-reader-actions">
        <a
          href={props.item.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={props.onClickThrough}
        >
          <Icon name="open-original" size={14} />
          Open original
        </a>
      </div>
      <Show when={!textPost()}>
        <RedditSourceLine item={props.item} />
      </Show>
    </>
  );
}

function RedditDestinationCard(props: { item: Item; onClickThrough(): void }) {
  return (
    <a
      class="reddit-media-card"
      href={props.item.external_url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={props.onClickThrough}
    >
      <Show when={props.item.media_url}>
        <span class="reddit-media-band">
          <ResponsiveImage
            item={props.item}
            sizes={`${phoneViewportQuery} calc(100vw - 44px), 640px`}
            alt=""
            width={props.item.media_w}
            height={props.item.media_h}
          />
        </span>
      </Show>
      <span class="reddit-provider-strip">
        <b>REDDIT</b>
        <i />
        <span>{externalHost(props.item.external_url)}</span>
        <strong>
          Open
          <Icon name="open-original" />
        </strong>
      </span>
    </a>
  );
}

function RedditImageCard(props: {
  item: Item;
  onClickThrough(): void;
  onImageChange(attempt: RedditResolvedImageAttempt | undefined): void;
}) {
  const [attempt, setAttempt] = createSignal<RedditImageAttempt>({
    sourceIndex: 0,
    decoding: "async",
  });
  const sources = createMemo(
    () => redditReaderImageSources(props.item),
    undefined,
    { equals: sameRedditImageSources },
  );
  let trackedSources = sources();
  createEffect(() => {
    const next = sources();
    if (next === trackedSources) return;
    trackedSources = next;
    setAttempt({ sourceIndex: 0, decoding: "async" });
  });
  const currentAttempt = createMemo(() => {
    const state = attempt();
    const source = sources()[state.sourceIndex];
    return source ? { ...state, source } : undefined;
  });
  createEffect(() => props.onImageChange(currentAttempt()));
  const target = () => props.item.external_url || props.item.url;

  const advanceSource = (current: RedditResolvedImageAttempt) => {
    if (currentAttempt() !== current) return;
    setAttempt({ sourceIndex: current.sourceIndex + 1, decoding: "async" });
  };

  const watchDecode = (
    current: RedditResolvedImageAttempt,
    image: HTMLImageElement,
  ) => {
    void decodeImageWithin(image, READER_IMAGE_DECODE_TIMEOUT_MS).then(
      (result) => {
        if (currentAttempt() !== current || result === "decoded") return;
        if (result === "timeout" && current.decoding === "async") {
          setAttempt({ sourceIndex: current.sourceIndex, decoding: "sync" });
          return;
        }
        advanceSource(current);
      },
    );
  };

  return (
    <div class="reddit-media-card reddit-image-card">
      <Show
        when={currentAttempt()}
        keyed
        fallback={
          <a
            href={target()}
            target="_blank"
            rel="noopener noreferrer"
            onClick={props.onClickThrough}
          >
            <span class="reddit-media-band reddit-image-band">
              <span class="reddit-image-unavailable">
                Image unavailable · open on Reddit
              </span>
            </span>
          </a>
        }
      >
        {(current) => (
          <Show
            when={current.source.kind === "stored"}
            fallback={
              <a
                href={target()}
                target="_blank"
                rel="noopener noreferrer"
                onClick={props.onClickThrough}
              >
                <span class="reddit-media-band reddit-image-band">
                  <RedditExternalImage
                    source={
                      (current.source as { kind: "external"; url: string }).url
                    }
                    alt={props.item.title}
                    decoding={current.decoding}
                    onLoad={(image) => watchDecode(current, image)}
                    onError={() => advanceSource(current)}
                  />
                </span>
              </a>
            }
          >
            <span class="reddit-media-band reddit-image-band lb-lead-host">
              <ResponsiveImage
                class="reddit-full-image reddit-lead-image"
                item={props.item}
                sizes={`${phoneViewportQuery} calc(100vw - 44px), 640px`}
                alt={props.item.title}
                width={props.item.media_w}
                height={props.item.media_h}
                loading="eager"
                decoding={current.decoding}
                onLoad={(event) => watchDecode(current, event.currentTarget)}
                onError={() => advanceSource(current)}
              />
            </span>
          </Show>
        )}
      </Show>
      <a
        class="reddit-provider-strip"
        href={target()}
        target="_blank"
        rel="noopener noreferrer"
        onClick={props.onClickThrough}
      >
        <b>REDDIT</b>
        <i />
        <span>{externalHost(target()) || "reddit.com"}</span>
        <strong>
          Open
          <Icon name="open-original" />
        </strong>
      </a>
    </div>
  );
}

type RedditImageDecoding = "async" | "sync";

const READER_IMAGE_DECODE_TIMEOUT_MS = 4_000;

interface RedditImageAttempt {
  sourceIndex: number;
  decoding: RedditImageDecoding;
}

interface RedditResolvedImageAttempt extends RedditImageAttempt {
  source: RedditReaderImageSource;
}

function sameRedditImageSources(
  previous: RedditReaderImageSource[] | undefined,
  next: RedditReaderImageSource[],
): boolean {
  return (
    previous?.length === next.length &&
    previous.every((source, index) => {
      const candidate = next[index];
      return (
        source.kind === candidate.kind &&
        (source.kind !== "external" ||
          (candidate.kind === "external" && source.url === candidate.url))
      );
    })
  );
}

function RedditExternalImage(props: {
  source: string;
  alt: string;
  decoding: RedditImageDecoding;
  onLoad(image: HTMLImageElement): void;
  onError(): void;
}) {
  let image: HTMLImageElement | undefined;
  onCleanup(() => image?.removeAttribute("src"));
  return (
    <img
      ref={image}
      class="reddit-full-image"
      src={props.source}
      alt={props.alt}
      loading="eager"
      decoding={props.decoding}
      referrerpolicy="no-referrer"
      onLoad={(event) => props.onLoad(event.currentTarget)}
      onError={props.onError}
    />
  );
}

function RedditSourceLine(props: { item: Item }) {
  return (
    <div class="reddit-source-line">
      <SourceBadge
        connector={props.item.connector}
        imageURL={props.item.favicon_url}
        title={props.item.feed_title}
        size={28}
      />
      <strong>{props.item.feed_title || "Reddit"}</strong>
      <span>
        · posted by {props.item.author || "unknown"} ·{" "}
        {relativeTime(props.item.display_date || props.item.published_ts)}
      </span>
    </div>
  );
}

function VideoMediaCard(props: {
  cardRef(element: HTMLDivElement): void;
  item: Item;
  onOriginal(): void;
  onPlay(): void;
  playing: boolean;
  renderPlayer(): JSX.Element;
}) {
  const displayURL = () =>
    videoItemURL(props.item)
      .replace(/^https?:\/\//, "")
      .replace(/\/$/, "");
  return (
    <div ref={props.cardRef} class="video-media-card">
      <Show
        when={props.playing}
        fallback={
          <button
            type="button"
            class="video-media-band"
            aria-label="Play"
            onClick={props.onPlay}
          >
            <Show when={props.item.media_url && props.item.item_id} keyed>
              {(_itemID) => (
                <ResponsiveImage
                  item={props.item}
                  sizes={`${phoneViewportQuery} calc(100vw - 44px), 640px`}
                  alt=""
                  width={props.item.media_w}
                  height={props.item.media_h}
                />
              )}
            </Show>
            <span class="video-card-play" aria-hidden="true">
              <Icon name="play" size={20} filled />
            </span>
          </button>
        }
      >
        {props.renderPlayer()}
      </Show>
      <a
        class="video-provider-strip"
        href={videoItemURL(props.item)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={props.onOriginal}
      >
        <b>YOUTUBE</b>
        <i />
        <span>{displayURL()}</span>
        <strong>
          Open
          <Icon name="open-original" />
        </strong>
      </a>
    </div>
  );
}

function VideoDescription(props: {
  description: string;
  videoURL: string;
  onOriginal(): void;
  onSeek(seconds: number): void;
}) {
  const blocks = () => parseVideoDescription(props.description, props.videoURL);
  return (
    <div class="video-description">
      <For each={blocks()}>
        {(block) => (
          <Show
            when={block.kind === "paragraph" ? block : undefined}
            fallback={
              <Show when={block.kind === "chapters" ? block : undefined}>
                {(chapters) => (
                  <div class="video-chapters">
                    <For each={chapters().rows}>
                      {(row) => (
                        <div>
                          <DescriptionTokenView
                            token={row.timestamp}
                            onOriginal={props.onOriginal}
                            onSeek={props.onSeek}
                          />
                          <span>
                            <For each={row.tokens}>
                              {(token) => (
                                <DescriptionTokenView
                                  token={token}
                                  onOriginal={props.onOriginal}
                                  onSeek={props.onSeek}
                                />
                              )}
                            </For>
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                )}
              </Show>
            }
          >
            {(paragraph) => (
              <p>
                <For each={paragraph().tokens}>
                  {(token) => (
                    <DescriptionTokenView
                      token={token}
                      onOriginal={props.onOriginal}
                      onSeek={props.onSeek}
                    />
                  )}
                </For>
              </p>
            )}
          </Show>
        )}
      </For>
    </div>
  );
}

function DescriptionTokenView(props: {
  token: DescriptionToken;
  onOriginal(): void;
  onSeek(seconds: number): void;
}) {
  return (
    <Show when={props.token.kind !== "text"} fallback={props.token.text}>
      <a
        classList={{ timestamp: props.token.kind === "timestamp" }}
        href={props.token.kind === "text" ? undefined : props.token.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (props.token.kind === "timestamp") {
            event.preventDefault();
            props.onSeek(props.token.seconds);
          } else props.onOriginal();
        }}
      >
        {props.token.text}
      </a>
    </Show>
  );
}

type MissingBody = "link" | "titles-only" | "extraction" | "unloaded";

function OriginalLink(props: { url: string; onOriginal(): void }) {
  return (
    <a
      class="original-cta"
      href={props.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={props.onOriginal}
    >
      Open original
      <Icon name="open-original" />
    </a>
  );
}

function OriginalRequired(props: {
  sentence: string;
  url: string;
  retry?: () => void;
  onOriginal(): void;
}) {
  return (
    <div class="original-required">
      {/* Announced, since it takes the body's place (#202). */}
      <p role="status">{props.sentence}</p>
      <div>
        <OriginalLink url={props.url} onOriginal={props.onOriginal} />
        <Show when={props.retry}>
          {(retry) => (
            <button type="button" onClick={retry()}>
              <Icon name="retry" />
              Try again
            </button>
          )}
        </Show>
      </div>
    </div>
  );
}
