import { Show } from "solid-js";
import { gridSourceName, headlineText } from "../grid-display";
import type { Item } from "../types";
import { SourceBadge } from "./SourceBadge";

export function RelatedCoverage(props: {
  repeats: boolean;
  item: Item;
  age: string;
}) {
  return (
    <>
      <SourceBadge
        connector={props.item.connector}
        imageURL={props.item.favicon_url}
        title={props.item.feed_title}
        size={16}
      />
      <span class="story-related-copy">
        <Show
          when={props.repeats}
          fallback={
            <>
              <span class="story-related-source">
                {gridSourceName(props.item)} · {props.age}
              </span>
              <span class="story-related-title" dir="auto">
                {headlineText(props.item.title)}
              </span>
            </>
          }
        >
          <span class="story-related-source">
            Also covered by <b>{gridSourceName(props.item)}</b> · {props.age}
          </span>
        </Show>
      </span>
    </>
  );
}
