import { describe, expect, it } from "vitest";
import { stepMatch } from "./match-keys";

describe("stepMatch", () => {
  const ids = ["a", "b", "c", "d"];

  it("steps forward and back by the delta", () => {
    expect(stepMatch(ids, "b", 1)).toBe("c");
    expect(stepMatch(ids, "c", -2)).toBe("a");
  });

  it("holds at either end", () => {
    expect(stepMatch(ids, "d", 1)).toBe("d");
    expect(stepMatch(ids, "a", -1)).toBe("a");
    expect(stepMatch(ids, "c", 2)).toBe("d");
  });

  it("steps from the first when the current ID is gone", () => {
    expect(stepMatch(ids, "gone", 1)).toBe("b");
    expect(stepMatch(ids, "", 0)).toBe("a");
  });

  it("has nothing to step to in an empty list", () => {
    expect(stepMatch([], "a", 1)).toBeUndefined();
  });
});
