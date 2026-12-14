import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "../components/Icon";
import { TooltipBubble } from "../components/Tooltip";
import type { Item } from "../types";
import type { StageState, VideoDock } from "../video-dock";
import { videoItemID } from "../video-item";
import type { VideoPlayer as VideoPlayerHandle } from "../youtube-player";
import { PEEK_CLOSE_MS, PEEK_EASING, PEEK_GROW_MS } from "./peek-motion";
import { VideoPeek } from "./VideoPeek";
import { VideoPlayer } from "./VideoPlayer";

const FLIP_MS = 220;
const FLIP_EASING = "cubic-bezier(.32, .72, 0, 1)";

/** Whether focus is in the Docked player, whose presses the page never sees:
 * focus that went there stayed inside the Dock, so it is never an outside
 * click for an Overlay (GLOSSARY, Dock; #221). */
export function focusInDockedPlayer() {
  const active = document.activeElement;
  return (
    active instanceof HTMLIFrameElement &&
    Boolean(active.closest('.video-stage[data-mode="dock"]'))
  );
}

/** Where a Peek flies back to: its origin's box, while it is in view. */
function landing(origin: HTMLElement | undefined) {
  if (!origin?.isConnected) return undefined;
  const box = origin.getBoundingClientRect();
  return box.width &&
    box.bottom > 0 &&
    box.top < innerHeight &&
    box.right > 0 &&
    box.left < innerWidth
    ? box
    : undefined;
}

/**
 * The single host for a Peeked or Docked video. It never moves in the DOM;
 * changing mode restyles it in place so the iframe keeps playing.
 */
export function VideoStage(props: {
  dock: VideoDock;
  /** Another Overlay covers the Dock, which then waits dimmed and inert. */
  covered: boolean;
  /** An Overlay is open beside the Dock, such as Search (#221). */
  besideOverlay: boolean;
  /** Whether a Peek opening, Docking or Expanding now may move (input-modality.ts). */
  mayAnimate(): boolean;
  /** Where a new Peek grows from for a pointer: its cell's image (#135). */
  origin(): HTMLElement | undefined;
  onExpand(): void;
  /** The stage has gone and dropped focus to the page (#134). */
  onLeave(): void;
  /** The Docked player has handed the keys back to the page (#221). */
  onRelease(): void;
  onFlip(item: Item): void;
  onOriginal(item: Item): void;
}) {
  return (
    <Show when={props.dock.current()}>
      {(video) => (
        <Stage
          dock={props.dock}
          item={video().item}
          videoKey={video().key}
          start={video().start}
          covered={props.covered}
          besideOverlay={props.besideOverlay}
          mayAnimate={props.mayAnimate}
          origin={props.origin}
          onExpand={props.onExpand}
          onLeave={props.onLeave}
          onRelease={props.onRelease}
          onFlip={() => props.onFlip(video().item)}
          onOriginal={() => props.onOriginal(video().item)}
        />
      )}
    </Show>
  );
}

