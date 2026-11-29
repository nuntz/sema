import type { Story } from "../types";

export function headlineSlice(story: Story): {
  items: Story["items"];
  remaining: number;
} {
  const headlines = story.items.slice(1);
  return {
    items: headlines.slice(0, 5),
    remaining: Math.max(0, headlines.length - 5),
  };
}

/** One Member for each of the Story's Sources other than the one `itemID`
 * comes from, in Story order: the Lead's first, then the Headlines' (#123). */
export function otherSources(story: Story, itemID: string): Story["items"] {
  const reading = story.items.find((item) => item.item_id === itemID);
  if (!reading) return [];
  const named = new Set([reading.feed_id]);
  return story.items.filter((item) => {
    if (named.has(item.feed_id)) return false;
    named.add(item.feed_id);
    return true;
  });
}

export function sheetHeadlineSlice(story: Story): {
  items: Story["items"];
  remaining: number;
} {
  const headlines = story.items.slice(1);
  const itemLimit = headlines.length > 6 ? 5 : 6;
  return {
    items: headlines.slice(0, itemLimit),
    remaining: Math.max(0, headlines.length - itemLimit),
  };
}
