import { countItems } from "../count-label";
import type { Feed, FeedItemCounts, GridScope } from "../types";

/** Pseudo-tag for Items whose Feed carries no Tag. */
export const UNTAGGED_TAG = "untagged";

export interface TagOption {
  tag: string;
  count: number;
}

export interface FeedScopeOption {
  feedID: string;
  title: string;
  count: number;
  connector: Feed["connector"];
  faviconURL?: string;
}

export type ScopeFilterOption =
  | ({ kind: "tag"; value: string; label: string } & TagOption)
  | ({ kind: "feed"; value: string; label: string } & FeedScopeOption);

function visibleFeedCount(
  feed: Feed,
  counts: FeedItemCounts | undefined,
  unreadOnly: boolean,
): number {
  if (!counts) return feed.item_count ?? 0;
  const count = counts[feed.feed_id];
  return unreadOnly ? (count?.unread ?? 0) : (count?.all ?? 0);
}

export function feedTagOptions(
  feeds: Feed[],
  counts?: FeedItemCounts,
  unreadOnly = false,
): TagOption[] {
  const tagCounts = new Map<string, number>();
  let untagged: number | undefined;
  for (const feed of feeds) {
    if (feed.muted) continue;
    const itemCount = visibleFeedCount(feed, counts, unreadOnly);
    if (!feed.tags?.length) untagged = (untagged ?? 0) + itemCount;
    for (const tag of feed.tags ?? [])
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + itemCount);
  }
  const options = [...tagCounts]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([tag, count]) => ({ tag, count }));
  // "untagged" is offered only while some unmuted Feed carries no Tag.
  if (untagged !== undefined)
    options.push({ tag: UNTAGGED_TAG, count: untagged });
  return options;
}

export function feedScopeOptions(
  feeds: Feed[],
  counts?: FeedItemCounts,
  unreadOnly = false,
): FeedScopeOption[] {
  return feeds
    .filter((feed) => !feed.muted)
    .map((feed) => ({
      feedID: feed.feed_id,
      title: displayFeedTitle(feed),
      count: visibleFeedCount(feed, counts, unreadOnly),
      connector: feed.connector,
      faviconURL: feed.favicon_url,
    }))
    .sort((first, second) => first.title.localeCompare(second.title));
}

export function displayFeedTitle(feed: Feed): string {
  return feed.custom_title || feed.title || domainName(feed.url) || feed.url;
}

export function scopeFilterOptions(
  feeds: Feed[],
  rawQuery = "",
  counts?: FeedItemCounts,
  unreadOnly = false,
): ScopeFilterOption[] {
  const needle = rawQuery.trim().toLowerCase().replace(/^#/, "");
  const tags: ScopeFilterOption[] = feedTagOptions(feeds, counts, unreadOnly)
    .filter((option) => !needle || option.tag.includes(needle))
    .map((option) => ({
      ...option,
      kind: "tag",
      value: option.tag,
      label: option.tag,
    }));
  const feedOptions: ScopeFilterOption[] = feedScopeOptions(
    feeds,
    counts,
    unreadOnly,
  )
    .filter((option) => !needle || option.title.toLowerCase().includes(needle))
    .map((option) => ({
      ...option,
      kind: "feed",
      value: option.feedID,
      label: option.title,
    }));
  return [...tags, ...feedOptions];
}

export function scopeOptionID(option: ScopeFilterOption): string {
  return `grid-scope-${option.kind}-${encodeURIComponent(option.value)}`;
}

export function optionScope(
  option: ScopeFilterOption,
): Exclude<GridScope, null> {
  return { kind: option.kind, value: option.value };
}

export function scopeForEnter(
  options: ScopeFilterOption[],
  highlight: number,
): Exclude<GridScope, null> | undefined {
  const option = options[highlight] ?? options[0];
  return option ? optionScope(option) : undefined;
}

/** The option the picker opens on: the current Scope's, so Enter keeps it,
 * else the first (#193). */
export function scopeOptionIndex(
  options: ScopeFilterOption[],
  scope: GridScope,
): number {
  const index = options.findIndex(
    (option) => option.kind === scope?.kind && option.value === scope.value,
  );
  return Math.max(index, 0);
}

export function scopeForClosedEscape(scope: GridScope): null | undefined {
  return scope ? null : undefined;
}

/**
 * The name of a control that scopes the grid to `name` (a "#tag" or a Feed
 * title): "Scope to #tech, 64 items", without the count until it is known.
 */
export function scopeToLabel(name: string, count: number | undefined) {
  if (count === undefined) return `Scope to ${name}`;
  return `Scope to ${name}, ${countItems(count)}`;
}

/** The title on a picker option's count: what the count counts. */
export function scopeOptionCountTitle(count: number, unreadOnly: boolean) {
  return unreadOnly
    ? countItems(count, "unread")
    : `${countItems(count)} in the current Window`;
}

export function feedScopeChip(
  scope: GridScope,
  feeds: Feed[],
): { title: string; option?: FeedScopeOption } | undefined {
  if (scope?.kind !== "feed") return undefined;
  const option = feedScopeOptions(feeds).find(
    (candidate) => candidate.feedID === scope.value,
  );
  return { title: option?.title ?? scope.value, option };
}

function domainName(rawURL: string): string {
  try {
    const parsed = new URL(rawURL);
    return (
      parsed.hostname.replace(/^www\./, "") +
      (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, ""))
    );
  } catch {
    return rawURL;
  }
}
