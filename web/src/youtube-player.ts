/** The only boundary to YouTube: callers own the host and destroy on unmount. */
export interface VideoPlayer {
  play(seconds?: number): void;
  /**
   * Pause or resume as YouTube's own Space does; false when not yet playable.
   * Decides from its own last pause or play until YouTube reports agreement.
   */
  toggle(): boolean;
  position(): number;
  destroy(): void;
}
export type PlaybackState = "playing" | "paused" | "ended" | "buffering";
/**
 * Why a video can't play here: YouTube refused the embed, the device is
 * offline before the player is ready, or YouTube gave no answer within 15s.
 */
export type VideoFailure = "refused" | "offline" | "timeout";
/** What a pause or play asks for, before YouTube reports it. */
type RequestedState = Extract<PlaybackState, "playing" | "paused">;
export interface PlayerOptions {
  videoID: string;
  /** The iframe's title, which names the player to assistive tech: the
   * Item's title, never YouTube's generic "YouTube video player" (#218). */
  title: string;
  start: number;
  /** False keeps the iframe, and YouTube's controls, out of the Tab order. */
  tabbable?: boolean;
  onState(state: PlaybackState): void;
  onFailure(reason: VideoFailure): void;
}
const EMBED_ORIGIN = "https://www.youtube-nocookie.com";
/** How long a pause or play YouTube hasn't confirmed outranks its reported state. */
const REQUEST_EXPIRY_MS = 1_000;
let nextPlayerID = 0;

export function createVideoPlayer(
  host: HTMLElement,
  options: PlayerOptions,
): VideoPlayer {
  const iframe = document.createElement("iframe");
  const id = `sema-video-${++nextPlayerID}`;
  let disposed = false;
  let failed = false;
  let ready = false;
  let listening = false;
  let state: PlaybackState | undefined;
  let requested: { state: RequestedState; at: number } | undefined;
  let position = Math.max(0, options.start);
  let pendingSeek: number | undefined = position > 0 ? position : undefined;
  const send = (message: object) =>
    iframe.contentWindow?.postMessage(
      JSON.stringify({ ...message, id, channel: "widget" }),
      EMBED_ORIGIN,
    );
  const command = (func: string, args: unknown[] = []) =>
    send({ event: "command", func, args });
  /** Ask for a state the next toggle() assumes until YouTube agrees or it expires. */
  const request = (next: RequestedState) => {
    requested = { state: next, at: Date.now() };
    command(next === "paused" ? "pauseVideo" : "playVideo");
  };
  const cleanup = () => {
    clearTimeout(timeout);
    window.removeEventListener("offline", offline);
    window.removeEventListener("message", receive);
    iframe.removeEventListener("load", loaded);
    iframe.remove();
  };
  const fail = (reason: VideoFailure) => {
    if (disposed || failed) return;
    failed = true;
    cleanup();
    options.onFailure(reason);
  };
  const offline = () => fail("offline");
  const loaded = () => {
    if (disposed || failed) return;
    listening = true;
    send({ event: "listening" });
  };
  const receive = (event: MessageEvent) => {
    if (
      disposed ||
      failed ||
      !listening ||
      event.origin !== EMBED_ORIGIN ||
      event.source !== iframe.contentWindow ||
      typeof event.data !== "string"
    )
      return;
    let message: {
      event?: unknown;
      info?: { currentTime?: unknown; playerState?: unknown };
    } | null;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.event === "onError") {
      fail("refused");
      return;
    }
    if (message.event !== "onReady" && message.event !== "infoDelivery") return;
    if (message.event === "infoDelivery") {
      const info = message.info;
      if (
        typeof info?.currentTime === "number" &&
        Number.isFinite(info.currentTime) &&
        info.currentTime >= 0
      ) {
        position = info.currentTime;
        iframe.dataset.seconds = String(position);
      }
      const next = (
        {
          0: "ended",
          1: "playing",
          2: "paused",
          3: "buffering",
          5: "paused",
        } as const
      )[info?.playerState as 0 | 1 | 2 | 3 | 5];
      if (typeof info?.playerState === "number" && next) {
        iframe.dataset.state = String(info.playerState);
        state = next;
        if (requested?.state === (next === "buffering" ? "playing" : next))
          requested = undefined;
        options.onState(next);
      }
    }
    if (!ready) {
      ready = true;
      clearTimeout(timeout);
      // A ready player rides out a drop: YouTube's own player shows its
      // buffering or error, and failing would lose the iframe and position.
      window.removeEventListener("offline", offline);
      if (pendingSeek !== undefined) command("seekTo", [pendingSeek, true]);
      pendingSeek = undefined;
      // Autoplay is no request: if YouTube blocks it, the first Space must play.
      command("playVideo");
    }
  };
  const timeout = window.setTimeout(
    () => fail(navigator.onLine ? "timeout" : "offline"),
    15_000,
  );
  iframe.title = options.title;
  iframe.allow = "autoplay; fullscreen; picture-in-picture; encrypted-media";
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  iframe.allowFullscreen = true;
  if (options.tabbable === false) iframe.tabIndex = -1;
  iframe.dataset.videoId = options.videoID;
  iframe.dataset.host = EMBED_ORIGIN;
  iframe.dataset.seconds = String(position);
  iframe.src = `${EMBED_ORIGIN}/embed/${encodeURIComponent(options.videoID)}?enablejsapi=1&autoplay=1&playsinline=1&start=${Math.floor(position)}&origin=${encodeURIComponent(location.origin)}`;
  iframe.addEventListener("load", loaded);
  window.addEventListener("message", receive);
  window.addEventListener("offline", offline);
  if (!navigator.onLine) queueMicrotask(offline);
  else host.append(iframe);
  return {
    play(seconds) {
      if (disposed || failed) return;
      if (seconds !== undefined && Number.isFinite(seconds))
        pendingSeek = Math.max(0, seconds);
      if (ready) {
        if (pendingSeek !== undefined) command("seekTo", [pendingSeek, true]);
        pendingSeek = undefined;
        request("playing");
      }
    },
    toggle() {
      if (disposed || failed || !ready || !state) return false;
      const assumed =
        requested && Date.now() - requested.at < REQUEST_EXPIRY_MS
          ? requested.state
          : state;
      if (assumed === "ended") command("seekTo", [0, true]);
      request(
        assumed === "playing" || assumed === "buffering" ? "paused" : "playing",
      );
      return true;
    },
    position: () => position,
    destroy() {
      if (disposed) return;
      disposed = true;
      if (!failed) cleanup();
    },
  };
}

export function videoDwellActive(
  state: PlaybackState | "poster" | "loading" | "failed",
  visible: boolean,
  focused: boolean,
): boolean {
  return (
    visible &&
    (state === "playing" ||
      state === "buffering" ||
      ((state === "poster" || state === "failed") && focused))
  );
}
