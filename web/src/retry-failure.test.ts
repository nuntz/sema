import { describe, expect, it } from "vitest";
import { APIError, BodyUnavailable } from "./api/client";
import { retryFailureMessage } from "./retry-failure";

describe("a failed Try again", () => {
  const offline = new TypeError("Failed to fetch");

  it.each([
    ["extract", offline, "Couldn’t reach Sema to read the Original again."],
    ["load", offline, "Couldn’t reach Sema to load the article again."],
    [
      "extract",
      new APIError("internal server error", 500),
      "Sema couldn’t read the Original again.",
    ],
    ["load", new BodyUnavailable(404), "Sema couldn’t load the article again."],
  ] as const)("on %s, %o, says %j", (step, error, message) => {
    expect(retryFailureMessage(step, error)).toBe(message);
  });
});
