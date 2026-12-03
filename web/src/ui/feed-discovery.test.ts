import { describe, expect, it } from "vitest";
import { APIError, UnauthorizedError } from "../api/client";
import {
  addFeedErrorMessage,
  discoveryErrorMessage,
  discoveryFailureMessage,
} from "./feed-discovery";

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

  it("puts a refusal without a kind in plain words, not the server's text", () => {
    expect(
      addFeedErrorMessage(
        new APIError("connector must be rss or youtube", 400),
      ),
    ).toBe("Sema couldn’t add that feed.");
  });

  it("shows a Tag refusal in the server's plain words", () => {
    expect(
      addFeedErrorMessage(
        new APIError("A Feed carries up to 10 Tags.", 400, "too_many_tags"),
      ),
    ).toBe("A Feed carries up to 10 Tags.");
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

describe("discoveryErrorMessage", () => {
  it("shows the server's plain words for a failure with a kind", () => {
    expect(
      discoveryErrorMessage("unknown_host", "Sema couldn't find that host."),
    ).toBe("Sema couldn't find that host.");
  });

  it("puts a failure without a kind in plain words, not raw error text", () => {
    expect(discoveryErrorMessage("", 'Get "https://odd.example": EOF')).toBe(
      "Sema couldn’t read that address.",
    );
  });
});

describe("discoveryFailureMessage", () => {
  it("blames the address only for the server's refusal", () => {
    expect(
      discoveryFailureMessage(
        new APIError("Sema couldn't find that host.", 422, "unknown_host"),
      ),
    ).toBe("Sema couldn't find that host.");
    expect(
      discoveryFailureMessage(
        new APIError('Get "https://odd.example": EOF', 422),
      ),
    ).toBe("Sema couldn’t read that address.");
  });

  it("says a lost connection is one, not a bad address", () => {
    expect(discoveryFailureMessage(new TypeError("Failed to fetch"))).toBe(
      "Sema couldn’t reach its server. Check the connection and try again.",
    );
  });

  it("says the server failed when it did", () => {
    expect(
      discoveryFailureMessage(new APIError("internal server error", 500)),
    ).toBe("Sema’s server failed to look up that address. Try again.");
  });

  it("keeps an expired session's own words", () => {
    expect(
      discoveryFailureMessage(
        new UnauthorizedError("Your Sema session expired."),
      ),
    ).toBe("Your Sema session expired.");
  });
});
