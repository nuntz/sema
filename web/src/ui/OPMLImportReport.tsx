import { For, Show } from "solid-js";
import { APIError, type FeedImportResult } from "../api/client";

/** What the last OPML import came to: the server's result, or what was
 * wrong with the file. */
export type OPMLImportOutcome =
  | { result: FeedImportResult }
  | { error: string };

/** Puts the server's refusal of a file in plain words (#159). */
export function opmlImportError(error: unknown): string {
  if (error instanceof APIError && error.status === 400) {
    if (error.message === "no OPML file found")
      return "That file lists no feeds.";
    if (error.message.startsWith("parse OPML")) return "That file isn't OPML.";
  }
  return error instanceof Error ? error.message : "Import failed.";
}

/** The count line, then each entry the import skipped, named by its title
 * (or address when untitled) with the server's reason (ADR 0009). */
export function OPMLImportReport(props: { outcome: OPMLImportOutcome }) {
  const result = () =>
    "result" in props.outcome ? props.outcome.result : undefined;
  const error = () =>
    "error" in props.outcome ? props.outcome.error : undefined;
  return (
    <div class="opml-report" role={error() ? "alert" : "status"}>
      <Show
        when={result()}
        fallback={<p class="form-message error">{error()}</p>}
      >
        {(result) => (
          <>
            <p class="form-message">
              {result().imported
                ? `${result().imported} ${result().imported === 1 ? "feed" : "feeds"} imported.`
                : "No feeds imported."}
            </p>
            <Show when={result().unsupported?.length}>
              <ul class="opml-unsupported" aria-label="Not imported">
                <For each={result().unsupported}>
                  {(entry) => (
                    <li>
                      <span class="opml-unsupported-name">
                        {entry.title || entry.url}
                      </span>
                      <span class="opml-unsupported-reason">
                        {entry.reason}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
