import { APIError, UnauthorizedError } from "../api/client";
import type { FeedCandidate } from "../types";

export type DiscoveryState =
  | "idle"
  | "loading"
  | "single"
  | "multiple"
  | "none"
  | "error";

export function discoveredCandidateState(
  candidates: FeedCandidate[],
  failed = false,
): Extract<DiscoveryState, "single" | "multiple" | "none" | "error"> {
  if (failed) return "error";
  if (candidates.length === 0) return "none";
  return candidates.length === 1 ? "single" : "multiple";
}

const redditEnded =
  "Reddit ended its public feeds, so Sema can’t follow subreddits.";

// The error Add feed shows when discovery fails. The server words each
// failure that has a kind plainly (cmd/api discoveryFailed); one without a
// kind, or a lost connection, carries raw error text, so it gets a sentence
// here. Reddit's refusal is keyed on its kind so the explanation doesn't
// depend on the server's wording.
export function discoveryErrorMessage(kind: string, message: string): string {
  if (kind === "reddit_ended") return redditEnded;
  return kind ? message : "Sema couldn’t read that address.";
}

// Why a discovery failed, shown inside Add feed. Only a refusal is about the
// address; a server failure, an expired session or a lost connection says
// what really went wrong instead.
export function discoveryFailureMessage(error: unknown): string {
  if (error instanceof APIError) {
    if (!error.kind && error.status >= 500)
      return "Sema’s server failed to look up that address. Try again.";
    return discoveryErrorMessage(error.kind ?? "", error.message);
  }
  if (error instanceof UnauthorizedError) return error.message;
  return "Sema couldn’t reach its server. Check the connection and try again.";
}

// Why an add failed, shown inside Add feed (#163). The server words its own
// refusals plainly; a server failure or a lost connection gets a sentence
// here instead of "internal server error" or the browser's fetch error.
export function addFeedErrorMessage(error: unknown): string {
  if (error instanceof APIError) {
    if (error.status >= 500)
      return "Sema’s server failed to add the feed. Try again.";
    if (!error.kind) return "Sema couldn’t add that feed.";
    return discoveryErrorMessage(error.kind, error.message);
  }
  if (error instanceof UnauthorizedError) return error.message;
  return "Sema couldn’t reach its server. Check the connection and try again.";
}
