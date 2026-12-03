import { failingSince } from "../feed-manager";
import { relativeAge, relativeAgo } from "../relative-time";
import type { Feed } from "../types";

/** Why a Feed's last fetch failed, read from its error text. */
export type FeedFailure =
  | { kind: "http"; code: number }
  | { kind: "network"; cause: string }
  | { kind: "unreadable" }
  | { kind: "unknown" };

/** What a Feed's row and drawer say about it: facts, never a score (#158). */
export type FeedCondition =
  | { kind: "muted" }
  | { kind: "refused"; since?: string }
  | { kind: "broken" | "slowed"; since?: string; failure: FeedFailure }
  | { kind: "never" }
  | { kind: "ok"; fetched: string };

export function feedCondition(feed: Feed, now: number): FeedCondition {
  if (feed.muted || feed.status === "muted") return { kind: "muted" };
  if (feed.refused_since)
    return { kind: "refused", since: failingSince(feed, now) };
  if (feed.status === "broken" || feed.status === "slowed")
    return {
      kind: feed.status,
      since: failingSince(feed, now),
      failure: feedFailure(feed.last_error || feed.last_status),
    };
  if (!feed.last_fetch_at) return { kind: "never" };
  // A Feed queued for a fetch, after a Retry or an unmute, is ok (#156).
  return { kind: "ok", fetched: feed.last_fetch_at };
}

export function feedFailure(text: string | undefined): FeedFailure {
  // Go quotes the address it fetched and names the host a lookup was for; a
  // host or path naming "timeout" or "tls" says nothing about why it failed.
  const value = (text ?? "")
    .replace(/"[^"]*"/g, '""')
    .replace(/\blookup \S+/g, "lookup");
  const http = /\bHTTP (\d{3})\b/.exec(value);
  if (http) return { kind: "http", code: Number(http[1]) };
  if (/^parse (YouTube )?feed:/i.test(value)) return { kind: "unreadable" };
  const network = networkCauses.find(([pattern]) => pattern.test(value));
  if (network) return { kind: "network", cause: network[1] };
  return { kind: "unknown" };
}

const networkCauses: [RegExp, string][] = [
  [/deadline exceeded|timeout|timed out/i, "timeout"],
  [/no such host|server misbehaving/i, "unknown host"],
  [
    /connection refused|no route to host|network is unreachable/i,
    "no connection",
  ],
  [/connection reset|broken pipe|\bEOF\b/, "connection dropped"],
  [/x509|certificate|\btls\b/i, "certificate"],
];

/** The phrase an HTTP status code carries, mapped here since the error text
 * holds only the code. */
export function httpReason(code: number): string {
  const phrase = httpPhrases[code];
  return phrase ? `${code} ${phrase}` : `HTTP ${code}`;
}

const httpPhrases: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  402: "Payment Required",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  406: "Not Acceptable",
  408: "Request Timeout",
  410: "Gone",
  415: "Unsupported Media Type",
  429: "Too Many Requests",
  451: "Unavailable For Legal Reasons",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

/** A failure in the row's few characters: "404", "timeout". */
function failureCause(failure: FeedFailure, fallback: string): string {
  if (failure.kind === "http") return String(failure.code);
  if (failure.kind === "network") return failure.cause;
  if (failure.kind === "unreadable") return "unreadable";
  return fallback;
}

/** A failure in words: "404 Not Found", "timeout". */
function failureWords(failure: FeedFailure, fallback: string): string {
  if (failure.kind === "http") return httpReason(failure.code);
  return failureCause(failure, fallback);
}

/** Where a row's cause takes its colour: broken in Alarm, refused and slowed
 * neutral, muted faint, and a healthy Feed's age in the row's quiet ink. */
export type FeedTone = "alarm" | "neutral" | "faint";

/** A row's "domain · cause · age", as FeedRow sets it, the cause in its
 * tone. */
export type FeedRowFacts = {
  domain: string;
  cause?: string;
  age?: string;
  tone?: FeedTone;
  /** The cause as the row's accessible name says it. */
  spoken: string;
};

