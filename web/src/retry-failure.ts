import { APIError, BodyUnavailable } from "./api/client";

/** What a reader's Try again retried: the server's extraction of the
 * Original, or the reader's load of the stored article. */
export type RetryStep = "extract" | "load";

/** The toast for a Try again that failed, naming the step it retried (#207,
 * R2-10). A request the server answered failed there; anything else, such as
 * the browser's "Failed to fetch", never reached Sema. */
export function retryFailureMessage(step: RetryStep, error: unknown): string {
  const answered =
    error instanceof APIError || error instanceof BodyUnavailable;
  if (step === "extract")
    return answered
      ? "Sema couldn’t read the Original again."
      : "Couldn’t reach Sema to read the Original again.";
  return answered
    ? "Sema couldn’t load the article again."
    : "Couldn’t reach Sema to load the article again.";
}
