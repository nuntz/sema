import { describe, expect, it } from "vitest";
import {
  excerptMarks,
  matchReason,
  normalizeSearchResponse,
  SEARCH_DEBOUNCE_MS,
  searchAnnouncement,
  searchEmptyHint,
  searchEmptyLabel,
  similarAnnouncement,
  visibleSearchSections,
} from "./search";
import type { Item, SearchResponse } from "./types";

const item = (id: string): Item => ({
  item_id: id,
  feed_id: "feed",
  url: "https://example.com",
  title: id,
  summary_source: "",
  published_ts: "2026-08-20T00:00:00Z",
  fetched_ts: "2026-08-20T00:00:00Z",
  has_body: false,
  extract_quality: 0,
  score: 0,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
});

describe("search presentation", () => {
  it("uses the specified debounce", () => {
    expect(SEARCH_DEBOUNCE_MS).toBe(300);
  });

  it("omits empty sections and preserves fixed section order", () => {
    const response: SearchResponse = {
      matches: { window: [item("literal")], archive: [] },
      related: { window: [], archive: [item("meaning")] },
      semantic_available: true,
    };
    expect(
      visibleSearchSections(response).map((section) => section.key),
    ).toEqual(["matches-window", "near-archive"]);
  });

  it("normalizes null collections from older or cached API responses", () => {
    const response = {
      matches: { window: null, archive: null },
      related: { window: null, archive: null },
      semantic_available: false,
    } as unknown as SearchResponse;

    expect(normalizeSearchResponse(response)).toEqual({
      matches: { window: [], archive: [] },
      related: { window: [], archive: [] },
      semantic_available: false,
    });
    expect(visibleSearchSections(response)).toEqual([]);
  });
});

// The group headers name the glossary's Match and Near Match, each split
// Live and Archive (#147 D14).
it("heads each group by the glossary's names", () => {
  const response: SearchResponse = {
    matches: { window: [item("a")], archive: [item("b")] },
    related: { window: [item("c")], archive: [item("d")] },
    semantic_available: true,
  };
  expect(
    visibleSearchSections(response).map((section) => section.heading),
  ).toEqual([
    "Matches · Live",
    "Matches · Archive",
    "Near matches · Live",
    "Near matches · Archive",
  ]);
});

// The empty state's heading names the query and the Scope, cutting a long
// query at a word (#147 D15).
describe("searchEmptyLabel", () => {
  it("names the query and the Scope by its chip label", () => {
    expect(searchEmptyLabel("x")).toBe("Nothing found for “x”.");
    expect(searchEmptyLabel("x", "#tech")).toBe(
      "Nothing found for “x” in #tech.",
    );
    expect(searchEmptyLabel("x", "My Feed")).toBe(
      "Nothing found for “x” in My Feed.",
    );
  });

  it("keeps a query of 40 characters whole", () => {
    const query = "forty characters of query, exactly so ok";
    expect([...query]).toHaveLength(40);
    expect(searchEmptyLabel(query)).toBe(`Nothing found for “${query}”.`);
  });

  it("cuts a longer query at a word, with an ellipsis", () => {
    expect(
      searchEmptyLabel("the quick brown fox jumps over the lazy dog"),
    ).toBe("Nothing found for “the quick brown fox jumps over the lazy…”.");
    expect(
      searchEmptyLabel("the quick brown fox jumps over the lazy dogs", "#tech"),
    ).toBe(
      "Nothing found for “the quick brown fox jumps over the lazy…” in #tech.",
    );
  });

  it("cuts a single word longer than 40 characters at 40", () => {
    expect(searchEmptyLabel("a".repeat(50))).toBe(
      `Nothing found for “${"a".repeat(40)}…”.`,
    );
  });
});

it("says how Search looked, with meaning search on and off (#147 D15)", () => {
  expect(searchEmptyHint(true)).toBe(
    "Search looks for these words, and for Items close in meaning or picture. Try fewer words, or describe the topic.",
  );
  expect(searchEmptyHint(false)).toBe(
    "Meaning search is unavailable right now, so Search looked for these words only.",
  );
});

