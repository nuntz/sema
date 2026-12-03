import { describe, expect, it } from "vitest";
import type { Feed } from "../types";
import {
  extractionText,
  feedFailure,
  feedLeanText,
  feedRowFacts,
  feedStatusBlock,
  httpReason,
  rankingCountsText,
  tagRefusal,
} from "./feed-facts";
import { drawerDescriptor } from "./feed-list";

/** The row's facts as one line, the way FeedRow sets them. */
const rowLine = ({ domain, cause, age }: ReturnType<typeof feedRowFacts>) =>
  [domain, cause, age].filter(Boolean).join(" · ");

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
    [
      "a Feed queued for a fetch",
      feed({ last_status: "queued" }),
      "journal.example · 2h ago",
      "fetched 2h ago",
      undefined,
    ],
  ] as const)("names %s", (_, subject, line, spoken, tone) => {
    const facts = feedRowFacts(subject, now);
    expect(rowLine(facts)).toBe(line);
    expect(facts.spoken).toBe(spoken);
    expect(facts.tone).toBe(tone);
  });

  it("names a YouTube channel by its Connector", () => {
    expect(
      rowLine(
        feedRowFacts(
          feed({
            connector: "youtube",
            url: "https://www.youtube.com/feeds/videos.xml?channel_id=abc",
          }),
          now,
        ),
      ),
    ).toBe("YouTube · 2h ago");
  });
});

describe("the drawer's status block", () => {
  it.each([
    [
      "a Refused Feed",
      feed({
        status: "broken",
        refused_since: hoursAgo(26),
        last_status: "feed returned HTTP 429",
      }),
      "Refused for 1 day.",
      " The site is turning Sema away, so Sema keeps asking on its own · next try in 3h.",
    ],
    [
      "a Feed broken by a 404",
      feed({
        status: "broken",
        error_count: 12,
        last_fetch_at: hoursAgo(0),
        last_error: "feed returned HTTP 404",
        next_fetch_at: hoursAhead(18),
      }),
      "Broken for 8 days.",
      " The address answered 404 Not Found on the last 12 fetches · next try in 18h.",
    ],
    [
      "a Feed whose site doesn't answer",
      feed({
        status: "broken",
        error_count: 4,
        last_fetch_at: hoursAgo(34),
        last_error: 'Get "https://journal.example/feed.xml": i/o timeout',
        next_fetch_at: hoursAhead(5),
      }),
      "Broken for 2 days.",
      " The site didn’t answer: timeout · next try in 5h.",
    ],
    [
      "a slowed Feed",
      feed({
        status: "slowed",
        error_count: 1,
        last_error: "feed returned HTTP 503",
        next_fetch_at: hoursAhead(2),
      }),
      "Slowed.",
      " The last fetch failed: HTTP 503 · next try in 2h.",
    ],
    [
      "a Feed never fetched",
      feed({ last_fetch_at: undefined, next_fetch_at: hoursAhead(40 / 60) }),
      "Not fetched yet",
      " · first try in 40 min.",
    ],
    [
      "a muted Feed",
      feed({ muted: true, status: "muted" }),
      "Muted.",
      " Sema isn’t fetching it.",
    ],
  ] as const)("explains %s", (_, subject, lead, detail) => {
    expect(feedStatusBlock(subject, now)).toEqual({ lead, detail });
  });

  it("is absent for a healthy Feed", () => {
    expect(feedStatusBlock(feed({ last_status: "200" }), now)).toBeUndefined();
  });

  it("is absent for a queued Feed, which is ok, until Retry queued it", () => {
    const queued = feed({ last_status: "queued", next_fetch_at: hoursAgo(0) });
    expect(feedStatusBlock(queued, now)).toBeUndefined();
    expect(feedStatusBlock(queued, now, { retried: true })).toEqual({
      lead: "Queued for a fetch",
      detail: " · next try soon.",
    });
    expect(
      feedStatusBlock(feed({ last_status: "200" }), now, { retried: true }),
    ).toBeUndefined();
  });

  it("counts a single failed fetch in the singular", () => {
    expect(
      feedStatusBlock(
        feed({
          status: "broken",
          error_count: 1,
          last_error: "feed returned HTTP 410",
        }),
        now,
      )?.detail,
    ).toBe(
      " The address answered 410 Gone on the last fetch · next try in 3h.",
    );
  });

  it("names the reason phrase of a known status code only", () => {
    expect(httpReason(503)).toBe("503 Service Unavailable");
    expect(httpReason(418)).toBe("HTTP 418");
  });
});

