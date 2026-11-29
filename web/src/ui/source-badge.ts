import type { Connector } from "../types";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The first whole user-perceived character, so an emoji is never split. */
function firstCharacter(text: string): string {
  for (const { segment } of graphemes.segment(text)) return segment;
  return "";
}

/**
 * What a Source badge shows when it has no image: "r/" and the subreddit's
 * first character for Reddit, otherwise the first characters of the title's
 * first two words ("🦀 Rust Weekly" → "🦀R").
 */
export function badgeInitials(
  title: string | undefined,
  connector: Connector = "rss",
): string {
  if (connector === "reddit") {
    const subreddit = (title || "Reddit").trim().replace(/^r\//i, "");
    return `r/${(firstCharacter(subreddit) || "r").toLowerCase()}`;
  }
  const words = (title || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "F";
  return words
    .slice(0, 2)
    .map((word) => firstCharacter(word).toUpperCase())
    .join("");
}
