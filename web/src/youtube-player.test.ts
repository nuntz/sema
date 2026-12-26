import { afterEach, describe, expect, it, vi } from "vitest";
import { createVideoPlayer, videoDwellActive } from "./youtube-player";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("video dwell", () => {
  it("continues through iframe blur while playing, but stops on pause, end or hidden", () => {
    expect(videoDwellActive("playing", true, false)).toBe(true);
    expect(videoDwellActive("buffering", true, false)).toBe(true);
    for (const state of ["paused", "ended", "loading", "poster"] as const)
      expect(videoDwellActive(state, true, false)).toBe(false);
    expect(videoDwellActive("playing", false, true)).toBe(false);
    expect(videoDwellActive("poster", true, true)).toBe(true);
    expect(videoDwellActive("paused", true, true)).toBe(false);
  });
});
function setup(start = 0, tabbable?: boolean) {
  vi.useFakeTimers();
  const listeners = new Map<string, (event: unknown) => void>();
  const loads = new Map<string, () => void>();
  const frame = {
    src: "",
    dataset: {} as Record<string, string>,
    contentWindow: { postMessage: vi.fn() },
    remove: vi.fn(),
    addEventListener: vi.fn((name, callback) => loads.set(name, callback)),
    removeEventListener: vi.fn((name) => loads.delete(name)),
  };
  vi.stubGlobal("window", {
    addEventListener: vi.fn((name, callback) => listeners.set(name, callback)),
    removeEventListener: vi.fn((name) => listeners.delete(name)),
    setTimeout,
  });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("location", { origin: "https://sema.test" });
  vi.stubGlobal("document", { createElement: vi.fn(() => frame) });
  const onFailure = vi.fn();
  const onState = vi.fn();
  const host = { append: vi.fn() } as unknown as HTMLElement;
  const player = createVideoPlayer(host, {
    videoID: "dQw4w9WgXcQ",
    title: "Item title",
    start,
    tabbable,
    onFailure,
    onState,
  });
  const message = (
    data: unknown,
    origin = "https://www.youtube-nocookie.com",
    source: unknown = frame.contentWindow,
  ) =>
    listeners.get("message")?.({ data: JSON.stringify(data), origin, source });
  const sent = () =>
    frame.contentWindow.postMessage.mock.calls.map(([data]) =>
      JSON.parse(data),
    );
  return { frame, player, message, sent, listeners, loads, onFailure, onState };
}

it("uses only the privacy embed and queues the latest seek until ready", () => {
  const { frame, player, message, sent, loads } = setup(12);
  const url = new URL(frame.src);
  expect(url.origin).toBe("https://www.youtube-nocookie.com");
  expect(url.pathname).toBe("/embed/dQw4w9WgXcQ");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    enablejsapi: "1",
    autoplay: "1",
    playsinline: "1",
    start: "12",
    origin: "https://sema.test",
  });
  expect(frame).toMatchObject({
    allow: "autoplay; fullscreen; picture-in-picture; encrypted-media",
    referrerPolicy: "strict-origin-when-cross-origin",
    allowFullscreen: true,
  });
  player.play(42);
  player.play(60);
  expect(sent()).toEqual([]);
  loads.get("load")?.();
  expect(sent()[0]).toMatchObject({
    event: "listening",
    channel: "widget",
    id: expect.any(String),
  });
  message({ event: "onReady" });
  expect(sent().slice(1)).toMatchObject([
    { event: "command", func: "seekTo", args: [60, true] },
    { event: "command", func: "playVideo", args: [] },
  ]);
  message({ event: "infoDelivery", info: { currentTime: 87, playerState: 1 } });
  expect(player.position()).toBe(87);
  player.play(90);
  expect(sent().at(-2)).toMatchObject({ func: "seekTo", args: [90, true] });
  for (const [, target] of frame.contentWindow.postMessage.mock.calls)
    expect(target).toBe(url.origin);
  player.destroy();
});

