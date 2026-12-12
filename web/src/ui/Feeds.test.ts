import { describe, expect, it } from "vitest";
import { archiveSize } from "../archive";
import { cadenceLabel } from "../feed-manager";
import type { Feed, FeedCandidate } from "../types";
import {
  discoveredCandidateState,
  discoveryErrorMessage,
} from "./feed-discovery";
import { drawerDescriptor, upsertFeed } from "./feed-list";

describe("archive storage estimate", () => {
  it("uses the specified 300 KB per kept item estimate", () => {
    expect(archiveSize(1)).toBe("0.3 MB");
    expect(archiveSize(25)).toBe("7.5 MB");
    expect(archiveSize(124)).toBe("37 MB");
  });
});

describe("add-feed discovery picker", () => {
  const candidate = { feed_url: "https://example.com/feed" } as FeedCandidate;

  it("distinguishes single, multiple, no-result, and error states", () => {
    expect(discoveredCandidateState([candidate])).toBe("single");
    expect(discoveredCandidateState([candidate, candidate])).toBe("multiple");
    expect(discoveredCandidateState([])).toBe("none");
    expect(discoveredCandidateState([], true)).toBe("error");
  });

  it("explains that Reddit ended its public feeds for reddit_ended", () => {
    expect(discoveryErrorMessage("reddit_ended", "")).toBe(
      "Reddit ended its public feeds, so Sema can’t follow subreddits.",
    );
    expect(
      discoveryErrorMessage("http_status", "That address answered 404."),
    ).toBe("That address answered 404.");
  });
});

describe("feed list updates", () => {
  const feed = (feedID: string, title: string) =>
    ({ feed_id: feedID, title }) as Feed;

  it("adds the feed returned by the create request immediately", () => {
    const current = [feed("existing", "Existing")];
    const added = feed("new", "New feed");

    expect(upsertFeed(current, added)).toEqual([...current, added]);
  });

  it("updates an existing feed without duplicating it", () => {
    const current = [feed("same", "Old title")];

    expect(upsertFeed(current, feed("same", "New title"))).toEqual([
      feed("same", "New title"),
    ]);
  });
});

describe("a Reddit Feed's settings", () => {
  // Reddit ended its public feeds (ADR 0009). A Reddit Feed still present until
  // the removal backfill names no sort listing and has the Cadence every other
  // Feed has.
  const reddit = {
    feed_id: "reddit",
    connector: "reddit",
    url: "https://www.reddit.com/r/programming/top.rss?t=day",
    cadence_pin_h: null,
    fetch_interval_h: 6,
    effective_cadence_h: 6,
  } as Feed;

  it("names no sort listing", () => {
    expect(drawerDescriptor(reddit)).toBe("not fetched yet");
  });

  it("labels an Auto Cadence the way RSS does", () => {
    expect(cadenceLabel(reddit)).toBe("Auto · every 6h");
    expect(
      cadenceLabel({
        ...reddit,
        cadence_pin_h: 24,
        fetch_interval_h: 24,
        effective_cadence_h: 24,
      }),
    ).toBe("Daily");
  });
});
