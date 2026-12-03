import { clockNow } from "../clock";
import { relativeAgo } from "../relative-time";
import type { Feed } from "../types";

export function upsertFeed(
  current: Feed[] | undefined,
  incoming: Feed,
): Feed[] {
  const feeds = current ?? [];
  const existing = feeds.findIndex((feed) => feed.feed_id === incoming.feed_id);
  if (existing === -1) return [...feeds, incoming];

  return feeds.map((feed, index) =>
    index === existing ? { ...feed, ...incoming } : feed,
  );
}

export function feedDescriptor(feed: Feed): string {
  if (feed.connector === "youtube") return "YouTube";
  return domainName(feed.url);
}

export function drawerDescriptor(feed: Feed): string {
  // A failed attempt was tried, not fetched (#158).
  const failed = feed.error_count > 0 || Boolean(feed.refused_since);
  const when = feed.last_fetch_at
    ? relativeAgo(feed.last_fetch_at, clockNow())
    : undefined;
  if (feed.connector === "youtube")
    return `YouTube · uploads · ${when ? `${failed ? "tried" : "checked"} ${when}` : "not checked yet"}`;
  return when
    ? `last ${failed ? "tried" : "fetched"} ${when}`
    : "not fetched yet";
}

export function domainName(rawURL: string): string {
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
