import { describe, expect, it } from "vitest";
import {
  excerptMarks,
  matchReason,
  normalizeSearchResponse,
  SEARCH_DEBOUNCE_MS,
  searchEmptyLabel,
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
    ).toEqual(["matches-window", "related-archive"]);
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

it("acknowledges the scope using its chip label", () => {
  expect(searchEmptyLabel("x")).toBe("No matches for “x”.");
  expect(searchEmptyLabel("x", "#tech")).toBe("No matches for “x” in #tech.");
  expect(searchEmptyLabel("x", "#untagged")).toBe(
    "No matches for “x” in #untagged.",
  );
  expect(searchEmptyLabel("x", "My Feed")).toBe(
    "No matches for “x” in My Feed.",
  );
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
