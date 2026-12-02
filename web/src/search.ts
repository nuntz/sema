import type { Item, SearchResponse } from "./types";

export const SEARCH_DEBOUNCE_MS = 300;

export type SearchSection = {
  key: string;
  /** The group's header, in the glossary's words (#147 D14). */
  heading: string;
  archive: boolean;
  /** Near Matches, which say why they are there rather than show words. */
  near: boolean;
  items: Item[];
};

export function normalizeSearchResponse(
  response?: SearchResponse | null,
): SearchResponse {
  return {
    matches: {
      window: response?.matches?.window ?? [],
      archive: response?.matches?.archive ?? [],
    },
    related: {
      window: response?.related?.window ?? [],
      archive: response?.related?.archive ?? [],
    },
    semantic_available: response?.semantic_available ?? false,
  };
}

export function visibleSearchSections(
  response?: SearchResponse,
): SearchSection[] {
  if (!response) return [];
  const normalized = normalizeSearchResponse(response);
  return [
    {
      key: "matches-window",
      heading: "Matches · Live",
      archive: false,
      near: false,
      items: normalized.matches.window,
    },
    {
      key: "matches-archive",
      heading: "Matches · Archive",
      archive: true,
      near: false,
      items: normalized.matches.archive,
    },
    {
      key: "near-window",
      heading: "Near matches · Live",
      archive: false,
      near: true,
      items: normalized.related.window,
    },
    {
      key: "near-archive",
      heading: "Near matches · Archive",
      archive: true,
      near: true,
      items: normalized.related.archive,
    },
  ].filter((section) => section.items.length > 0);
}

/** The longest query the empty state quotes whole (#147 D15). */
const QUOTED_QUERY_MAX = 40;

/** The empty state's heading: the query, cut at a word with "…" past 40
 * characters, and the Scope by its chip label (#147 D15). */
export function searchEmptyLabel(query: string, scopeLabel = ""): string {
  const chars = [...query];
  let quoted = query;
  if (chars.length > QUOTED_QUERY_MAX) {
    // The character after the 40th tells whether the 40th ends a word.
    const head = chars.slice(0, QUOTED_QUERY_MAX + 1).join("");
    const space = head.search(/\s\S*$/);
    quoted =
      space > 0
        ? `${head.slice(0, space).trimEnd()}…`
        : `${chars.slice(0, QUOTED_QUERY_MAX).join("")}…`;
  }
  return `Nothing found for “${quoted}”${scopeLabel ? ` in ${scopeLabel}` : ""}.`;
}

/** What the empty state says about how Search looked (#147 D15). */
export function searchEmptyHint(semantic: boolean): string {
  return semantic
    ? "Search looks for these words, and for Items close in meaning or picture. Try fewer words, or describe the topic."
    : "Meaning search is unavailable right now, so Search looked for these words only.";
}

export const SEARCH_FAILED = "Search didn't go through.";

/** What Search's polite live region says: nothing while an answer is on its
 * way, so each arrival is spoken, then the count, "Nothing found" or the
 * failure (#147 D13). */
export function searchAnnouncement(state: {
  loading: boolean;
  failed: boolean;
  response?: SearchResponse;
}): string {
  if (state.loading) return "";
  if (state.failed) return SEARCH_FAILED;
  if (!state.response) return "";
  const count = visibleSearchSections(state.response).reduce(
    (total, section) => total + section.items.length,
    0,
  );
  if (count === 0) return "Nothing found";
  return `${count} ${count === 1 ? "Item" : "Items"} found`;
}

export const SIMILAR_FAILED = "Couldn't load Similar Items.";

/** What Similar's polite live region says as an answer arrives: the count,
 * "Nothing found" or the failure, as Search's does (#147 D13). */
export function similarAnnouncement(state: {
  loading: boolean;
  failed: boolean;
  count: number;
}): string {
  if (state.loading) return "";
  if (state.failed) return SIMILAR_FAILED;
  if (state.count === 0) return "Nothing found";
  return `${state.count} Similar ${state.count === 1 ? "Item" : "Items"}`;
}

/** Why a Near Match or Similar Item is there, in the words a cell shows in
 * place of a score: the two channels' scores can't be compared (#147 D4). */
export function matchReason(source: Item["match_source"]): string {
  return source === "text"
    ? "meaning"
    : source === "image"
      ? "picture"
      : source === "both"
        ? "meaning · picture"
        : "";
}

export type ExcerptPart = { text: string; marked: boolean };

/** A Match's excerpt split into runs, with each of the query's words marked
 * wherever it occurs. Words match as Search matches them: by lower-cased
 * substring (#149). */
export function excerptMarks(excerpt: string, query: string): ExcerptPart[] {
  // Lower-cased one code unit at a time, so an index in `lower` is one in
  // `excerpt` even where a character lower-cases to more than one.
  const lower = [...excerpt]
    .map((char) => {
      const folded = char.toLowerCase();
      return folded.length === char.length ? folded : char;
    })
    .join("");
  const marked = new Array<boolean>(excerpt.length).fill(false);
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean))
    for (
      let at = lower.indexOf(word);
      at >= 0;
      at = lower.indexOf(word, at + 1)
    )
      marked.fill(true, at, at + word.length);
  const parts: ExcerptPart[] = [];
  for (let index = 0; index < excerpt.length; index++) {
    const last = parts.at(-1);
    if (last && last.marked === marked[index]) last.text += excerpt[index];
    else parts.push({ text: excerpt[index], marked: marked[index] });
  }
  return parts;
}
