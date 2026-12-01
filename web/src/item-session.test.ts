import { describe, expect, it } from "vitest";
import { createItemSession, pageHasRead } from "./item-session";
import type { Item, ItemsResponse } from "./types";

const item = (item_id: string, fetched_ts: string): Item => ({
  item_id,
  feed_id: "feed",
  url: `https://example.com/${item_id}`,
  title: item_id,
  summary_source: "",
  published_ts: fetched_ts,
  fetched_ts,
  has_body: false,
  extract_quality: 0,
  score: 1,
  size: "S",
  read: false,
  signal: 0,
  hearted: false,
});

describe("pageHasRead", () => {
  it("trusts has_read from the unread index", () => {
    expect(pageHasRead({ items: [], next_cursor: null, has_read: true })).toBe(
      true,
    );
  });

  it("still accepts a read anchor from older responses", () => {
    expect(
      pageHasRead({
        items: [],
        next_cursor: null,
        read_anchor: { item_id: "a", published_ts: "2026-10-09T00:00:00Z" },
      }),
    ).toBe(true);
  });

  it("is false when nothing has been read", () => {
    expect(pageHasRead({ items: [], next_cursor: null, has_read: false })).toBe(
      false,
    );
    expect(pageHasRead({ items: [], next_cursor: null })).toBe(false);
  });
});

describe("pull to refresh in interest order", () => {
  it("counts an Item a background poll already holds as inserted", async () => {
    const older = item("older", "2026-11-01T00:00:00Z");
    const newer = item("newer", "2026-11-02T00:00:00Z");
    let front: Item[] = [older];
    const page = (): ItemsResponse => ({ items: front, next_cursor: null });
    const session = createItemSession(
      {
        items: async () => page(),
        stories: async () => ({ stories: [] }),
        archive: async () => page(),
      },
      {
        onError: (error) => {
          throw error;
        },
        changed: () => {},
        beforeReload: () => {},
        pagingBlocked: () => false,
        cleared: () => undefined,
        visible: () => true,
      },
    );
    try {
      await session.reload();
      front = [newer, older];
      await session.pollNew();
      expect(session.pendingNew().map((pending) => pending.item_id)).toEqual([
        "newer",
      ]);

      await expect(session.pollNew(true)).resolves.toBe(1);
    } finally {
      session.dispose();
    }
  });
});
