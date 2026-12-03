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
  | { kind: "queued" }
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
  if (feed.last_status === "queued") return { kind: "queued" };
  return { kind: "ok", fetched: feed.last_fetch_at };
}

export function feedFailure(text: string | undefined): FeedFailure {
  const value = text ?? "";
  const http = /\bHTTP (\d{3})\b/.exec(value);
  if (http) return { kind: "http", code: Number(http[1]) };
  if (/^parse feed\b/i.test(value)) return { kind: "unreadable" };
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

export type FeedRowFacts = {
  /** "journal.example · 404 · 8d" */
  line: string;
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
    line: [domain, cause, age].filter(Boolean).join(" · "),
    domain,
    cause,
    age,
    tone,
    spoken,
  });
  const lasted = (since: string | undefined) =>
    since ? ` for ${longDuration(now - Date.parse(since))}` : "";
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
    case "queued":
      return facts("queued", undefined, "neutral", "queued for a fetch");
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
