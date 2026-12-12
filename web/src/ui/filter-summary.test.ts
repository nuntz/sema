import { describe, expect, it } from "vitest";
import {
  departureHidden,
  filterSummaryDescription,
  filterSummaryLabel,
} from "./filter-summary";

describe("filterSummaryLabel", () => {
  it("is empty at the launch defaults", () => {
    expect(filterSummaryLabel("interest", "all", true)).toBe("");
  });
  it("names only the order and Window that differ from the defaults", () => {
    expect(filterSummaryLabel("chrono", "all", true)).toBe("Latest");
    expect(filterSummaryLabel("interest", "today", true)).toBe("Today");
    expect(filterSummaryLabel("chrono", "yesterday", true)).toBe(
      "Latest · Yesterday",
    );
  });
  it('says "With read" when Unread is off', () => {
    expect(filterSummaryLabel("interest", "all", false)).toBe("With read");
    expect(filterSummaryLabel("chrono", "today", false)).toBe(
      "Latest · Today · With read",
    );
  });
  it("leaves out the Latest order a Feed Scope forces, naming only what the user chose", () => {
    expect(filterSummaryLabel("chrono", "all", true, true)).toBe("");
    expect(filterSummaryLabel("chrono", "yesterday", false, true)).toBe(
      "Yesterday · With read",
    );
  });
});

describe("filterSummaryDescription", () => {
  it("spells out every setting and the count as a sentence", () => {
    expect(filterSummaryDescription("interest", "all", true, 183)).toBe(
      "Filter: Front Page, Window: All, Unread only, 183 items",
    );
  });
  it('says "With read Items included" where the summary shows "With read"', () => {
    expect(filterSummaryDescription("chrono", "today", false, 1)).toBe(
      "Filter: Latest, Window: Today, With read Items included, 1 item",
    );
  });
  it("says counting while the count is unknown", () => {
    expect(filterSummaryDescription("interest", "all", true, undefined)).toBe(
      "Filter: Front Page, Window: All, Unread only, counting",
    );
  });
});

describe("departureHidden", () => {
  it("reports a departure while the label's words are cut or gone", () => {
    expect(departureHidden("Latest · Today · With read", 61, 170)).toBe(true);
    expect(departureHidden("Today · With read", 0, 112)).toBe(true);
  });
  it("reports none while every word shows", () => {
    expect(departureHidden("Latest · Today", 98, 98)).toBe(false);
  });
  it("reports none at the launch defaults, where there are no words", () => {
    expect(departureHidden("", 0, 0)).toBe(false);
  });
});
