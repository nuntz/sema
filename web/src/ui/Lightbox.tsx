import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "../components/Icon";
import { focusQuietly, TooltipBubble } from "../components/Tooltip";
import { coarsePointerQuery } from "../input-modality";
import { responsiveMediaSource } from "../media-image";
import { createMediaQuery } from "../media-query";
import { peekPhoneQuery } from "../viewport";
import { inertOutside } from "./inert-behind";
import {
  imageIndex,
  lightboxBindings,
  lightboxCommand,
  peekFlipBinding,
} from "./lightbox-keys";
import { lightboxTap } from "./lightbox-pointer";
import {
  clampPan,
  fittedRect,
  hasVariants,
  type LightboxImage,
  originalSource,
  type PeekBars,
  panAbout,
} from "./lightbox-set";
import { closeOverlay, keyOwnership, pushOverlay } from "./overlay-history";
import {
  coverCell,
  type Placement,
  placementTransform,
  rebase,
  redirect,
  wholeImage,
} from "./peek-flight";
import { createPeekHelp } from "./peek-help";
import {
  PEEK_CHROME_DELAY_MS,
  PEEK_CLOSE_MS,
  PEEK_EASING,
  PEEK_GROW_MS,
} from "./peek-motion";
import {
  beginSheetDrag,
  lightboxDragOffset,
  lightboxDragStyle,
  shouldDismissLightbox,
} from "./sheet-drag";

/** Whether an image is an SVG, by its path or its data URL's type. */
function isSvg(image: HTMLImageElement) {
  const source = image.currentSrc || image.src;
  return (
    /^data:image\/svg\+xml[;,]/i.test(source) ||
    new URL(source, location.href).pathname.toLowerCase().endsWith(".svg")
  );
}

