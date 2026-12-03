import { describe, expect, it } from "vitest";
import { APIError, UnauthorizedError } from "../api/client";
import { addFeedErrorMessage } from "./feed-discovery";

describe("addFeedErrorMessage", () => {
  it("shows the server's own reason for a refusal", () => {
    expect(
      addFeedErrorMessage(
        new APIError(
          "Sema reads only web addresses (http or https).",
          400,
          "not_web_address",
        ),
      ),
    ).toBe("Sema reads only web addresses (http or https).");
  });

  it("explains Reddit by its kind, not the server's wording", () => {
    expect(
      addFeedErrorMessage(new APIError("reddit refused", 422, "reddit_ended")),
    ).toBe("Reddit ended its public feeds, so Sema can’t follow subreddits.");
  });

  it("puts a server failure in plain words", () => {
    expect(
      addFeedErrorMessage(new APIError("internal server error", 500)),
    ).toBe("Sema’s server failed to add the feed. Try again.");
  });

  it("says a lost connection is one", () => {
    expect(addFeedErrorMessage(new TypeError("Failed to fetch"))).toBe(
      "Sema couldn’t reach its server. Check the connection and try again.",
    );
  });

  it("keeps an expired session's own words", () => {
    expect(
      addFeedErrorMessage(new UnauthorizedError("Your Sema session expired.")),
    ).toBe("Your Sema session expired.");
  });
});