function Stage(props: {
  dock: VideoDock;
  item: Item;
  videoKey: number;
  start: number;
  covered: boolean;
  besideOverlay: boolean;
  mayAnimate(): boolean;
  origin(): HTMLElement | undefined;
  onExpand(): void;
  onLeave(): void;
  onRelease(): void;
  onFlip(): void;
  onOriginal(): void;
}) {
  let layer!: HTMLDivElement;
  let scrim!: HTMLDivElement;
  let stage!: HTMLDivElement;
  // The Peek on top, if any, lends its close or Flip to the scrim and strip.
  let leavePeek: ((how: { flip: boolean }) => void) | undefined;
  let player: VideoPlayerHandle | undefined;
  // A pointer's Close fades the Dock out before it ends.
  let fade: Animation | undefined;
  // The stage's grow or FLIP, which a change of mode reverses from where it is.
  let move: Animation | undefined;
  const [state, setState] = createSignal<StageState>("loading");
  const mode = () => props.dock.mode();
  const docked = () => mode() === "dock";

  const syncTabbable = () => {
    // Docked, YouTube's controls would trap Tab; the strip stays reachable.
    const frame = stage.querySelector("iframe");
    if (frame) frame.tabIndex = docked() ? -1 : 0;
  };

  createEffect(
    on(
      () => props.videoKey,
      () => setState("loading"),
      { defer: true },
    ),
  );
  createEffect(() => {
    stage.inert = docked() && props.covered;
  });
  // Docked, the stage is a landmark; Peeked, the dialog speaks for it.
  createEffect(() => {
    if (docked()) {
      stage.setAttribute("role", "region");
      stage.setAttribute("aria-label", `Docked video: ${props.item.title}`);
    } else {
      stage.removeAttribute("role");
      stage.removeAttribute("aria-label");
    }
  });
  // Moving or in place, the scrim follows the stage.
  const followInput = () => {
    const mayAnimate = props.mayAnimate();
    layer.toggleAttribute("data-instant", !mayAnimate);
    return mayAnimate;
  };
  // Close by pointer fades the Dock out over PEEK_CLOSE_MS; a key, by the
  // last input rather than by which key, closes it at once (#135).
  const closeDock = () => {
    if (fade) return;
    if (!props.mayAnimate()) {
      props.dock.close();
      return;
    }
    const key = props.videoKey;
    fade = stage.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: PEEK_CLOSE_MS,
      easing: PEEK_EASING,
      fill: "forwards",
    });
    fade.finished.then(
      () => {
        if (props.videoKey === key && docked()) props.dock.close();
      },
      () => {},
    );
  };
  // Expanding or another video mid-fade keeps the stage.
  const cancelFade = () => {
    fade?.cancel();
    fade = undefined;
  };
  // A Peek that won't Dock, paused, failed or ended, flies back to its cell
  // for a pointer in PEEK_CLOSE_MS from wherever it is, as the image Peek
  // does, and ends once it lands; a key ends it at once (#220).
  let flight: Animation[] = [];
  const flyBack = () => {
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (props.dock.docksOnDismiss() || !props.mayAnimate() || reduced) {
      props.dock.dismissPeek();
      return;
    }
    const visible = stage.getBoundingClientRect();
    move?.cancel();
    move = undefined;
    const last = stage.getBoundingClientRect();
    const to = landing(props.origin());
    const toward = (box: DOMRect) => ({
      transformOrigin: "top left",
      transform: `translate(${box.left - last.left}px, ${box.top - last.top}px) scale(${box.width / last.width}, ${box.height / last.height})`,
    });
    const key = props.videoKey;
    // An origin out of view, as a cell scrolled away since its Play or one
    // the grid has dropped, has nowhere to land, so the Peek fades in place.
    const back = stage.animate(
      to?.width && visible.width && last.width && last.height
        ? [toward(visible), toward(to)]
        : [{ opacity: 1 }, { opacity: 0 }],
      { duration: PEEK_CLOSE_MS, easing: PEEK_EASING, fill: "forwards" },
    );
    flight = [
      back,
      scrim.animate(
        [{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }],
        { duration: PEEK_CLOSE_MS, fill: "forwards" },
      ),
    ];
    back.finished.then(
      () => {
        if (props.videoKey === key) props.dock.close();
      },
      () => {},
    );
  };
  // Another video landing mid-flight takes the stage as it is.
  const cancelFlight = () => {
    for (const animation of flight) animation.cancel();
    flight = [];
  };
  createEffect(
    on(
      () => props.videoKey,
      () => {
        cancelFade();
        cancelFlight();
      },
      { defer: true },
    ),
  );
  onCleanup(() => {
    cancelFade();
    cancelFlight();
  });
  createEffect(
    on(mode, (next) => {
      cancelFade();
      // A Peek that opens grows from its cell, as the image Peek does; a
      // change of mode moves from where the stage was (FLIP). Either way only
      // the stage's transform moves, never the iframe (ADR 0003, #135).
      const opening = !stage.dataset.mode;
      const first = opening
        ? next === "peek"
          ? props.origin()?.getBoundingClientRect()
          : undefined
        : stage.getBoundingClientRect();
      // With its painted box read, the move it reverses goes, so the
      // stage's new box is measured without it (#220).
      move?.cancel();
      move = undefined;
      const mayAnimate = followInput();
      // The Dock's `bottom` transition rides the reader's toolbar; the switch
      // itself lands at once, then moves only by the FLIP below.
      stage.style.transition = "none";
      stage.dataset.mode = next;
      stage.getBoundingClientRect();
      stage.style.transition = "";
      syncTabbable();
      if (
        !mayAnimate ||
        !first?.width ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return;
      const last = stage.getBoundingClientRect();
      if (!last.width || !last.height) return;
      move = stage.animate(
        [
          {
            transformOrigin: "top left",
            transform: `translate(${first.left - last.left}px, ${first.top - last.top}px) scale(${first.width / last.width}, ${first.height / last.height})`,
          },
          { transformOrigin: "top left", transform: "none" },
        ],
        opening
          ? { duration: PEEK_GROW_MS, easing: PEEK_EASING }
          : { duration: FLIP_MS, easing: FLIP_EASING },
      );
    }),
  );

  // A focused strip button or player leaves with the stage, dropping focus to
  // the page. Once whatever replaced it (a Peek's origin, a reader) has
  // settled, hand focus back unless something has already taken it (#134).
  onCleanup(() =>
    queueMicrotask(() => {
      const active = document.activeElement;
      if (!active || active === document.body) props.onLeave();
    }),
  );

  onMount(() => {
    const visibility = () =>
      props.dock.setVisible(document.visibilityState !== "hidden");
    // YouTube's controls keep every key once used; leaving the Dock hands
    // the keyboard back to the grid, reader or Overlay beside it.
    const release = () => {
      const active = document.activeElement;
      if (
        docked() &&
        !document.fullscreenElement &&
        active instanceof HTMLIFrameElement &&
        stage.contains(active)
      ) {
        active.blur();
        props.onRelease();
      }
    };
    visibility();
    const ticker = window.setInterval(() => props.dock.tick(), 1_000);
    document.addEventListener("visibilitychange", visibility);
    stage.addEventListener("pointerleave", release);
    onCleanup(() => {
      window.clearInterval(ticker);
      document.removeEventListener("visibilitychange", visibility);
      stage.removeEventListener("pointerleave", release);
    });
  });

  return (
    <Portal>
      {/* Peeked, this layer is the dialog. It contains the stage, so the
          player sits inside the modal and Shift+Tab out of it stays in the dialog. */}
      <div ref={layer} class="video-layer">
        {/* The scrim outlives its Peek, so it can fade out under the stage
            as the stage moves to the Dock. */}
        <div
          ref={scrim}
          class="video-scrim"
          aria-hidden="true"
          onClick={() => leavePeek?.({ flip: false })}
        />
        {/* Keyed by the video, so one Played while the last flies back
            gets a Peek of its own. */}
        <Show when={docked() ? undefined : props.videoKey} keyed>
          {(_key) => (
            <VideoPeek
              item={props.item}
              layer={() => layer}
              provideLeave={(leave) => {
                leavePeek = leave;
              }}
              stage={() => stage}
              state={state}
              onDismiss={() => {
                // Before the Peek unmounts: its cleanup's focus flushes styles,
                // and would land its scrim under a key open's policy (#135).
                followInput();
                flyBack();
              }}
              onFlip={props.onFlip}
              onToggle={() => player?.toggle()}
            />
          )}
        </Show>
        <div
          ref={stage}
          class="video-stage"
          classList={{ "is-covered": docked() && props.covered }}
        >
          {/* The strip shows in both modes, a sibling of the player so the
              iframe host never moves (ADR 0003): Flip and Close Peeked,
              Expand and Close Docked. Grid and reader treat Enter as a
              command; these buttons keep it. */}
          {/* Docked, a press on the strip outside its buttons leaves focus
              where the keys act; beside an Overlay, so does a press on a
              button, so the Dock is never an outside click for that Overlay
              (GLOSSARY, Dock; #221). */}
          <div
            class="video-dock-strip"
            on:mousedown={(event) => {
              if (
                docked() &&
                (props.besideOverlay ||
                  !(event.target as Element).closest("button"))
              )
                event.preventDefault();
            }}
            on:keydown={(event) => {
              if (event.key === "Enter" || event.key === " ")
                event.stopPropagation();
            }}
          >
            <span class="video-dock-title" title={props.item.title}>
              {props.item.title}
            </span>
            <Show
              when={docked()}
              fallback={
                <button
                  type="button"
                  class="video-dock-action has-tooltip"
                  aria-label="Flip to reader"
                  onClick={() => leavePeek?.({ flip: true })}
                >
                  <Icon name="newspaper" size={15} />
                  <TooltipBubble
                    name="Flip to reader"
                    shortcut="o"
                    visualOnly
                  />
                </button>
              }
            >
              <button
                type="button"
                class="video-dock-action has-tooltip"
                aria-label="Expand the Dock"
                onClick={props.onExpand}
              >
                <Icon name="shrink" size={15} />
                <TooltipBubble name="Expand" shortcut="d" visualOnly />
              </button>
            </Show>
            <button
              type="button"
              class="video-dock-action has-tooltip"
              aria-label={docked() ? "Close the Dock" : "Close Peek"}
              onClick={() =>
                docked() ? closeDock() : leavePeek?.({ flip: false })
              }
            >
              <Icon name="close" size={15} />
              <TooltipBubble
                name={docked() ? "Close the Dock" : "Close"}
                shortcut={docked() ? "Shift+D" : "Esc"}
                visualOnly
              />
            </button>
          </div>
          <Show when={props.videoKey} keyed>
            {(_key) => (
              <VideoPlayer
                videoID={videoItemID(props.item) || ""}
                title={props.item.title}
                start={props.start}
                onReady={(ready) => {
                  player = ready;
                  props.dock.attach(() => ready.position());
                  syncTabbable();
                }}
                onState={(next) => {
                  setState(next);
                  props.dock.setState(next);
                }}
                onOriginal={props.onOriginal}
              />
            )}
          </Show>
        </div>
      </div>
    </Portal>
  );
}
