import { expect, it } from "vitest";
import { scopeMatchesFeeds } from "./grid-scope";
import type { Feed, GridScope } from "./types";

const feeds = [
  { feed_id: "daily", tags: ["design"], muted: false },
  { feed_id: "quiet", tags: ["archive"], muted: true },
  { feed_id: "bare", tags: [], muted: false },
] as unknown as Feed[];

it.each<[string, GridScope, Feed[], boolean]>([
  ["no Scope", null, [], true],
  ["a Feed in the list", { kind: "feed", value: "daily" }, feeds, true],
  ["a removed Feed", { kind: "feed", value: "gone" }, feeds, false],
  ["a muted Feed", { kind: "feed", value: "quiet" }, feeds, false],
  ["a Tag a Feed carries", { kind: "tag", value: "design" }, feeds, true],
  [
    "a Tag only a muted Feed carries",
    { kind: "tag", value: "archive" },
    feeds,
    true,
  ],
  ["a Tag no Feed carries", { kind: "tag", value: "retired" }, feeds, false],
  ["a Tag with no Feeds at all", { kind: "tag", value: "design" }, [], false],
  ["the untagged pseudo-Tag", { kind: "tag", value: "untagged" }, feeds, true],
])("whether a Scope of %s still matches", (_name, scope, list, expected) => {
  expect(scopeMatchesFeeds(scope, list)).toBe(expected);
});
