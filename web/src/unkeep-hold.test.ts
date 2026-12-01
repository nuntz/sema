import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Item } from "./types";
import { createUnkeepHold } from "./unkeep-hold";

const item = (id: string, published_ts = "2026-09-07T00:00:00Z"): Item => ({
  item_id: id,
  feed_id: "feed",
  url: `https://example.com/${id}`,
  title: id,
  summary_source: "",
  published_ts,
  fetched_ts: published_ts,
  has_body: false,
  extract_quality: 1,
  score: 0.5,
  size: "M",
  read: false,
  signal: 1,
  hearted: true,
  archived: true,
});

describe("a held Unkeep (#141)", () => {
  let sent: { id: string; keepalive: boolean }[];
  let hold: ReturnType<typeof createUnkeepHold<{ item: Item }>>;
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-09-08T02:00:00Z") });
    sent = [];
    hold = createUnkeepHold<{ item: Item }>((held, keepalive) => {
      sent.push({ id: held.item.item_id, keepalive });
    });
  });
  afterEach(() => {
    hold.dispose();
    vi.useRealTimers();
  });

  it("sends nothing until its 8s Undo ends, then sends once", () => {
    hold.hold({ item: item("a") });
    vi.advanceTimersByTime(7_999);
    expect(sent).toEqual([]);
    expect(hold.held()?.item.item_id).toBe("a");
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ id: "a", keepalive: false }]);
    expect(hold.held()).toBeUndefined();
    vi.advanceTimersByTime(20_000);
    expect(sent).toHaveLength(1);
  });

  it("never sends what Undo takes back", () => {
    hold.hold({ item: item("a") });
    expect(hold.undo()?.item.item_id).toBe("a");
    expect(hold.held()).toBeUndefined();
    vi.advanceTimersByTime(20_000);
    expect(sent).toEqual([]);
    expect(hold.undo()).toBeUndefined();
  });

  it("sends the last Unkeep when another takes the Undo", () => {
    hold.hold({ item: item("a") });
    vi.advanceTimersByTime(5_000);
    hold.hold({ item: item("b") });
    expect(sent).toEqual([{ id: "a", keepalive: false }]);
    // The new one drains its own full 8s.
    vi.advanceTimersByTime(7_999);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([
      { id: "a", keepalive: false },
      { id: "b", keepalive: false },
    ]);
  });

  it("sends at once on release, with keepalive when the page is hidden", () => {
    hold.hold({ item: item("a") });
    hold.release(true);
    expect(sent).toEqual([{ id: "a", keepalive: true }]);
    expect(hold.held()).toBeUndefined();
    hold.release();
    vi.advanceTimersByTime(20_000);
    expect(sent).toHaveLength(1);
  });

  it("pauses while hovered or focused, keeping the time left", () => {
    hold.hold({ item: item("a") });
    vi.advanceTimersByTime(6_000);
    hold.pause("hover", true);
    hold.pause("focus", true);
    vi.advanceTimersByTime(30_000);
    hold.pause("hover", false);
    vi.advanceTimersByTime(30_000);
    expect(sent).toEqual([]);
    hold.pause("focus", false);
    vi.advanceTimersByTime(1_999);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ id: "a", keepalive: false }]);
  });

  it("keeps a hover across a replacing Unkeep, and forgets it once the toast goes", () => {
    hold.hold({ item: item("a") });
    hold.pause("hover", true);
    // The toast's element stays as its contents change, so the pointer that
    // held the last one holds this one too, until it leaves.
    hold.hold({ item: item("b") });
    vi.advanceTimersByTime(30_000);
    expect(sent.map((entry) => entry.id)).toEqual(["a"]);
    // Undo takes the toast away, and its element reports no leave.
    hold.undo();
    hold.hold({ item: item("c") });
    vi.advanceTimersByTime(8_000);
    expect(sent.map((entry) => entry.id)).toEqual(["a", "c"]);
  });
});
