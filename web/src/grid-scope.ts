import type { Feed, GridScope, Order } from "./types";
import { UNTAGGED_TAG } from "./ui/tag-options";

export function effectiveGridOrder(preference: Order, scope: GridScope): Order {
  return scope?.kind === "feed" ? "chrono" : preference;
}

export function sameGridScope(first: GridScope, second: GridScope): boolean {
  return first?.kind === second?.kind && first?.value === second?.value;
}

/**
 * Whether a Scope still names something the user has: an unmuted Feed, or a
 * Tag some unmuted Feed carries. The untagged pseudo-Tag matches while some
 * unmuted Feed carries no Tag, the rule that offers it. A Scope that doesn't
 * match lapses (GLOSSARY › Scope, #103).
 */
export function scopeMatchesFeeds(scope: GridScope, feeds: Feed[]): boolean {
  if (!scope) return true;
  const unmuted = feeds.filter((feed) => !feed.muted);
  if (scope.kind === "feed")
    return unmuted.some((feed) => feed.feed_id === scope.value);
  if (scope.value === UNTAGGED_TAG)
    return unmuted.some((feed) => !feed.tags?.length);
  return unmuted.some((feed) => feed.tags?.includes(scope.value));
}
