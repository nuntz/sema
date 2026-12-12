import { describe, expect, it } from "vitest";
import { cellKept, openLabel } from "./open-label";

describe("openLabel", () => {
  it("names the title alone when nothing marks the cell", () => {
    expect(openLabel({ title: "A title", signal: 0, read: false })).toBe(
      "Open A title",
    );
  });

  it("speaks every mark, in the cell's order", () => {
    expect(
      openLabel({
        title: "A title",
        host: "example.com",
        signal: 1,
        unread: true,
        read: false,
        expiry: "goes in 2 hours",
      }),
    ).toBe("Open A title on example.com, boosted, unread, goes in 2 hours");
    expect(openLabel({ title: "A title", signal: -1, read: true })).toBe(
      "Open A title, buried, read",
    );
  });

  it("speaks a Kept Item, whose marker is aria-hidden", () => {
    expect(
      openLabel({ title: "A title", signal: 1, read: true, kept: true }),
    ).toBe("Open A title, boosted, kept, read");
  });
});

describe("cellKept", () => {
  // Every Archive Item is Kept, so there it goes unsaid, on grid cells and
  // on Search and Similar results alike (#184).
  it("says kept for a Kept Item outside the Archive only", () => {
    expect(cellKept({ hearted: true }, false)).toBe(true);
    expect(cellKept({ hearted: true }, true)).toBe(false);
    expect(cellKept({ hearted: false }, false)).toBe(false);
    expect(cellKept({ hearted: false }, true)).toBe(false);
  });
});
