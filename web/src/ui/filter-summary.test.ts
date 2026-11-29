import { describe, expect, it } from "vitest";
import { filterSummaryDescription, filterSummaryLabel } from "./filter-summary";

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
});

describe("filterSummaryDescription", () => {
  it("spells out every setting and the count as a sentence", () => {
    expect(filterSummaryDescription("interest", "all", true, 183)).toBe(
      "Filter: Front Page, Window: All, Unread only, 183 items",
    );
    expect(filterSummaryDescription("chrono", "today", false, 1)).toBe(
      "Filter: Latest, Window: Today, All items, 1 item",
    );
  });
  it("says counting while the count is unknown", () => {
    expect(filterSummaryDescription("interest", "all", true, undefined)).toBe(
      "Filter: Front Page, Window: All, Unread only, counting",
    );
  });
});
