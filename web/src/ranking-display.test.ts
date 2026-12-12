import { describe, expect, it } from "vitest";
import { whyText } from "./ranking-display";
import type { Item } from "./types";

describe("the Reason", () => {
  // Its candidates are the user's positive Signals, which a Keep implies, so
  // the copy says Boost, the glossary's word, never "liked" or "kept" (#181).
  it.each([
    [{ title: "A story" }, "Because you Boosted: A story"],
    [
      { title: "A story", feed_title: "Example" },
      "Because you Boosted: A story",
    ],
    [{ feed_title: "Example" }, "You often Boost Example"],
    [
      { title: "A photo", feed_title: "Example", image: true },
      "Looks like a photo you Boosted: A photo",
    ],
    [
      { feed_title: "Example", image: true },
      "Looks like a photo you Boosted from Example",
    ],
    [{ image: true }, "Looks like a photo you Boosted"],
    [{}, ""],
    [undefined, ""],
  ] as const)("reads %o as %j", (why, text) => {
    expect(whyText({ why } as Item)).toBe(text);
  });
});
