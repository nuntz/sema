// How Sema prints a count of Items in its chrome, so every label reads alike
// (#114): grouped the en-US way, with "item" agreeing with the count.

/** A count grouped the en-US way: "80,729". */
export function formatCount(count: number): string {
  return count.toLocaleString("en-US");
}

/** "item" for one, "items" otherwise, a count still on its way included. */
export function itemNoun(count: number | undefined): string {
  return count === 1 ? "item" : "items";
}

/** "1 item", "80,729 items", or with a word before the noun, "1 unread item". */
export function countItems(count: number, kind = ""): string {
  return `${formatCount(count)} ${kind ? `${kind} ` : ""}${itemNoun(count)}`;
}