it("keeps the iframe out of the Tab order only when asked", () => {
  expect(setup().frame).not.toHaveProperty("tabIndex");
  vi.unstubAllGlobals();
  const { frame } = setup(0, false);
  expect(frame).toHaveProperty("tabIndex", -1);
});

it("rejects spoofed and malformed messages and accepts infoDelivery as ready", () => {
  const { frame, player, message, sent, loads, listeners, onState, onFailure } =
    setup();
  const info = {
    event: "infoDelivery",
    info: { currentTime: 87, playerState: 1 },
  };
  message(info);
  expect(player.position()).toBe(0);
  loads.get("load")?.();
  message(info, "https://www.youtube.com");
  message(info, "https://www.youtube-nocookie.com", {});
  listeners.get("message")?.({
    data: "not json",
    origin: "https://www.youtube-nocookie.com",
    source: frame.contentWindow,
  });
  expect(onState).not.toHaveBeenCalled();
  expect(player.position()).toBe(0);
  message(info);
  expect(player.position()).toBe(87);
  expect(sent().at(-1)).toMatchObject({ func: "playVideo" });
  for (const [playerState, state] of [
    [0, "ended"],
    [1, "playing"],
    [2, "paused"],
    [3, "buffering"],
    [5, "paused"],
  ]) {
    message({ event: "infoDelivery", info: { playerState } });
    expect(onState).toHaveBeenLastCalledWith(state);
  }
  message({ event: "onError" });
  message({ event: "onError" });
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(onFailure).toHaveBeenCalledWith("refused");
  player.destroy();
});

it("cleans up the iframe, load/message/offline listeners and timeout on destroy", () => {
  const { player, frame, loads, listeners, onFailure } = setup();
  player.destroy();
  player.destroy();
  expect(frame.remove).toHaveBeenCalledTimes(1);
  expect(loads.size).toBe(0);
  expect(listeners.size).toBe(0);
  vi.advanceTimersByTime(15_000);
  player.play(12);
  expect(onFailure).not.toHaveBeenCalled();
  expect(frame.contentWindow.postMessage).not.toHaveBeenCalled();
});

it.each([
  ["no answer within 15s", "timeout"],
  ["going offline", "offline"],
  ["no answer while offline", "offline"],
] as const)(
  "fails once on %s, as %s, and removes the iframe",
  (cause, reason) => {
    const { player, frame, listeners, onFailure } = setup();
    if (cause === "going offline") listeners.get("offline")?.({});
    if (cause === "no answer while offline")
      vi.stubGlobal("navigator", { onLine: false });
    vi.advanceTimersByTime(15_000);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(reason);
    expect(frame.remove).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    player.destroy();
  },
);

// Once ready, YouTube's own player shows buffering or its error through a
// drop; failing would remove the iframe and lose the position for good (#213).
it("keeps a ready player through going offline", () => {
  const { player, frame, listeners, loads, message, onFailure } = setup();
  loads.get("load")?.();
  message({ event: "onReady" });
  listeners.get("offline")?.({});
  vi.advanceTimersByTime(15_000);
  message({ event: "infoDelivery", info: { currentTime: 92, playerState: 1 } });
  expect(onFailure).not.toHaveBeenCalled();
  expect(frame.remove).not.toHaveBeenCalled();
  expect(player.position()).toBe(92);
  expect(frame.dataset.seconds).toBe("92");
  player.destroy();
  expect(frame.remove).toHaveBeenCalledTimes(1);
});

it("fails as offline without loading when it starts offline", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  const onFailure = vi.fn();
  const append = vi.fn();
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout,
  });
  vi.stubGlobal("location", { origin: "https://sema.test" });
  vi.stubGlobal("document", {
    createElement: vi.fn(() => ({
      dataset: {},
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      remove: vi.fn(),
    })),
  });
  createVideoPlayer({ append } as unknown as HTMLElement, {
    videoID: "dQw4w9WgXcQ",
    title: "Item title",
    start: 0,
    onFailure,
    onState: vi.fn(),
  });
  await Promise.resolve();
  expect(onFailure).toHaveBeenCalledWith("offline");
  expect(append).not.toHaveBeenCalled();
});