describe("the drawer's fetch line", () => {
  it("says a failed attempt was tried, not fetched", () => {
    expect(
      drawerDescriptor(
        feed({
          status: "slowed",
          error_count: 1,
          last_fetch_at: new Date(Date.now() - 2.5 * 3_600_000).toISOString(),
        }),
      ),
    ).toBe("last tried 2h ago");
    expect(
      drawerDescriptor(
        feed({
          last_fetch_at: new Date(Date.now() - 2.5 * 3_600_000).toISOString(),
        }),
      ),
    ).toBe("last fetched 2h ago");
  });
});

describe("Feed Lean", () => {
  it.each([
    [0.05, 14, "Your Signals lift this Feed slightly · 14 in 90 days"],
    [0.24, 30, "Your Signals lift this Feed · 30 in 90 days"],
    [-0.041, 3, "Your Signals lower this Feed slightly · 3 in 90 days"],
    [-0.1, 1, "Your Signals lower this Feed · 1 in 90 days"],
    [0, 0, "No lean yet"],
    [0.0002, 2, "No lean yet"],
    [0.3, 0, "Your Signals lift this Feed"],
    [-0.05, 0, "Your Signals lower this Feed slightly"],
  ])(
    "reads a lean of %f from %i Signals as a sentence",
    (prior, signals, text) => {
      expect(feedLeanText(feed({ prior, prior_signals: signals }))).toBe(text);
    },
  );
});

describe("Extraction", () => {
  it("says the share of Items with a body, without the quality average", () => {
    expect(
      extractionText(
        feed({ extraction_success_rate: 0.92, average_extract_quality: 0.81 }),
      ),
    ).toBe("Bodies extracted for 92% of Items");
  });

  it("says when nothing is measured yet, or there is nothing to extract", () => {
    expect(extractionText(feed({ item_count: 10, link_item_count: 2 }))).toBe(
      "Not measured yet",
    );
    expect(extractionText(feed({ item_count: 10, link_item_count: 10 }))).toBe(
      "No Items to extract",
    );
  });
});

describe("the Ranking counts line", () => {
  it("names Signals all-time and Behaviour over 90 days, in GLOSSARY's words", () => {
    expect(rankingCountsText(340, 12840)).toBe(
      "340 Signals · Behaviour on 12,840 Items in the last 90 days",
    );
    expect(rankingCountsText(1, 1)).toBe(
      "1 Signal · Behaviour on 1 Item in the last 90 days",
    );
    expect(rankingCountsText(0, 0)).toBe(
      "0 Signals · Behaviour on 0 Items in the last 90 days",
    );
  });
});

describe("a refused Tag", () => {
  const ten = Array.from({ length: 10 }, (_, index) => `tag-${index}`);

  it("says why an 11th Tag or a long one can't be added", () => {
    expect(tagRefusal(ten, "fresh")).toBe("A Feed carries up to 10 Tags.");
    expect(tagRefusal([...ten, "a", "b", "c", "d", "e"], "fresh")).toBe(
      "A Feed carries up to 10 Tags.",
    );
    expect(tagRefusal(["design"], "x".repeat(33))).toBe(
      "Keep a Tag to 32 characters.",
    );
  });

  it("refuses nothing within the limits, counting characters not code units", () => {
    expect(tagRefusal(ten.slice(0, 9), "x".repeat(32))).toBeUndefined();
    expect(tagRefusal([], "🎞".repeat(32))).toBeUndefined();
  });
});

describe("a fetch failure's cause", () => {
  it("reads a feed that didn't parse, from either connector", () => {
    expect(feedFailure("parse feed: XML syntax error on line 1")).toEqual({
      kind: "unreadable",
    });
    expect(feedFailure("parse YouTube feed: XML syntax error")).toEqual({
      kind: "unreadable",
    });
  });

  it("ignores the words in the fetched address", () => {
    expect(
      feedFailure(
        'Get "https://timeout.example/tls/feed": dial tcp: lookup timeout.example: no such host',
      ),
    ).toEqual({ kind: "network", cause: "unknown host" });
  });
});
