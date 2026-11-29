import type { Feed, GridScope, Order } from "./types";
import { UNTAGGED_TAG } from "./ui/tag-options";

export function effectiveGridOrder(preference: Order, scope: GridScope): Order {
  return scope?.kind === "feed" ? "chrono" : preference;
}

export function sameGridScope(first: GridScope, second: GridScope): boolean {
  return first?.kind === second?.kind && first?.value === second?.value;
}

/**
 * Whether a Scope still names something the user has: a Tag some Feed carries
 * (the untagged pseudo-Tag always does), or an unmuted Feed. A Scope that
 * doesn't lapses (GLOSSARY › Scope, #103).
 */
export function scopeMatchesFeeds(scope: GridScope, feeds: Feed[]): boolean {
  if (!scope) return true;
  if (scope.kind === "feed")
    return feeds.some((feed) => feed.feed_id === scope.value && !feed.muted);
  return (
    scope.value === UNTAGGED_TAG ||
    feeds.some((feed) => feed.tags?.includes(scope.value))
  );
}
