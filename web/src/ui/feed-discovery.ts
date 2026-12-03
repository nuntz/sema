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

// The error Add feed shows when discovery fails. Reddit's refusal is keyed on
// its stable kind so the explanation doesn't depend on the server's wording.
export function discoveryErrorMessage(kind: string, message: string): string {
  return kind === "reddit_ended" ? redditEnded : message;
}

// Why an add failed, shown inside Add feed (#163). The server words its own
// refusals plainly; a server failure or a lost connection gets a sentence
// here instead of "internal server error" or the browser's fetch error.
export function addFeedErrorMessage(error: unknown): string {
  if (error instanceof APIError) {
    if (error.status >= 500)
      return "Sema’s server failed to add the feed. Try again.";
    return discoveryErrorMessage(error.kind ?? "", error.message);
  }
  if (error instanceof UnauthorizedError) return error.message;
  return "Sema couldn’t reach its server. Check the connection and try again.";
}
