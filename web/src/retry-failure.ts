import { APIError, BodyUnavailable } from "./api/client";

/** What a reader's Try again retried: the server's extraction of the
 * Original, or the reader's load of the stored article. */
export type RetryStep = "extract" | "load";

/** Each step's toast, by whether the server answered: a request it answered
 * failed there; anything else, such as the browser's "Failed to fetch", never
 * reached Sema. */
const failureMessages: Record<
  RetryStep,
  { answered: string; unreached: string }
> = {
  extract: {
    answered: "Sema couldn’t read the Original again.",
    unreached: "Couldn’t reach Sema to read the Original again.",
  },
  load: {
    answered: "Sema couldn’t load the article again.",
    unreached: "Couldn’t reach Sema to load the article again.",
  },
};

/** The toast for a Try again that failed, naming the step it retried (#207). */
export function retryFailureMessage(step: RetryStep, error: unknown): string {
  const answered =
    error instanceof APIError || error instanceof BodyUnavailable;
  const messages = failureMessages[step];
  return answered ? messages.answered : messages.unreached;
}