describe("toggle", () => {
  const ready = (playerState: number) => {
    const harness = setup();
    harness.loads.get("load")?.();
    harness.message({ event: "onReady" });
    harness.message({
      event: "infoDelivery",
      info: { currentTime: 87, playerState },
    });
    harness.frame.contentWindow.postMessage.mockClear();
    return harness;
  };

  it("pauses a playing or buffering video", () => {
    for (const playerState of [1, 3]) {
      vi.unstubAllGlobals();
      const { player, sent } = ready(playerState);
      expect(player.toggle()).toBe(true);
      expect(sent()).toMatchObject([{ func: "pauseVideo", args: [] }]);
    }
  });

  it("resumes a paused video", () => {
    const { player, sent } = ready(2);
    expect(player.toggle()).toBe(true);
    expect(sent()).toMatchObject([{ func: "playVideo", args: [] }]);
  });

  it("replays an ended video from the start", () => {
    const { player, sent } = ready(0);
    expect(player.toggle()).toBe(true);
    expect(sent()).toMatchObject([
      { func: "seekTo", args: [0, true] },
      { func: "playVideo", args: [] },
    ]);
  });

  it("follows its own last request when toggled again before the reply", () => {
    const { player, sent } = ready(1);
    expect(player.toggle()).toBe(true);
    expect(player.toggle()).toBe(true);
    expect(player.toggle()).toBe(true);
    expect(sent().map((message) => message.func)).toEqual([
      "pauseVideo",
      "playVideo",
      "pauseVideo",
    ]);
  });

  it("decides from the reported state again once a request goes unanswered", () => {
    // YouTube ignores the pause and never reports one.
    const { player, sent } = ready(1);
    player.toggle();
    vi.advanceTimersByTime(900);
    player.toggle();
    player.toggle();
    vi.advanceTimersByTime(1_100);
    player.toggle();
    expect(sent().map((message) => message.func)).toEqual([
      "pauseVideo",
      "playVideo",
      "pauseVideo",
      "pauseVideo",
    ]);
  });

  it("follows reported states again once one agrees with its request", () => {
    const { player, sent, message } = ready(1);
    player.toggle();
    message({ event: "infoDelivery", info: { playerState: 2 } });
    // YouTube's own controls resume it before the request would expire.
    message({ event: "infoDelivery", info: { playerState: 1 } });
    player.toggle();
    player.toggle();
    // A play is confirmed by buffering as well as playing.
    message({ event: "infoDelivery", info: { playerState: 3 } });
    message({ event: "infoDelivery", info: { playerState: 2 } });
    player.toggle();
    expect(sent().map((message) => message.func)).toEqual([
      "pauseVideo",
      "pauseVideo",
      "playVideo",
      "playVideo",
    ]);
  });

  it("counts a play as a request to play", () => {
    const { player, sent } = ready(2);
    player.play(30);
    player.toggle();
    expect(sent().at(-1)).toMatchObject({ func: "pauseVideo" });
  });

  it("counts a replay from the end as a request to play", () => {
    const { player, sent } = ready(0);
    player.toggle();
    player.toggle();
    expect(sent().at(-1)).toMatchObject({ func: "pauseVideo" });
  });

  it("reports only the states the player reports, never a request", () => {
    const { player, message, onState } = ready(2);
    onState.mockClear();
    player.play(30);
    player.toggle();
    player.toggle();
    expect(onState).not.toHaveBeenCalled();
    message({ event: "infoDelivery", info: { playerState: 3 } });
    expect(onState.mock.calls).toEqual([["buffering"]]);
  });

  it("does nothing before the player is ready or after it fails", () => {
    const { player, sent, loads, message } = setup();
    expect(player.toggle()).toBe(false);
    loads.get("load")?.();
    message({ event: "onReady" });
    message({ event: "infoDelivery", info: { playerState: 1 } });
    message({ event: "onError" });
    expect(player.toggle()).toBe(false);
    expect(sent().map((message) => message.func)).not.toContain("pauseVideo");
  });
});
