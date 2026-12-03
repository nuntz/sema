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
  const checked = feed.last_fetch_at
    ? `checked ${relativeAgo(feed.last_fetch_at, clockNow())}`
    : "not checked yet";
  if (feed.connector === "youtube") return `YouTube · uploads · ${checked}`;
  return feed.last_fetch_at
    ? `last fetched ${relativeAgo(feed.last_fetch_at, clockNow())}`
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