// What the polite live region says as an answer arrives (#147 D13).
describe("searchAnnouncement", () => {
  const response = (count: number): SearchResponse => ({
    matches: {
      window: Array.from({ length: count }, (_, index) => item(`m${index}`)),
      archive: [],
    },
    related: { window: [], archive: [item("near")] },
    semantic_available: true,
  });

  it("counts every Match and Near Match", () => {
    expect(
      searchAnnouncement({
        loading: false,
        failed: false,
        response: response(2),
      }),
    ).toBe("3 Items found");
    expect(
      searchAnnouncement({
        loading: false,
        failed: false,
        response: {
          ...response(0),
          related: { window: [], archive: [item("n")] },
        },
      }),
    ).toBe("1 Item found");
  });

  it("says Nothing found for an empty answer", () => {
    expect(
      searchAnnouncement({
        loading: false,
        failed: false,
        response: normalizeSearchResponse({
          matches: { window: [], archive: [] },
          related: { window: [], archive: [] },
          semantic_available: true,
        }),
      }),
    ).toBe("Nothing found");
  });

  it("says the failure", () => {
    expect(searchAnnouncement({ loading: false, failed: true })).toBe(
      "Search didn't go through.",
    );
  });

  it("says nothing while an answer is on its way", () => {
    expect(
      searchAnnouncement({
        loading: true,
        failed: false,
        response: response(2),
      }),
    ).toBe("");
  });
});

// A Near Match or Similar cell says why it is there in words, not a score
// (#147 D4, #150).
describe("matchReason", () => {
  it("names the channel that found the Item", () => {
    expect(matchReason("text")).toBe("meaning");
    expect(matchReason("image")).toBe("picture");
    expect(matchReason("both")).toBe("meaning · picture");
  });

  it("says nothing without a channel", () => {
    expect(matchReason(undefined)).toBe("");
  });
});

// A Match's excerpt marks the query's words, which Search matches by
// lower-cased substring (#147 D5, #150).
describe("excerptMarks", () => {
  it("marks every occurrence of each query word, in any case", () => {
    expect(
      excerptMarks(
        "…a Glacier melts; glaciers retreat and ice thins…",
        "ice glacier",
      ),
    ).toEqual([
      { text: "…a ", marked: false },
      { text: "Glacier", marked: true },
      { text: " melts; ", marked: false },
      { text: "glacier", marked: true },
      { text: "s retreat and ", marked: false },
      { text: "ice", marked: true },
      { text: " thins…", marked: false },
    ]);
  });

  it("joins words that overlap into one mark", () => {
    expect(excerptMarks("Snowpack", "snow wpa")).toEqual([
      { text: "Snowpa", marked: true },
      { text: "ck", marked: false },
    ]);
  });

  it("leaves the text whole when no word is in it", () => {
    expect(excerptMarks("A quiet summary", "glacier")).toEqual([
      { text: "A quiet summary", marked: false },
    ]);
  });
});

// Similar speaks through a polite live region as Search does (#147 D13).
describe("similarAnnouncement", () => {
  it("counts the Similar Items", () => {
    expect(
      similarAnnouncement({ loading: false, failed: false, count: 3 }),
    ).toBe("3 Similar Items");
    expect(
      similarAnnouncement({ loading: false, failed: false, count: 1 }),
    ).toBe("1 Similar Item");
  });

  it("says Nothing found for an empty answer", () => {
    expect(
      similarAnnouncement({ loading: false, failed: false, count: 0 }),
    ).toBe("Nothing found");
  });

  it("says the failure", () => {
    expect(
      similarAnnouncement({ loading: false, failed: true, count: 0 }),
    ).toBe("Couldn't load Similar Items.");
  });

  it("says nothing while loading", () => {
    expect(
      similarAnnouncement({ loading: true, failed: false, count: 3 }),
    ).toBe("");
  });
});