export function feedRowFacts(feed: Feed, now: number): FeedRowFacts {
  const condition = feedCondition(feed, now);
  const domain = feedDomain(feed);
  const facts = (
    cause: string | undefined,
    age: string | undefined,
    tone: FeedTone | undefined,
    spoken: string,
  ): FeedRowFacts => ({
    domain,
    cause,
    age,
    tone,
    spoken,
  });
  const lasted = lastedFor(now);
  const age = (since: string | undefined) =>
    since ? relativeAge(since, now) : undefined;
  switch (condition.kind) {
    case "muted":
      return facts("muted", undefined, "faint", "muted");
    case "refused":
      return facts(
        "refused",
        age(condition.since),
        "neutral",
        `refused${lasted(condition.since)}`,
      );
    case "broken":
      return facts(
        failureCause(condition.failure, "broken"),
        age(condition.since),
        "alarm",
        `broken: ${failureWords(condition.failure, "failing")}${lasted(condition.since)}`,
      );
    case "slowed":
      return facts(
        "slowed",
        age(condition.since),
        "neutral",
        `slowed${lasted(condition.since)}`,
      );
    case "never":
      return facts("never fetched", undefined, "neutral", "never fetched");
    case "ok":
      return facts(
        undefined,
        relativeAgo(condition.fetched, now),
        undefined,
        `fetched ${relativeAgo(condition.fetched, now)}`,
      );
  }
}

/** The Feed's site, or its Connector where the address names no site. */
export function feedDomain(feed: Feed): string {
  if (feed.connector === "youtube") return "YouTube";
  try {
    return new URL(feed.url).hostname.replace(/^www\./, "");
  } catch {
    return feed.url;
  }
}

/** " for 8 days" since `since`, or nothing when it isn't known. */
const lastedFor = (now: number) => (since: string | undefined) =>
  since ? ` for ${longDuration(now - Date.parse(since))}` : "";

/** "1 day", "8 days", "3 hours", "40 minutes". */
export function longDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const plural = (count: number, unit: string) =>
    `${count} ${unit}${count === 1 ? "" : "s"}`;
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return plural(minutes, "minute");
  if (minutes < 1440) return plural(Math.floor(minutes / 60), "hour");
  return plural(Math.floor(minutes / 1440), "day");
}

/** The drawer's lead for a Feed that isn't fetching cleanly: what happened,
 * for how long, and when Sema tries again (#158). `lead` is the first
 * sentence or phrase, `detail` the rest. A queued Feed is ok and has none,
 * unless `retried`: Retry in this drawer queued it, and is reported as
 * queued (#156). */
export type FeedStatusBlock = { lead: string; detail: string };

export function feedStatusBlock(
  feed: Feed,
  now: number,
  { retried = false } = {},
): FeedStatusBlock | undefined {
  const condition = feedCondition(feed, now);
  const next = (word: string) =>
    `${word} try ${nextTry(feed.next_fetch_at, now)}.`;
  const lasted = lastedFor(now);
  switch (condition.kind) {
    case "muted":
      return { lead: "Muted.", detail: " Sema isn’t fetching it." };
    case "refused":
      return {
        lead: `Refused${lasted(condition.since)}.`,
        detail: ` The site is turning Sema away, so Sema keeps asking on its own · ${next("next")}`,
      };
    case "broken":
      return {
        lead: `Broken${lasted(condition.since)}.`,
        detail: ` ${brokenCause(condition.failure, feed.error_count)} · ${next("next")}`,
      };
    case "slowed":
      return {
        lead: "Slowed.",
        detail: ` The last fetch failed${slowedCause(condition.failure)} · ${next("next")}`,
      };
    case "never":
      return { lead: "Not fetched yet", detail: ` · ${next("first")}` };
    case "ok":
      return retried && feed.last_status === "queued"
        ? { lead: "Queued for a fetch", detail: ` · ${next("next")}` }
        : undefined;
  }
}

