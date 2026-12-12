import type { Item } from "./types";

/** The Reason (GLOSSARY): why Sema ranked an Item high on the Front Page, in
 * Boost's words, since its candidates are the user's positive Signals and a
 * Keep always Boosts (#181). Empty where Sema gave none. */
export function whyText(item: Item): string {
  if (item.why?.image)
    return item.why.title
      ? `Looks like a photo you Boosted: ${item.why.title}`
      : item.why.feed_title
        ? `Looks like a photo you Boosted from ${item.why.feed_title}`
        : "Looks like a photo you Boosted";
  if (item.why?.title) return `Because you Boosted: ${item.why.title}`;
  if (item.why?.feed_title) return `You often Boost ${item.why.feed_title}`;
  return "";
}
