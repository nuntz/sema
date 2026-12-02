import type { Item, SearchResponse } from "./types";

export const SEARCH_DEBOUNCE_MS = 300;

export type SearchSection = {
  key: string;
  label: string;
  suffix: string;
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
      label: "Matches",
      suffix: "This week",
      archive: false,
      near: false,
      items: normalized.matches.window,
    },
    {
      key: "matches-archive",
      label: "Matches",
      suffix: "Archive",
      archive: true,
      near: false,
      items: normalized.matches.archive,
    },
    {
      key: "related-window",
      label: "Related",
      suffix: "This week",
      archive: false,
      near: true,
      items: normalized.related.window,
    },
    {
      key: "related-archive",
      label: "Related",
      suffix: "Archive",
      archive: true,
      near: true,
      items: normalized.related.archive,
    },
  ].filter((section) => section.items.length > 0);
}

export function searchEmptyLabel(query: string, scopeLabel = ""): string {
  return `No matches for “${query}”${scopeLabel ? ` in ${scopeLabel}` : ""}.`;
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
