import { expect, it } from "vitest";
import { countItems, formatCount, itemNoun } from "./count-label";

it("groups a count the en-US way", () => {
  expect(formatCount(80729)).toBe("80,729");
  expect(formatCount(7)).toBe("7");
});

it("agrees the noun with the count", () => {
  expect(itemNoun(1)).toBe("item");
  expect(itemNoun(0)).toBe("items");
  expect(itemNoun(undefined)).toBe("items");
  expect(countItems(1)).toBe("1 item");
  expect(countItems(1200)).toBe("1,200 items");
  expect(countItems(1, "unread")).toBe("1 unread item");
  expect(countItems(80729, "unread")).toBe("80,729 unread items");
});
