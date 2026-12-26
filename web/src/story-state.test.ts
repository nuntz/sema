import { describe, expect, it, vi } from "vitest";
import { excludeRenderedStoryItems, mapStoryItems } from "./item-session";
import { readChange } from "./read-state";
import type { Item, Story } from "./types";

const item = (item_id: string, read = false): Item =>
  ({ item_id, read }) as Item;
const story = (story_id: string, items: Item[]): Story => ({
  story_id,
  source_count: 2,
  order_key: 0.8,
  size: "L",
  items,
});

describe("story read state", () => {
  it("excludes only members of stories rendered for this request", () => {
    const stories: Story[] = [story("story", [item("a"), item("b")])];
    const grid = [item("a"), item("singleton"), item("demoted")];

    expect(
      excludeRenderedStoryItems(grid, stories).map(({ item_id }) => item_id),
    ).toEqual(["singleton", "demoted"]);
  });

  it("updates matching members without changing unrelated members", () => {
    const stories: Story[] = [
      story("story", [item("a"), item("b")]),
      story("other", [item("c"), item("d")]),
    ];
    const visit = vi.fn(readChange(["a", "b"], true));
    const both = mapStoryItems(stories, visit);
    expect(visit).toHaveBeenCalledTimes(4);
    expect(both[0].items.every((member) => member.read)).toBe(true);
    const updated = mapStoryItems(stories, readChange(["a"], true));
    expect(updated[0].items.map(({ read }) => read)).toEqual([true, false]);
    expect(stories[0].items[0].read).toBe(false);
    expect(updated[1]).toBe(stories[1]);
    expect(mapStoryItems(updated, readChange(["a"], true))).toBe(updated);
  });
});
