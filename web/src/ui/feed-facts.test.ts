import { describe, expect, it } from "vitest";
import type { Feed } from "../types";
import { feedRowFacts } from "./feed-facts";

const now = Date.parse("2026-09-13T12:00:00Z");
const hoursAgo = (hours: number) =>
  new Date(now - hours * 3_600_000).toISOString();
const hoursAhead = (hours: number) =>
  new Date(now + hours * 3_600_000).toISOString();

const feed = (overrides: Partial<Feed> = {}): Feed => ({
  feed_id: "feed",
  title: "Journal",
  url: "https://www.journal.example/feed.xml",
  connector: "rss",
  tags: [],
  muted: false,
  hide_shorts: false,
  always_generate: false,
  fetch_interval_h: 24,
  last_fetch_at: hoursAgo(2),
  error_count: 0,
  next_fetch_at: hoursAhead(3),
  prior: 0,
  prior_signals: 0,
  status: "ok",
  item_count: 10,
  extraction_sample: 0,
  ...overrides,
});

describe("a Feed row's facts", () => {
  it.each([
    [
      "a 404 broken for 8 days",
      feed({
        status: "broken",
        error_count: 12,
        last_fetch_at: hoursAgo(0),
        last_error: "feed returned HTTP 404",
      }),
      "journal.example · 404 · 8d",
      "broken: 404 Not Found for 8 days",
      "alarm",
    ],
    [
      "a Feed Refused for a day",
      feed({
        status: "broken",
        refused_since: hoursAgo(26),
        last_status: "feed returned HTTP 429",
      }),
      "journal.example · refused · 1d",
      "refused for 1 day",
      "neutral",
    ],
    [
      "a Feed Refused for an hour, still ok",
      feed({ refused_since: hoursAgo(1) }),
      "journal.example · refused · 1h",
      "refused for 1 hour",
      "neutral",
    ],
    [
      "a slowed Feed",
      feed({
        status: "slowed",
        error_count: 1,
        last_fetch_at: hoursAgo(3),
        last_error: "feed returned HTTP 503",
      }),
      "journal.example · slowed · 3h",
      "slowed for 3 hours",
      "neutral",
    ],
    [
      "a Feed whose site doesn't answer",
      feed({
        status: "broken",
        error_count: 4,
        last_fetch_at: hoursAgo(34),
        last_error:
          'Get "https://journal.example/feed.xml": context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
      }),
      "journal.example · timeout · 2d",
      "broken: timeout for 2 days",
      "alarm",
    ],
    [
      "a Feed never fetched",
      feed({ last_fetch_at: undefined, last_status: "queued" }),
      "journal.example · never fetched",
      "never fetched",
      "neutral",
    ],
    [
      "a muted Feed",
      feed({ muted: true, status: "muted", error_count: 3 }),
      "journal.example · muted",
      "muted",
      "faint",
    ],
    [
      "a healthy Feed",
      feed(),
      "journal.example · 2h ago",
      "fetched 2h ago",
      undefined,
    ],
  ] as const)("names %s", (_, subject, line, spoken, tone) => {
    const facts = feedRowFacts(subject, now);
    expect(facts.line).toBe(line);
    expect(facts.spoken).toBe(spoken);
    expect(facts.tone).toBe(tone);
  });

  it("names a YouTube channel by its Connector", () => {
    expect(
      feedRowFacts(
        feed({
          connector: "youtube",
          url: "https://www.youtube.com/feeds/videos.xml?channel_id=abc",
        }),
        now,
      ).line,
    ).toBe("YouTube · 2h ago");
  });
});