function brokenCause(failure: FeedFailure, errors: number): string {
  const fetches = errors > 1 ? `the last ${errors} fetches` : "the last fetch";
  switch (failure.kind) {
    case "http":
      return `The address answered ${httpReason(failure.code)} on ${fetches}`;
    case "network":
      return `The site didn’t answer: ${failure.cause}`;
    case "unreadable":
      return "The address didn’t return a feed Sema can read";
    case "unknown":
      return `The last fetch failed${errors > 1 ? `, as did ${errors - 1} before it` : ""}`;
  }
}

function slowedCause(failure: FeedFailure): string {
  switch (failure.kind) {
    case "http":
      return `: HTTP ${failure.code}`;
    case "network":
      return `: ${failure.cause}`;
    case "unreadable":
      return ": not a feed Sema can read";
    case "unknown":
      return "";
  }
}

/** "in 3h", "in 40 min", "in 2d", or "soon" once it is due. */
function nextTry(at: string, now: number): string {
  const ms = Date.parse(at) - now;
  if (!Number.isFinite(ms) || ms < 60_000) return "soon";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 1440) return `in ${Math.floor(minutes / 60)}h`;
  return `in ${Math.floor(minutes / 1440)}d`;
}

/** The raw error behind a failing Feed, for the drawer's Details: the last
 * error, or for a Refused Feed, which records none, its last status. */
export function feedErrorDetails(feed: Feed): string | undefined {
  return feed.last_error || (feed.refused_since ? feed.last_status : undefined);
}

/** A Feed's Lean as the drawer says it, never as a score (#158). Under 0.10
 * either way the Signals move it "slightly". A lean with no Signal in the
 * window, from older ones, names no count (#156). */
export function feedLeanText(feed: Feed): string {
  const lean = feed.prior;
  if (Math.abs(lean) < 0.0005) return "No lean yet";
  const way = lean > 0 ? "lift" : "lower";
  const slightly = Math.abs(lean) < 0.1 ? " slightly" : "";
  const count =
    feed.prior_signals > 0 ? ` · ${feed.prior_signals} in 90 days` : "";
  return `Your Signals ${way} this Feed${slightly}${count}`;
}

/** The share of a Feed's Items whose body Sema extracted. */
export function extractionShare(feed: Feed): number | undefined {
  return feed.extraction_success_rate === undefined
    ? undefined
    : Math.round(feed.extraction_success_rate * 100);
}

export function extractionText(feed: Feed): string {
  const share = extractionShare(feed);
  if (share !== undefined) return `Bodies extracted for ${share}% of Items`;
  if ((feed.item_count ?? 0) > (feed.link_item_count ?? 0))
    return "Not measured yet";
  return "No Items to extract";
}

/** The Ranking line: Signals are counted all-time, Behaviour over the last
 * 90 days (`internal/score`), in GLOSSARY's words (#164). */
export function rankingCountsText(signals: number, behaviours: number): string {
  const format = new Intl.NumberFormat("en-US").format;
  return `${format(signals)} ${signals === 1 ? "Signal" : "Signals"} · Behaviour on ${format(behaviours)} ${behaviours === 1 ? "Item" : "Items"} in the last 90 days`;
}

/** The API's limits on a Feed's Tags (maxFeedTags and maxTagRunes in
 * cmd/api/feeds.go). */
export const MAX_FEED_TAGS = 10;
export const MAX_TAG_CHARACTERS = 32;

/** Why the API would refuse `tag` on a Feed carrying `tags`, so the Tag
 * editor says so instead of dropping it (#164). */
export function tagRefusal(tags: string[], tag: string): string | undefined {
  if (tags.length >= MAX_FEED_TAGS)
    return `A Feed carries up to ${MAX_FEED_TAGS} Tags.`;
  if ([...tag].length > MAX_TAG_CHARACTERS)
    return `Keep a Tag to ${MAX_TAG_CHARACTERS} characters.`;
  return undefined;
}
