import { describe, expect, it } from "vitest";
import type { Item, Story } from "../types";
import { justify } from "./justified";
import {
  automaticReadEnabled,
  endMarkActionEnabled,
  fullyPassedRows,
  gridReadStateContext,
  intersectingRowIDs,
  nextScrollReassert,
  readVisualState,
  scrollReadCandidates,
  shouldLoadNextPage,
  shouldLoadToFillViewport,
  shouldMarkAtBottom,
  shouldShowEndCard,
} from "./read-state";

const make = (id: number): Item => ({
  item_id: `${id}`,
  feed_id: "f",
  url: "x",
  title: "x",
  summary_source: "",
  published_ts: `2026-08-${20 - id}T00:00:00Z`,
  fetched_ts: "",
  has_body: false,
  extract_quality: 0,
  score: 0.5,
  size: "S",
  read: false,
  signal: 0,
  hearted: false,
});

describe("read state", () => {
  it("encodes dimming and dots by view context", () => {
    expect(readVisualState("unread", false)).toEqual({
      dimmed: false,
      unreadDot: false,
    });
    expect(readVisualState("unread", true)).toEqual({
      dimmed: true,
      unreadDot: false,
    });
    expect(readVisualState("all-items", false)).toEqual({
      dimmed: false,
      unreadDot: true,
    });
    expect(readVisualState("all-items", true)).toEqual({
      dimmed: false,
      unreadDot: false,
    });
    for (const context of ["search", "archive"] as const) {
      expect(readVisualState(context, false)).toEqual({
        dimmed: false,
        unreadDot: false,
      });
      expect(readVisualState(context, true)).toEqual({
        dimmed: false,
        unreadDot: false,
      });
    }
  });

  it("reapplies a scroll target while the viewport is drifting", () => {
    const decision = nextScrollReassert(
      { frameCount: 0, stableFrames: 1 },
      false,
      false,
    );

    expect(decision).toEqual({
      state: { frameCount: 1, stableFrames: 0 },
      reapply: true,
      scheduleNext: true,
    });
  });

  it("stops reasserting after two stable frames", () => {
    const first = nextScrollReassert(
      { frameCount: 0, stableFrames: 0 },
      true,
      false,
    );
    const second = nextScrollReassert(first.state, true, false);

    expect(first.scheduleNext).toBe(true);
    expect(second).toEqual({
      state: { frameCount: 2, stableFrames: 2 },
      reapply: false,
      scheduleNext: false,
    });
  });

  it("aborts scroll reassertion on new user intent", () => {
    const state = { frameCount: 3, stableFrames: 0 };

    expect(nextScrollReassert(state, false, true)).toEqual({
      state,
      reapply: false,
      scheduleNext: false,
    });
  });

  it("performs one final reapply at the frame cutoff", () => {
    expect(
      nextScrollReassert({ frameCount: 9, stableFrames: 0 }, false, false),
    ).toEqual({
      state: { frameCount: 10, stableFrames: 0 },
      reapply: true,
      scheduleNext: false,
    });
  });

  it("enables automatic read marking only in the unread grid", () => {
    expect(gridReadStateContext(false, true)).toBe("unread");
    expect(gridReadStateContext(false, false)).toBe("all-items");
    expect(gridReadStateContext(true, true)).toBe("archive");
    expect(automaticReadEnabled("unread")).toBe(true);
    expect(automaticReadEnabled("all-items")).toBe(false);
    expect(automaticReadEnabled("search")).toBe(false);
    expect(automaticReadEnabled("archive")).toBe(false);
    expect(endMarkActionEnabled("unread")).toBe(true);
    expect(endMarkActionEnabled("all-items")).toBe(false);
    expect(endMarkActionEnabled("archive")).toBe(false);
  });

  it("only returns newly fully-passed rows", () => {
    const rows = justify(
      Array.from({ length: 18 }, (_, i) => make(i)),
      500,
    );
    const first = fullyPassedRows(rows, -1, rows[1].top + rows[1].height + 1);
    expect(first.rows.length).toBe(2);
    const second = fullyPassedRows(
      rows,
      first.lastIndex,
      rows[2].top + rows[2].height + 1,
    );
    expect(second.rows.length).toBe(1);
  });

  it("treats a two-row hero mosaic as one read and intersection band", () => {
    const hero = {
      ...make(100),
      size: "L" as const,
      media_url: "https://example.com/hero.jpg",
      media_w: 100,
      media_h: 100,
    };
    const companions = Array.from({ length: 5 }, (_, index) => make(index));
    const rows = justify([hero, ...companions], 1248);
    expect(rows[0].kind).toBe("span");

    expect(fullyPassedRows(rows, -1, rows[0].height).rows).toHaveLength(0);
    expect(
      fullyPassedRows(rows, -1, rows[0].height + 1).rows[0].cells.map(
        (cell) => cell.item.item_id,
      ),
    ).toEqual([hero, ...companions].map((entry) => entry.item_id));
    expect(intersectingRowIDs(rows, rows[0].height / 2, 1)).toEqual(
      [hero, ...companions].map((entry) => entry.item_id),
    );
  });

  it("marks every L in a hero row as one band", () => {
    const large = Array.from({ length: 3 }, (_, index) => ({
      ...make(index + 200),
      size: "L" as const,
      media_url: `https://example.com/${index}.jpg`,
      media_w: 150,
      media_h: 100,
    }));
    const rows = justify(large, 1248);
    expect(rows.map((row) => [row.kind, row.height])).toEqual([["hero", 288]]);
    expect(fullyPassedRows(rows, -1, 288).rows).toHaveLength(0);
    expect(
      fullyPassedRows(rows, -1, 289).rows[0].cells.map(
        (cell) => cell.item.item_id,
      ),
    ).toEqual(large.map((entry) => entry.item_id));
  });

  it("does not auto-mark a short non-scrollable list", () => {
    expect(shouldMarkAtBottom(true, 0, 500, 500)).toBe(false);
  });

  it("does not re-trigger after a programmatic pill insertion scroll", () => {
    expect(shouldMarkAtBottom(false, 500, 500, 1_000)).toBe(false);
  });

  it("marks a user-scrolled long list at the bottom", () => {
    expect(shouldMarkAtBottom(true, 499, 500, 1_000)).toBe(true);
  });

  it("returns zero read candidates when all-items is scrolled", () => {
    const rows = justify(
      Array.from({ length: 18 }, (_, i) => make(i)),
      500,
    );
    expect(
      scrollReadCandidates(
        "all-items",
        rows,
        rows[2].top + rows[2].height + 1,
        500,
        2_000,
        true,
        new Set(),
        new Set(),
      ),
    ).toEqual([]);
  });

  it("passes a Story's row only once its shelf is passed", () => {
    const headlines = Array.from({ length: 20 }, (_, i) => make(i + 1));
    const story: Story = {
      story_id: "big",
      source_count: 21,
      order_key: 1,
      size: "L",
      items: [{ ...make(0), size: "L" }, ...headlines],
    };
    const [row] = justify([{ kind: "story", story }], 1408, false, {
      expandedStoryIDs: new Set(["big"]),
    });
    const passed = (scrollTop: number) =>
      scrollReadCandidates(
        "unread",
        [row],
        scrollTop,
        500,
        5_000,
        true,
        new Set(),
        new Set(),
      ).length;
    // Past the cells, with the shelf still on screen.
    expect(passed((row.shelf?.top ?? 0) + 20)).toBe(0);
    expect(passed(row.height + 1)).toBe(21);
  });

  it("keeps scroll-past candidates unchanged in the unread view", () => {
    const rows = justify(
      Array.from({ length: 18 }, (_, i) => make(i)),
      500,
    );
    const scrollTop = rows[2].top + rows[2].height + 1;
    expect(
      scrollReadCandidates(
        "unread",
        rows,
        scrollTop,
        500,
        2_000,
        true,
        new Set([rows[0].cells[0].item.item_id]),
        new Set([rows[1].cells[0].item.item_id]),
      ),
    ).toEqual([
      ...rows[0].cells.slice(1).map((cell) => cell.item.item_id),
      ...rows[1].cells.slice(1).map((cell) => cell.item.item_id),
      ...rows[2].cells.map((cell) => cell.item.item_id),
    ]);
  });

  it("marks every unread member when a story cell's row passes", () => {
    const story: Story = {
      story_id: "story",
      source_count: 3,
      order_key: 0.6,
      size: "M",
      items: [
        { ...make(100), item_id: "lead", read: true },
        { ...make(101), item_id: "headline" },
        { ...make(102), item_id: "hidden" },
      ],
    };
    const rows = justify([{ kind: "story", story }], 500, false, {
      phone: true,
    });

    expect(
      scrollReadCandidates(
        "unread",
        rows,
        rows[0].height + 1,
        500,
        2_000,
        true,
        new Set(),
        new Set(["lead"]),
      ),
    ).toEqual(["headline", "hidden"]);
  });

  it("keeps paging before the end card appears", () => {
    expect(shouldLoadNextPage(true, 500, 500, 1_000)).toBe(true);
    expect(shouldShowEndCard(true)).toBe(false);
    expect(shouldLoadNextPage(false, 500, 500, 1_000)).toBe(false);
    expect(shouldShowEndCard(false)).toBe(true);
  });

  it("fills a sparse unread viewport without prefetching scrollable content", () => {
    expect(shouldLoadToFillViewport(true, 640, 800)).toBe(true);
    expect(shouldLoadToFillViewport(true, 800, 800)).toBe(true);
    expect(shouldLoadToFillViewport(true, 801, 800)).toBe(false);
    expect(shouldLoadToFillViewport(false, 640, 800)).toBe(false);
  });

  it("finds the rows intersecting the viewport remainder", () => {
    const rows = justify(
      Array.from({ length: 18 }, (_, i) => make(i)),
      500,
    );
    const viewportTop = rows[1].top + 20;
    const ids = intersectingRowIDs(rows, viewportTop, rows[1].height + 30, 14);
    expect(ids).toEqual([
      ...rows[1].cells.map((cell) => cell.item.item_id),
      ...rows[2].cells.map((cell) => cell.item.item_id),
    ]);
  });
});