export function Lightbox(props: {
  /** Empty while an Item's set loads: the Peek shows its progress on an empty
   * frame until the set arrives (#131). */
  images: LightboxImage[];
  initialIndex: number;
  /** Whether the Peek opens before its whole set is known, so a filmstrip may
   * still arrive: it keeps a strip's room while it is open, so the set never
   * resizes an image already shown (#226). */
  setArriving?: boolean;
  /** The Item's title, which names the Peek with the image it shows. */
  title: string;
  /** Where the Peek grows from and returns to while its set is empty; a
   * pointer grows a Peek from its cell (DESIGN), so every caller states it. */
  origin: HTMLElement | undefined;
  /** Whether the Peek may move now (input-modality.ts): a key opens, zooms
   * and closes it in place, scrim included, and a set that arrives after one
   * shows its controls in place (#226). */
  mayAnimate(): boolean;
  onClose(): void;
  onOpenReader?(): void;
}) {
  // Width decides layout (bars, caption, dots, nav zones), except that a short
  // touch screen, a phone on its side, takes the phone's (#223); touch decides
  // the gestures (swipe, pinch, double-tap, drag down) and their zoom range at
  // any size (#127). The phone layout has no nav zones, so it keeps the
  // gestures for a mouse too.
  const phone = createMediaQuery(peekPhoneQuery);
  const coarse = createMediaQuery(coarsePointerQuery);
  const gestures = () => coarse() || phone();
  const reduced = createMediaQuery("(prefers-reduced-motion: reduce)");
  // The image on the page, else its cell: a set that is in by the open can
  // start with a body image, which the page never drew.
  const opener = props.images[props.initialIndex]?.element;
  const origin: HTMLElement =
    (opener?.isConnected ? opener : props.origin) ??
    opener ??
    document.createElement("div");
  // The origin's corners, which a grid cell rounds for the image it clips.
  const originRadius = () =>
    Number.parseFloat(
      getComputedStyle(origin.closest(".grid-cell") ?? origin)
        .borderTopLeftRadius,
    ) || 0;
  const [index, setIndex] = createSignal(props.initialIndex);
  // The member, not the set: the set arriving around an open lead keeps it.
  const current = createMemo(
    (): LightboxImage | undefined => props.images[index()],
  );
  const pending = () => !props.images.length;
  // The overlay, not the window: installed iOS apps size it to the screen,
  // which can be taller than innerHeight.
  const [view, setView] = createSignal({
    width: innerWidth,
    height: innerHeight,
  });
  const viewWidth = () => view().width;
  const viewHeight = () => view().height;
  // What the desktop's top bar and its strip or caption take from the view,
  // which the image clears; the phone's bars lie over it (#130).
  const [bars, setBars] = createSignal<PeekBars>({ top: 0, bottom: 0 });
  const fitImage = (member: LightboxImage | undefined) =>
    fittedRect(member, viewWidth(), viewHeight(), bars());
  const [rect, setRect] = createSignal(fitImage(current()));
  const [zoom, setZoom] = createSignal(1);
  // A key zooms in place; a pointer's zoom, pan or swipe keeps the frame's
  // transition (#135).
  const [zoomInPlace, setZoomInPlace] = createSignal(false);
  // The shown image's decoded width, and the zoom at which it reaches it, at
  // least 1, which follows the fit as a resize or the bars change it.
  const [decodedWidth, setDecodedWidth] = createSignal(0);
  const native = () => Math.max(1, decodedWidth() / rect().width);
  const setNativeFrom = (image: HTMLImageElement) =>
    setDecodedWidth(image.naturalWidth);
  // The zoom as the bars name it: the phone gives the scale, the desktop
  // "1:1" at the decoded size.
  const ratio = () =>
    !phone() && Math.abs(zoom() - native()) < 0.01
      ? "1:1"
      : `${zoom().toFixed(1)}×`;
  const [pan, setPan] = createSignal({ x: 0, y: 0 });
  const [travel, setTravel] = createSignal(0);
  const [down, setDown] = createSignal(0);
  const [idle, setIdle] = createSignal(false);
  const [mapVisible, setMapVisible] = createSignal(true);
  // A clamped caption opens in full on a tap or click (#130).
  const [captionOpen, setCaptionOpen] = createSignal(false);
  const [previousCaption, setPreviousCaption] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  // Whether the frame's copy of the current image has decoded, or its own
  // element already had, as a grid lead has: until then the frame shows its
  // loading state, never the previous image (#216).
  const [decodedImage, setDecodedImage] = createSignal<LightboxImage>();
  const [sharp, setSharp] = createSignal("");
  // A loaded sharper copy stands in for the shown image, which may have
  // failed (#216).
  const shownReady = () => {
    const shown = current();
    return Boolean(
      shown &&
        (decodedImage() === shown ||
          sharp() ||
          (shown.element.complete && shown.element.naturalWidth)),
    );
  };
  const [failed, setFailed] = createSignal(false);
  // The shown image failed to load: the Peek fails with it unless a sharper
  // copy is still loading or has loaded (#131).
  const [shownBroken, setShownBroken] = createSignal(false);
  const [sharpFailed, setSharpFailed] = createSignal(false);
  const unavailable = () =>
    failed() || (shownBroken() && (!hasVariants(current()) || sharpFailed()));
  const [closing, setClosing] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const [rebasing, setRebasing] = createSignal(false);
  // A pointer grows the image from its cell, the chrome landing with it; a
  // key opens it all in place.
  const opensInPlace = !props.mayAnimate();
  // Decided as the Peek opens: giving the room back once the set is in, or on
  // paging, would resize the image too.
  const keepsStripRoom = untrack(() => Boolean(props.setArriving));
  // What a set brings, the counter, Previous and Next and the filmstrip, comes
  // in together as the image lands, or at once after a key: asked as each
  // mounts, since a set can arrive well after the Peek opens (#226).
  const inPlace = () => (untrack(props.mayAnimate) ? undefined : "");
  // Set once the Lightbox mounts, so only the caption it opens on is in place.
  let opened = false;
  let swipeTarget: number | undefined;
  let dialog!: HTMLDivElement;
  let frame!: HTMLDivElement;
  let scrim!: HTMLDivElement;
  let closeButton!: HTMLButtonElement;
  let topBar!: HTMLElement;
  let footer: HTMLElement | undefined;
  let strip: HTMLElement | undefined;
  // Where a filmstrip would sit, for a set that hasn't arrived.
  let stripRoom: HTMLElement | undefined;
  let idleTimer = 0;
  let mapTimer = 0;
  // A pointer's fly-back to the cell, which ends the Peek when it lands.
  let flight: Animation | undefined;
  // Lifted as the Peek leaves, so what it hands the page to, a Flip's
  // reader, never mounts inert (#218), and with the inert goes the hold on
  // focus, or a Tab into the live page would be pulled back to Close (#212).
  let liftInert = () => {};
  let swipeTimer = 0;
  let captionTimer = 0;
  let lastTap = 0;
  let gesture:
    | {
        x: number;
        y: number;
        time: number;
        pan: { x: number; y: number };
        axis?: "x" | "y";
        pinched?: boolean;
        moved: boolean;
        scrim: boolean;
        /** Began on a nav zone under touch: a tap there pages that way. */
        zone?: number;
        /** Where it caught the image, which was settling or springing back. */
        base: { travel: number; down: number };
      }
    | undefined;
  // When a touch last left a nav zone: the click a tap there may still send
  // its buttons is the touch's, which has already paged.
  let zoneTouchEnded = Number.NEGATIVE_INFINITY;
  const zoneClick = (direction: number) => {
    if (performance.now() - zoneTouchEnded < 600) return;
    navigate(index() + direction);
  };
  const pointers = new Map<number, { x: number; y: number }>();
  // Where a pinch began: its fingers' spread and midpoint, the zoom and pan,
  // and the swipe's or drag's offset, which stays put while it lasts. The
  // point under that midpoint follows the fingers' (#215).
  let pinch = {
    distance: 0,
    mid: { x: 0, y: 0 },
    zoom: 1,
    pan: { x: 0, y: 0 },
    offset: { x: 0, y: 0 },
  };
  // The frame's flight from its cell, which a touch doesn't catch.
  let grow: Animation | undefined;
  // Where a bent flight is bound, as its keyframes state it.
  let bound: Placement | undefined;
  // What the open does besides fly: uncover the rest of the image from its
  // cell's crop, or only fade it in. Apart from the flight, so a set that
  // fills an empty frame redirects that alone, and it can run off the main
  // thread.
  let reveal: Animation | undefined;
  const land = () => {
    grow?.cancel();
    reveal?.cancel();
  };
  // Where the frame is drawn now, mid-animation included, against its rest.
  const drawn = (): Placement => {
    const transform = getComputedStyle(frame).transform;
    if (!transform || transform === "none") return { x: 0, y: 0, scale: 1 };
    const matrix = new DOMMatrixReadOnly(transform);
    return { x: matrix.e, y: matrix.f, scale: matrix.a };
  };
  // Where the frame's own style puts it, zoomed, panned or dragged.
  const resting = (): Placement => ({
    x: pan().x + travel(),
    y: pan().y + down(),
    scale: zoom() * lightboxDragStyle(down()).scale,
  });
  // How far a flight moves in its next millisecond.
  const speedOf = (moving: Animation): Placement => {
    const now = Number(moving.currentTime ?? 0);
    const here = drawn();
    moving.currentTime = now + 1;
    const next = drawn();
    moving.currentTime = now;
    return {
      x: next.x - here.x,
      y: next.y - here.y,
      scale: next.scale - here.scale,
    };
  };
  // A filmstrip tile draws the Lead's smallest variant; body images have none
  // (#216).
  const tileSource = (image: LightboxImage) =>
    responsiveMediaSource(
      { media_url: image.src, media_variants: image.variants },
      44,
      undefined,
      devicePixelRatio,
    ).src ?? image.src;
  // A tile gets its source once it scrolls into the strip's view: a lazy
  // image's own margin would fetch a long strip whole (#216).
  let tileObserver: IntersectionObserver | undefined;
  const tileShown = new WeakMap<Element, () => void>();
  const observeTile = (tile: HTMLElement, show: () => void) => {
    const strip = tile.parentElement;
    if (typeof IntersectionObserver === "undefined" || !strip) return show();
    tileObserver ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          tileShown.get(entry.target)?.();
          tileObserver?.unobserve(entry.target);
        }
      },
      { root: strip },
    );
    tileShown.set(tile, show);
    tileObserver.observe(tile);
    onCleanup(() => tileObserver?.unobserve(tile));
  };
  const caption = () => current()?.caption ?? "";
  // "<Item title>, image N of M": the caption describes the image instead.
  const name = () => {
    const shown = pending()
      ? "loading images"
      : `image ${index() + 1} of ${props.images.length}`;
    const title = props.title.trim();
    return title
      ? `${title}, ${shown}`
      : shown[0].toUpperCase() + shown.slice(1);
  };
  // The filmstrip sits above the caption, whose height follows its text, and
  // on a desktop the image fits between the top bar and the strip or caption.
  // An open caption lies over the image, so the fit keeps the folded one's.
  // A closing Peek flies back from the rectangle it left, so that holds still.
  const measureChrome = () => {
    if (!dialog.isConnected || closing()) return;
    if (footer?.isConnected)
      dialog.style.setProperty("--lb-caption-h", `${footer.offsetHeight}px`);
    else dialog.style.removeProperty("--lb-caption-h");
    if (captionOpen()) return;
    let next = { top: 0, bottom: 0 };
    if (!phone()) {
      const box = dialog.getBoundingClientRect();
      const edges = [strip, stripRoom, caption() ? footer : undefined]
        .filter((element) => element?.isConnected)
        .map((element) => element?.getBoundingClientRect().top ?? box.bottom);
      next = {
        top: topBar.getBoundingClientRect().bottom - box.top,
        bottom: box.bottom - Math.min(box.bottom, ...edges),
      };
    }
    const previous = bars();
    if (next.top === previous.top && next.bottom === previous.bottom) return;
    setBars(next);
    setRect(fitImage(current()));
    constrainPan(pan().x, pan().y);
  };
  // Runs the refit that gives an empty frame still flying in its first image's
  // rectangle, then bends the flight to that place from where it is drawn, at
  // the speed and on the clock it has, or for a key lands it there at once
  // (#226).
  const bendToFit = (flying: Animation, refit: () => void) => {
    const before = rect();
    const from = drawn();
    refit();
    const to = rect();
    if (!props.mayAnimate()) return land();
    const start = rebase(from, before, to);
    const speed = speedOf(flying);
    bound = resting();
    speed.scale *= before.width / to.width;
    // One yet to draw its first frame starts with that frame, as it would have.
    const waiting = flying.pending;
    flying.cancel();
    grow = frame.animate(redirect(start, speed, bound, PEEK_GROW_MS), {
      duration: PEEK_GROW_MS,
    });
    if (!waiting) grow.startTime = document.timeline.currentTime;
  };
  // A bent flight states where it ends, so a zoom, pan or drag that moves the
  // image's rest hands the time left to one that ends on the frame's own style.
  createEffect(
    on(resting, (rest) => {
      if (
        !bound ||
        grow?.playState !== "running" ||
        (rest.x === bound.x && rest.y === bound.y && rest.scale === bound.scale)
      )
        return;
      bound = undefined;
      const from = drawn();
      const left = PEEK_GROW_MS - Number(grow.currentTime ?? 0);
      grow.cancel();
      grow = frame.animate(
        [{ offset: 0, transform: placementTransform(from) }],
        { duration: left, easing: PEEK_EASING },
      );
    }),
  );
  // What a set brings, the counter, Previous and Next and the filmstrip, comes
  // in on the clock of the flight it joins, so it lands with the image, but
  // never partway through its fade; with no flight it needs no wait. A flight
  // only now starting starts with it (#226).
  const landWithImage = () => {
    const fading = Number(document.timeline.currentTime) - PEEK_CHROME_DELAY_MS;
    const start =
      grow?.playState === "running" ? Number(grow.startTime ?? fading) : fading;
    const clock = Math.max(fading, start);
    // The counter sits in the top bar, so while the bar is still coming in on
    // the same clock, the counter comes in with it and needs no fade.
    const onTheBarsClock =
      grow?.pending ||
      (!bound && grow?.playState === "running" && start === clock);
    const counter = dialog.querySelector<HTMLElement>(".lb-counter");
    if (counter && onTheBarsClock && getComputedStyle(topBar).opacity !== "1")
      counter.dataset.inPlace = "";
    if (grow?.pending) return;
    for (const part of dialog.querySelectorAll(
      ".lb-counter, .lb-nav, .lb-strip",
    )) {
      // biome-ignore lint/plugin: this sets when the entrance started, where the rule is about how a spec waits for one.
      for (const entrance of part.getAnimations()) entrance.startTime = clock;
    }
  };
  const trackCaptionHeight = (element: HTMLElement) => {
    footer = element;
    // The strip drops back once the caption bar is gone.
    onCleanup(() => {
      footer = undefined;
      queueMicrotask(measureChrome);
    });
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(measureChrome);
    resize.observe(element, { box: "border-box" });
    onCleanup(() => resize.disconnect());
  };
  const shownIndex = () =>
    imageIndex(
      index(),
      Math.abs(travel()) >= (viewWidth() + 24) / 2
        ? travel() < 0
          ? 1
          : -1
        : 0,
      props.images.length,
    );
  const wake = () => {
    setIdle(false);
    clearTimeout(idleTimer);
    // An open caption is being read, so the chrome stays until it folds.
    idleTimer = window.setTimeout(() => setIdle(!captionOpen()), 3000);
  };
  const showMap = () => {
    setMapVisible(true);
    clearTimeout(mapTimer);
    mapTimer = window.setTimeout(() => setMapVisible(false), 1200);
  };
  // Pan and zoom measure from the fitted rectangle, which a desktop's bars
  // put below the view's centre (#215).
  const constrainPan = (x: number, y: number, scale = zoom()) => {
    setPan(clampPan(rect(), view(), scale, { x, y }));
    showMap();
  };
  const clampZoom = (scale: number) =>
    Math.max(
      1,
      Math.min(gestures() ? Math.max(6, fillZoom()) : native(), scale),
    );
  // Zooms about (x, y), the image's centre by default. A key zooms in place,
  // without the frame's transition (#135).
  const setScale = (
    scale: number,
    {
      x = rect().left + rect().width / 2,
      y = rect().top + rect().height / 2,
      inPlace = false,
    }: { x?: number; y?: number; inPlace?: boolean } = {},
  ) => {
    if (native() <= 1) return;
    setZoomInPlace(inPlace);
    const next = clampZoom(scale);
    const target = panAbout(rect(), pan(), zoom(), next, { x, y });
    setZoom(next);
    constrainPan(target.x, target.y, next);
    wake();
  };
  // The zoom at which the image fills the view, its short side edge to edge:
  // a double-tap goes there when that is more than 2× (#130).
  const fillZoom = () =>
    Math.max(viewWidth() / rect().width, viewHeight() / rect().height);
  // Where zooming in goes: under the gestures a double-tap's fill or 2×, else
  // the decoded size. Zoom is offered only when that is at least 1.1× (#219).
  const zoomTarget = () =>
    native() > 1
      ? clampZoom(gestures() ? Math.max(2, fillZoom()) : native())
      : 1;
  const zoomable = () => zoomTarget() >= 1.1;
  // A key zooms as a double-tap does, about the image's centre.
  const toggleZoom = () => {
    if (zoom() > 1) setScale(1, { inPlace: !props.mayAnimate() });
    else if (zoomable())
      setScale(zoomTarget(), { inPlace: !props.mayAnimate() });
  };
  const openOriginal = () => {
    const member = current();
    if (member) window.open(member.src, "_blank", "noopener,noreferrer");
  };
  // Closing the ? card hands focus back to the control that had it, or to
  // Close when that control has gone.
  const help = createPeekHelp({
    dialog: () => dialog,
    fallback: () => closeButton,
  });
  // Leaves once: marks the Peek closing, runs this way out's motion, then
  // hands the keyboard back. False when it is already leaving.
  const leave = (motion?: () => void) => {
    if (closing()) return false;
    setClosing(true);
    motion?.();
    closeOverlay("lightbox");
    liftInert();
    return true;
  };
  // A key closes in place and hands over at once, as the reader's in-place
  // close skips READER_EXIT_MS.
  const close = (dismiss = false) => {
    if (closing()) return;
    if (!props.mayAnimate()) {
      if (leave()) props.onClose();
      return;
    }
    // Read before the Peek is marked closing, which hides the chrome: a close
    // while it is still coming in takes each part from where it is.
    // A part inside another, as the counter in the top bar, fades with it, and
    // only holds its own.
    const parts =
      ".lb-chrome, .lb-counter, .lb-zone, .lb-nav, .lb-dots, .lb-strip, .lb-minimap, .lb-help";
    const chrome = Array.from(
      dialog.querySelectorAll<HTMLElement>(parts),
      (part) => {
        const { opacity } = getComputedStyle(part);
        const inside = part.parentElement?.closest(parts);
        return { part, opacity, end: inside ? opacity : 0 };
      },
    );
    leave(() => {
      const duration = reduced()
        ? dismiss
          ? 0
          : 90
        : dismiss
          ? 200
          : PEEK_CLOSE_MS;
      const timing = {
        duration,
        easing: PEEK_EASING,
        fill: "forwards",
      } as const;
      const destination = origin.getBoundingClientRect();
      // An origin with no box has nowhere to fly back to.
      if (reduced() || !destination.width)
        flight = frame.animate(
          [{ opacity: getComputedStyle(frame).opacity }, { opacity: 0 }],
          timing,
        );
      else {
        const cell = coverCell(destination, originRadius(), rect());
        const { clipPath } = getComputedStyle(frame);
        flight = frame.animate(
          [
            { transform: placementTransform(drawn()) },
            { transform: placementTransform(cell.placement) },
          ],
          timing,
        );
        frame.animate(
          [
            { clipPath: clipPath === "none" ? wholeImage : clipPath },
            { clipPath: cell.crop },
          ],
          timing,
        );
      }
      scrim.animate(
        [{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }],
        timing,
      );
      for (const { part, opacity, end } of chrome)
        part.animate([{ opacity }, { opacity: end }], timing);
      // It ends when the fly-back lands, as the Dock's fade does: a timer
      // cut it short at a slow frame rate or on a busy main thread (#220).
      flight.finished.then(props.onClose, () => {});
    });
  };
  // A Flip's reader takes the Peek's place at once, so nothing flies back to
  // the cell: the Peek unmounts as the reader opens.
  const openReader = () => {
    if (props.onOpenReader && leave()) props.onOpenReader();
  };
  const navigate = (next: number) => {
    if (closing() || pending()) return;
    clearTimeout(swipeTimer);
    swipeTarget = undefined;
    const target = imageIndex(next, 0, props.images.length);
    if (target === index()) {
      // Stays for a key too (input-modality.ts).
      if (!reduced() && props.images.length > 1)
        frame.animate(
          [
            { translate: "0px" },
            { translate: `${next < index() ? 16 : -16}px` },
            { translate: "0px" },
          ],
          { duration: 160, easing: PEEK_EASING },
        );
      return;
    }
    clearTimeout(captionTimer);
    setPreviousCaption(reduced() ? "" : caption());
    captionTimer = window.setTimeout(() => setPreviousCaption(""), 120);
    gesture = undefined;
    pointers.clear();
    // A flight still running belongs to the outgoing image.
    land();
    // The neighbour has already slid into place. Reuse the main frame there
    // without animating it back from the outgoing image's position.
    batch(() => {
      setRebasing(true);
      setDragging(false);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setTravel(0);
      setDown(0);
      setRect(fitImage(props.images[target]));
      setIndex(target);
    });
    frame.getBoundingClientRect();
    setRebasing(false);
    wake();
  };
  const finishSwipe = () => {
    if (swipeTarget === undefined) return;
    const target = swipeTarget;
    swipeTarget = undefined;
    clearTimeout(swipeTimer);
    // A cancelled swipe simply settles; it is not an attempt to navigate
    // beyond the gallery boundary and must not trigger the edge bounce.
    if (target !== index()) navigate(target);
    wake();
  };
  // A new caption arrives folded, and the chrome the image clears may change
  // with it, with the strip, or with the layout.
  let count = props.images.length;
  createEffect(
    on(
      () => [caption(), props.images.length, phone()],
      () => {
        // The body's images reach a Peek already open, on its lead or empty.
        const arrived = props.images.length !== count;
        // The first image's rectangle replaces the empty frame's, which shows
        // nothing to move unless it is still flying in.
        const filled = arrived && !count;
        count = props.images.length;
        setCaptionOpen(false);
        const refit = () => {
          if (filled) setRect(fitImage(current()));
          measureChrome();
        };
        if (filled && grow?.playState === "running") bendToFit(grow, refit);
        else refit();
        if (arrived) landWithImage();
      },
      { defer: true },
    ),
  );
  // A resize only refits the member; a new member clears what its images
  // did, while the shown one stays broken, as its element doesn't reload.
  createEffect(
    on(current, () => {
      setShownBroken(false);
      setSharpFailed(false);
    }),
  );
  // The current image and one neighbour on each side load; the rest wait,
  // lazy, until the Peek reaches them (#216).
  createEffect(() => {
    for (const image of props.images.slice(
      Math.max(0, index() - 1),
      index() + 2,
    ))
      if (image.element.loading !== "eager") image.element.loading = "eager";
  });
  createEffect(() => {
    const member = current();
    let cancelled = false;
    let timeout = 0;
    setSharp("");
    setFailed(false);
    if (!member) {
      setLoading(true);
      return;
    }
    const naturalWidth = member.element.naturalWidth;
    setNativeFrom(member.element);
    const prefetch = () => {
      for (const neighbour of [
        props.images[index() - 1],
        props.images[index() + 1],
      ]) {
        if (neighbour) {
          const image = new Image();
          image.src = originalSource(neighbour);
        }
      }
    };
    if (hasVariants(member)) {
      setLoading(true);
      const image = new Image();
      const settle = (ok: boolean) => {
        if (cancelled) return;
        cancelled = true;
        clearTimeout(timeout);
        setLoading(false);
        if (ok) {
          setSharp(image.src);
          setNativeFrom(image);
        }
        setSharpFailed(!ok);
        prefetch();
      };
      image.onload = () => {
        void image.decode().then(
          () => settle(true),
          () => settle(false),
        );
      };
      image.onerror = () => settle(false);
      timeout = window.setTimeout(() => settle(false), 8000);
      image.src = originalSource(member);
      onCleanup(() => {
        image.onload = null;
        image.onerror = null;
      });
    } else {
      setLoading(false);
      // An element without a source, as a grid image with loading off, has
      // nothing to decode: the shown image reports its own load.
      const element = member.element;
      if (
        !naturalWidth &&
        (element.currentSrc || element.getAttribute("src"))
      ) {
        // A lazy body image made eager above starts loading only now, and
        // its decode rejects until it has: wait for its load (#216). One
        // already complete with no size has loaded if it decodes, as an SVG
        // with only a viewBox does under any URL; else it has failed, unless
        // it is an SVG whose decode WebKit may reject: a broken one fails
        // through the shown image's error (#212).
        const loaded = new Promise<void>((resolve, reject) => {
          if (element.complete) {
            if (element.naturalWidth) return resolve();
            return void element
              .decode()
              .then(resolve, () => (isSvg(element) ? resolve() : reject()));
          }
          element.addEventListener("load", () => resolve(), { once: true });
          element.addEventListener("error", () => reject(), { once: true });
        });
        // Once it has loaded, a decode that rejects still leaves an image
        // the browser draws: only the load's error fails the Peek.
        void loaded
          .then(() => element.decode().catch(() => {}))
          .then(
            () => {
              if (!cancelled) {
                // Detached grid images may initially have only fallback geometry.
                if (
                  !member.element.isConnected &&
                  !(member.width && member.height)
                )
                  setRect(fitImage(member));
                setNativeFrom(member.element);
                prefetch();
              }
            },
            () => {
              if (!cancelled) {
                setFailed(true);
                prefetch();
              }
            },
          );
      } else prefetch();
    }
    onCleanup(() => {
      cancelled = true;
      clearTimeout(timeout);
    });
  });
  const onKey = (event: KeyboardEvent) => {
    if (
      keyOwnership().owner !== "lightbox" ||
      event.defaultPrevented ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    const command = lightboxCommand(event.key);
    event.stopImmediatePropagation();
    // Enter and Space press the focused control: a button natively, a
    // role="button" (the clamped caption) by its click. Background keys still
    // never see them.
    const focused = document.activeElement;
    if (
      command === "press" &&
      !closing() &&
      focused instanceof HTMLElement &&
      dialog.contains(focused) &&
      (focused instanceof HTMLButtonElement ||
        focused.getAttribute("role") === "button")
    ) {
      wake();
      if (!(focused instanceof HTMLButtonElement)) {
        event.preventDefault();
        if (!event.repeat) focused.click();
      }
      return;
    }
    event.preventDefault();
    if (closing()) return;
    wake();
    switch (command) {
      case "close":
        // The ? card is part of the Peek, so Escape closes it first.
        if (help.open() && event.key === "Escape") help.show(false);
        else close();
        break;
      case "next":
        navigate(index() + 1);
        break;
      case "previous":
        navigate(index() - 1);
        break;
      case "first":
        navigate(0);
        break;
      case "last":
        navigate(props.images.length - 1);
        break;
      case "zoom":
        toggleZoom();
        break;
      case "reader":
        openReader();
        break;
      case "original":
        openOriginal();
        break;
      case "help":
        help.show(!help.open());
        break;
      case "tab": {
        const controls = Array.from(
          dialog.querySelectorAll<HTMLElement>("button, [role='button']"),
        ).filter(
          (button) =>
            button.getClientRects().length &&
            button.tabIndex >= 0 &&
            !(button as HTMLButtonElement).disabled,
        );
        const position = controls.indexOf(
          document.activeElement as HTMLElement,
        );
        controls[
          (position + (event.shiftKey ? -1 : 1) + controls.length) %
            controls.length
        ]?.focus();
        break;
      }
    }
  };
  onMount(() => {
    opened = true;
    // The notice stack stays live, so a toast shows and is spoken (#218).
    const liftPageInert = inertOutside(dialog);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    pushOverlay("lightbox", () => close());
    // Own modal keys before background controls (including tag filters).
    window.addEventListener("keydown", onKey, true);
    const keepFocus = (event: FocusEvent) => {
      if (!dialog.contains(event.target as Node)) focusQuietly(closeButton);
    };
    document.addEventListener("focusin", keepFocus);
    liftInert = () => {
      document.removeEventListener("focusin", keepFocus);
      liftPageInert();
    };
    focusQuietly(closeButton);
    wake();
    const measure = () => {
      const box = dialog.getBoundingClientRect();
      return { width: box.width, height: box.height };
    };
    const fitTo = (next: { width: number; height: number }) =>
      batch(() => {
        setView(next);
        measureChrome();
        setRect(fitImage(current()));
      });
    fitTo(measure());
    const resize =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            const next = measure();
            if (next.width === viewWidth() && next.height === viewHeight())
              return;
            fitTo(next);
            constrainPan(pan().x, pan().y);
          });
    resize?.observe(dialog);
    if (!opensInPlace) {
      const from = origin.getBoundingClientRect();
      const timing = {
        duration: reduced() ? 90 : PEEK_GROW_MS,
        easing: PEEK_EASING,
      };
      const fadeIn = [{ opacity: 0 }, { opacity: 1 }];
      // An origin with no box, as a cell's missing image, has nothing to grow from.
      if (reduced() || !from.width) reveal = frame.animate(fadeIn, timing);
      else {
        const cell = coverCell(from, originRadius(), rect());
        grow = frame.animate(
          [{ offset: 0, transform: placementTransform(cell.placement) }],
          timing,
        );
        reveal = frame.animate(
          [{ clipPath: cell.crop }, { clipPath: wholeImage }],
          timing,
        );
      }
      scrim.animate(fadeIn, timing);
    }
    onCleanup(() => {
      resize?.disconnect();
      window.removeEventListener("keydown", onKey, true);
      closeOverlay("lightbox");
      clearTimeout(idleTimer);
      clearTimeout(mapTimer);
      // Unmounted another way, the Peek mustn't close again once it lands.
      flight?.cancel();
      clearTimeout(swipeTimer);
      clearTimeout(captionTimer);
      liftInert();
      document.body.style.overflow = overflow;
      if (origin.isConnected) origin.focus({ preventScroll: true });
    });
  });
  const pointerDown = (event: PointerEvent) => {
    setZoomInPlace(false);
    const target = event.target as HTMLElement;
    // Under touch a nav zone, its button included, is part of the image: a
    // touch that moves on it swipes, and one that doesn't pages (#215).
    const zone = coarse()
      ? target.closest<HTMLElement>(".lb-zone")?.dataset.direction
      : undefined;
    if (
      (!zone &&
        target.closest("button, .lb-help, #lb-caption[role='button']")) ||
      closing()
    )
      return;
    // A touch on the image as it moves, settling after a swipe or springing
    // back from a drag, catches it where it is: a settling swipe lands on its
    // image first, so a new swipe goes on from there (#215).
    let base = { travel: 0, down: 0 };
    if (
      !pointers.size &&
      zoom() === 1 &&
      gestures() &&
      grow?.playState !== "running"
    ) {
      const from = index();
      const caught = drawn();
      finishSwipe();
      base = {
        travel: caught.x + (index() - from) * (viewWidth() + 24),
        down: Math.max(0, caught.y),
      };
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dialog.setPointerCapture(event.pointerId);
    if (pointers.size === 2 && gestures()) {
      const [a, b] = [...pointers.values()];
      pinch = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        zoom: zoom(),
        pan: pan(),
        offset: { x: travel(), y: down() },
      };
      // A second finger mid-swipe holds the image where it is; it settles
      // once every finger lifts.
      if (gesture) gesture.pinched = true;
    } else {
      gesture = {
        x: event.clientX,
        y: event.clientY,
        time: performance.now(),
        pan: pan(),
        axis: base.travel ? "x" : base.down ? "y" : undefined,
        moved: false,
        scrim: event.target === scrim,
        zone: zone ? Number(zone) : undefined,
        base,
      };
      setTravel(base.travel);
      setDown(base.down);
    }
    setDragging(true);
  };
  const pointerMove = (event: PointerEvent) => {
    if (!gestures()) wake();
    if (!pointers.has(event.pointerId) || !gesture) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2 && gestures()) {
      if (native() <= 1) return;
      const [a, b] = [...pointers.values()];
      setZoomInPlace(false);
      const next = clampZoom(
        (pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) /
          Math.max(1, pinch.distance),
      );
      const shifted = {
        ...rect(),
        left: rect().left + pinch.offset.x,
        top: rect().top + pinch.offset.y,
      };
      const target = panAbout(shifted, pinch.pan, pinch.zoom, next, pinch.mid, {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      });
      setZoom(next);
      constrainPan(target.x, target.y, next);
      wake();
      return;
    }
    if (gesture.pinched) return;
    const x = event.clientX - gesture.x;
    const y = event.clientY - gesture.y;
    if (Math.hypot(x, y) >= 8) gesture.moved = true;
    if (zoom() > 1) {
      constrainPan(gesture.pan.x + x, gesture.pan.y + y);
      return;
    }
    if (!gestures()) return;
    if (!gesture.axis && Math.max(Math.abs(x), Math.abs(y)) > 8)
      gesture.axis = Math.abs(x) > Math.abs(y) ? "x" : "y";
    if (gesture.axis === "x") {
      const atEnd =
        (index() === 0 && x > 0) ||
        (index() === props.images.length - 1 && x < 0);
      setTravel(
        gesture.base.travel +
          (atEnd ? Math.sign(x) * Math.min(16, Math.abs(x) / 5) : x),
      );
      setIdle(true);
    } else if (gesture.axis === "y") {
      const drag = beginSheetDrag("touch", gesture.y, gesture.time, 0);
      if (drag)
        setDown(
          gesture.base.down
            ? Math.max(0, gesture.base.down + y)
            : lightboxDragOffset(drag, event.clientY),
        );
      if (down()) setIdle(true);
    }
  };
  const pointerEnd = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (pointers.size) return;
    setDragging(false);
    if (!gesture) return;
    const previous = gesture;
    gesture = undefined;
    if (event.type === "pointercancel") {
      setTravel(0);
      setDown(0);
      wake();
      return;
    }
    if (previous.pinched) {
      setTravel(0);
      setDown(0);
      wake();
      return;
    }
    const tap = lightboxTap(previous, event.clientX, event.clientY);
    if (previous.zone) {
      zoneTouchEnded = performance.now();
      if (tap) {
        navigate(index() + previous.zone);
        return;
      }
    }
    if (tap === "scrim") {
      close();
      return;
    }
    if (zoom() === 1 && previous.axis === "y") {
      const drag = beginSheetDrag("touch", previous.y, previous.time, 0);
      if (
        drag &&
        shouldDismissLightbox(
          drag,
          event.clientY,
          performance.now(),
          previous.base.down,
        )
      ) {
        close(true);
        return;
      }
      setDown(0);
      wake();
    } else if (zoom() === 1 && previous.axis === "x") {
      // Past halfway it goes where it lies; a flick goes the finger's way.
      const moved = event.clientX - previous.x;
      const distance = previous.base.travel + moved;
      const next = imageIndex(
        index(),
        Math.abs(distance) >= (viewWidth() + 24) / 2
          ? -Math.sign(distance)
          : Math.abs(moved) / Math.max(1, performance.now() - previous.time) >
              0.5
            ? -Math.sign(moved)
            : 0,
        props.images.length,
      );
      swipeTarget = next;
      setTravel((index() - next) * (viewWidth() + 24));
      // transitionend owns the handoff; the timer covers absent transitions
      // (including reduced motion or releasing at the exact destination).
      swipeTimer = window.setTimeout(finishSwipe, reduced() ? 0 : 280);
    } else if (tap && gestures()) {
      const now = performance.now();
      if (now - lastTap < 300)
        setScale(zoom() > 1 ? 1 : zoomTarget(), {
          x: event.clientX,
          y: event.clientY,
        });
      lastTap = now;
      wake();
    }
  };
  const frameStyle = () => {
    const r = rect();
    const drag = lightboxDragStyle(down());
    return {
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
      transform: `translate(${pan().x + travel()}px, ${pan().y + down()}px) scale(${zoom() * drag.scale})`,
      "border-radius": `${drag.radius}px`,
    };
  };
  return (
    <Portal>
      <div
        ref={dialog}
        class="lb-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={name()}
        aria-describedby={caption() ? "lb-caption" : undefined}
        aria-busy={pending() || undefined}
        data-idle={idle() ? "" : undefined}
        data-zoom={zoom() > 1 ? "" : undefined}
        data-zoom-in-place={zoomInPlace() ? "" : undefined}
        data-closing={closing() ? "" : undefined}
        data-dragging={dragging() ? "" : undefined}
        data-rebasing={rebasing() ? "" : undefined}
        data-instant={opensInPlace ? "" : undefined}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerEnd}
        onPointerCancel={pointerEnd}
        onWheel={(event) => {
          // An open caption scrolls its own text.
          if ((event.target as HTMLElement).closest("#lb-caption[data-open]"))
            return;
          event.preventDefault();
          if (!phone() && native() > 1)
            setScale(zoom() * Math.exp(-event.deltaY * 0.002), {
              x: event.clientX,
              y: event.clientY,
            });
        }}
      >
        <div
          ref={scrim}
          class="lb-scrim"
          style={{ opacity: lightboxDragStyle(down()).opacity / 0.94 }}
        />
        <Show when={gestures() && zoom() === 1 && travel() !== 0}>
          <For each={[-1, 1]}>
            {(offset) => {
              const neighbour = () => props.images[index() + offset];
              return (
                <Show when={neighbour()}>
                  {(member) => {
                    const r = fitImage(member());
                    return (
                      <img
                        class="lb-neighbour"
                        src={member().element.currentSrc || member().src}
                        alt=""
                        style={{
                          left: `${r.left}px`,
                          top: `${r.top}px`,
                          width: `${r.width}px`,
                          height: `${r.height}px`,
                          transform: `translateX(${offset * (viewWidth() + 24) + travel()}px)`,
                        }}
                      />
                    );
                  }}
                </Show>
              );
            }}
          </For>
        </Show>
        <div
          ref={frame}
          class="lb-frame"
          data-pending={pending() ? "" : undefined}
          style={frameStyle()}
          onTransitionEnd={(event) => {
            if (event.target === frame && event.propertyName === "transform")
              finishSwipe();
          }}
        >
          <Show
            when={!unavailable()}
            fallback={
              <div class="lb-failure" role="status">
                <Icon name="status-broken" size={24} />
                <span>Image could not be loaded.</span>
                <button type="button" onClick={openOriginal}>
                  Open original <Icon name="open-original" />
                </button>
              </div>
            }
          >
            {/* One <img> per image: a reused one keeps drawing the previous
                image until the next loads (#216). */}
            <Show when={current()} keyed>
              {(member) => (
                <img
                  class="lb-image"
                  classList={{ "lb-soft": hasVariants(member) }}
                  src={member.element.currentSrc || member.src}
                  alt={member.alt}
                  draggable={false}
                  data-decoded={shownReady() ? "" : undefined}
                  onLoad={(event) => {
                    const image = event.currentTarget;
                    if (!sharp()) setNativeFrom(image);
                    // A decode that rejects after the load still draws
                    // what loaded, so either way the image is shown.
                    const decoded = () => setDecodedImage(member);
                    void image.decode().then(decoded, decoded);
                  }}
                  onError={() => setShownBroken(true)}
                />
              )}
            </Show>
            <Show when={sharp()}>
              <img
                class="lb-image lb-sharp"
                src={sharp()}
                alt=""
                draggable={false}
              />
            </Show>
            <Show when={loading() || !shownReady()}>
              <div class="lb-progress">
                <i />
              </div>
            </Show>
          </Show>
        </div>
        <Show when={!phone() && props.images.length > 1 && zoom() === 1}>
          <For each={[-1, 1]}>
            {(direction) => {
              // Read once: with it read in the markup, each page would ask
              // again, and an entrance removed and put back restarts.
              const mountedInPlace = inPlace();
              return (
                <div
                  class={`lb-zone lb-zone-${direction === -1 ? "prev" : "next"}`}
                  data-direction={direction}
                >
                  <button
                    type="button"
                    class="lb-control lb-nav has-tooltip"
                    data-in-place={mountedInPlace}
                    aria-label={
                      direction === -1 ? "Previous image" : "Next image"
                    }
                    aria-disabled={
                      imageIndex(index(), direction, props.images.length) ===
                      index()
                    }
                    onClick={() => zoneClick(direction)}
                  >
                    <Icon
                      name={direction === -1 ? "previous-item" : "next-item"}
                      size={20}
                    />
                    <TooltipBubble
                      name={direction === -1 ? "Previous image" : "Next image"}
                      shortcut={direction === -1 ? "←" : "→"}
                      visualOnly
                    />
                  </button>
                  {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: A pointer-only hit area beside the named Previous and Next image buttons: out of the Tab order, and a press never focuses it. */}
                  <button
                    type="button"
                    class="lb-zone-hit"
                    tabindex="-1"
                    aria-hidden="true"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => zoneClick(direction)}
                  />
                </div>
              );
            }}
          </For>
        </Show>
        <header class="lb-top lb-chrome" ref={topBar}>
          <div class="lb-identity">
            <Show when={props.images.length > 1}>
              <span
                class="lb-counter"
                // One there from the start comes in with the top bar.
                data-in-place={opened ? inPlace() : ""}
                aria-live="polite"
                aria-atomic="true"
              >
                {shownIndex() + 1} / {props.images.length}
                <Show when={zoom() > 1}>
                  {/* The desktop draws its ratio beside the counter, so the
                      counter only speaks it, as the phone's says it (#218). */}
                  <span class={phone() ? undefined : "sr-only"}>
                    {" "}
                    · {ratio()}
                  </span>
                </Show>
              </span>
            </Show>
            <Show when={zoom() > 1 && (!phone() || props.images.length === 1)}>
              <span class="lb-ratio" aria-hidden="true">
                {ratio()}
              </span>
            </Show>
            <Show when={props.images.length === 1}>
              {/* A single image has no counter, so its zoom speaks here, in
                  the counter's words (#218). */}
              <span class="sr-only" aria-live="polite" aria-atomic="true">
                {zoom() > 1 ? ratio() : ""}
              </span>
            </Show>
          </div>
          <div class="lb-actions">
            <Show when={zoom() > 1 || zoomable()}>
              <button
                type="button"
                class="lb-control has-tooltip"
                aria-label={zoom() > 1 ? "Zoom out" : "Zoom in"}
                onClick={toggleZoom}
              >
                <Icon name={zoom() > 1 ? "zoom-out" : "zoom-in"} size={20} />
                <TooltipBubble
                  name={zoom() > 1 ? "Zoom out" : "Zoom in"}
                  shortcut="z"
                  visualOnly
                />
              </button>
            </Show>
            <Show when={!pending()}>
              <button
                type="button"
                class="lb-control has-tooltip"
                aria-label="Open original"
                onClick={openOriginal}
              >
                <Icon name="open-original" size={20} />
                <TooltipBubble name="Open original" shortcut="v" visualOnly />
              </button>
            </Show>
            <Show when={props.onOpenReader}>
              <button
                type="button"
                class="lb-control has-tooltip"
                aria-label="Flip to reader"
                onClick={openReader}
              >
                <Icon name="newspaper" size={20} />
                <TooltipBubble name="Flip to reader" shortcut="o" visualOnly />
              </button>
            </Show>
            <button
              ref={closeButton}
              type="button"
              class="lb-control lb-close has-tooltip"
              aria-label="Close Peek"
              onClick={() => close()}
            >
              <Icon name="close" size={20} />
              <TooltipBubble name="Close" shortcut="Esc" visualOnly />
            </button>
          </div>
        </header>
        <Show when={caption() || previousCaption() || phone()}>
          <footer
            class="lb-caption lb-chrome"
            data-bare={caption() ? undefined : ""}
            ref={trackCaptionHeight}
          >
            <Show when={caption()} keyed>
              {(text) => {
                // The caption a key opens on arrives in place; a later one
                // still crossfades with the caption it replaces (#89, #90).
                const inPlace = opensInPlace && !opened;
                // Two lines show until a tap or click opens the rest.
                const [clamped, setClamped] = createSignal(false);
                const toggles = () => clamped() || captionOpen();
                const track = (element: HTMLParagraphElement) => {
                  const measure = () => {
                    if (!captionOpen())
                      setClamped(
                        element.scrollHeight - element.clientHeight > 1,
                      );
                  };
                  queueMicrotask(measure);
                  if (typeof ResizeObserver === "undefined") return;
                  const resize = new ResizeObserver(measure);
                  resize.observe(element);
                  onCleanup(() => resize.disconnect());
                };
                return (
                  // biome-ignore lint/a11y/useAriaPropsSupportedByRole lint/a11y/useKeyWithClickEvents: Only a clamped or open caption is a button, and the Peek's window key handler owns every key it gets.
                  <p
                    ref={track}
                    id="lb-caption"
                    dir="auto"
                    role={toggles() ? "button" : undefined}
                    tabindex={toggles() ? 0 : undefined}
                    aria-expanded={
                      toggles() ? (captionOpen() ? "true" : "false") : undefined
                    }
                    data-open={captionOpen() ? "" : undefined}
                    data-in-place={inPlace ? "" : undefined}
                    onClick={() => {
                      if (!toggles()) return;
                      setCaptionOpen(!captionOpen());
                      wake();
                    }}
                  >
                    {text}
                  </p>
                );
              }}
            </Show>
            <Show when={previousCaption()}>
              {(text) => (
                <p class="lb-caption-previous" aria-hidden="true">
                  {text()}
                </p>
              )}
            </Show>
            <Show when={phone()}>
              <i class="lb-grabber" />
            </Show>
          </footer>
        </Show>
        <Show
          when={phone() && props.images.length > 1 && props.images.length <= 8}
        >
          <div class="lb-dots" aria-hidden="true">
            <For each={props.images}>
              {(_, i) => (
                <span data-current={i() === shownIndex() ? "" : undefined} />
              )}
            </For>
          </div>
        </Show>
        <Show when={keepsStripRoom}>
          <div
            class="lb-strip-room"
            ref={(element) => {
              stripRoom = element;
            }}
          />
        </Show>
        <Show when={props.images.length >= 9}>
          <div
            class="lb-strip"
            data-in-place={inPlace()}
            ref={(element) => {
              strip = element;
              onCleanup(() => {
                strip = undefined;
                tileObserver?.disconnect();
                tileObserver = undefined;
              });
            }}
          >
            <For each={props.images}>
              {(member, i) => {
                let tile!: HTMLButtonElement;
                const [seen, setSeen] = createSignal(false);
                onMount(() => observeTile(tile, () => setSeen(true)));
                createEffect(() => {
                  if (index() === i())
                    tile?.scrollIntoView({
                      block: "nearest",
                      inline: "nearest",
                    });
                });
                return (
                  <button
                    ref={tile}
                    type="button"
                    aria-label={`Image ${i() + 1}`}
                    aria-current={i() === index()}
                    onClick={() => navigate(i())}
                  >
                    <img
                      src={seen() ? tileSource(member) : undefined}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />
                  </button>
                );
              }}
            </For>
          </div>
        </Show>
        <Show
          when={
            !phone() &&
            zoom() > 1 &&
            rect().width * zoom() > viewWidth() &&
            rect().height * zoom() > viewHeight()
          }
        >
          <div class="lb-minimap" style={{ opacity: mapVisible() ? 1 : 0 }}>
            <img src={current()?.element.currentSrc || current()?.src} alt="" />
            <i
              style={{
                width: `${(100 * viewWidth()) / (rect().width * zoom())}%`,
                height: `${(100 * viewHeight()) / (rect().height * zoom())}%`,
                left: `${50 - (100 * (rect().left + rect().width / 2 + pan().x)) / (rect().width * zoom())}%`,
                top: `${50 - (100 * (rect().top + rect().height / 2 + pan().y)) / (rect().height * zoom())}%`,
              }}
            />
          </div>
        </Show>
        <help.Card
          label="Image keyboard help"
          heading={
            // An empty set is still loading, so it has no count yet (#131).
            props.images.length
              ? `IMAGE · ${index() + 1} OF ${props.images.length}`
              : "IMAGE · LOADING"
          }
          bindings={
            props.onOpenReader
              ? [...lightboxBindings, peekFlipBinding]
              : lightboxBindings
          }
        />
      </div>
    </Portal>
  );
}
