import { createSignal, For, Show } from "solid-js";
import { feedName } from "../grid-display";
import type { Item } from "../types";

/** How many Sources the line names before "+N more" (#123). */
const SHOWN_SOURCES = 3;

/**
 * "Also covered by …" under a Story Member's byline: one name per other
 * Source, each opening that Member's reader. Past three Sources it names three
 * and "+N more", which names the rest in place (CODING_STANDARDS, #123).
 */
export function StorySources(props: {
  /** One Member per other Source, as `otherSources` gives them. */
  members: Item[];
  onOpen(item: Item): void;
}) {
  const [expanded, setExpanded] = createSignal(false);
  const shown = () =>
    expanded() ? props.members : props.members.slice(0, SHOWN_SOURCES);
  const hidden = () => props.members.length - shown().length;
  let line: HTMLParagraphElement | undefined;
  const expand = () => {
    setExpanded(true);
    // The pressed control is gone; keep focus on the line, at the first
    // Source it revealed.
    line
      ?.querySelectorAll<HTMLButtonElement>(".reader-source")
      [SHOWN_SOURCES]?.focus();
  };
  return (
    <p ref={line} class="reader-sources">
      {"Also covered by "}
      <For each={shown()}>
        {(member, index) => (
          <>
            <Show when={index() > 0}>{" · "}</Show>
            <button
              type="button"
              class="reader-source"
              onClick={() => props.onOpen(member)}
            >
              {feedName(member)}
            </button>
          </>
        )}
      </For>
      <Show when={hidden() > 0}>
        {" · "}
        <button type="button" class="reader-sources-more" onClick={expand}>
          +{hidden()} more
        </button>
      </Show>
    </p>
  );
}
