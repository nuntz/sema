// biome-ignore-all lint/a11y/useSemanticElements: The compact control contract uses button-based radio controls.
import { createUniqueId, For, Show } from "solid-js";
import { Icon } from "../components/Icon";
import { ITEM_WINDOWS, type ItemWindow } from "../item-view";
import type { Order } from "../types";
import { HeaderSheet } from "./HeaderSheet";

export function FilterSheet(props: {
  order: Order;
  feedScoped: boolean;
  window: ItemWindow;
  unreadOnly: boolean;
  counts: Partial<Record<ItemWindow, number>>;
  onOrder(order: Order): void;
  onWindow(window: ItemWindow): void;
  onUnreadOnly(next: boolean): void;
  mayAnimate(): boolean;
  onClose(): void;
}) {
  const lockID = createUniqueId();
  const orders: { value: Order; label: string }[] = [
    { value: "interest", label: "Front Page" },
    { value: "chrono", label: "Latest" },
  ];
  return (
    <HeaderSheet
      class="filter-sheet"
      label="Filter"
      title="Filter"
      closeLabel="Close filter"
      mayAnimate={props.mayAnimate}
      onClose={props.onClose}
    >
      <p class="filter-section-label">Order</p>
      <div
        role="radiogroup"
        aria-label="Item order"
        aria-describedby={props.feedScoped ? lockID : undefined}
      >
        <For each={orders}>
          {(option) => (
            <button
              class="filter-date filter-order"
              type="button"
              role="radio"
              aria-label={option.label}
              aria-checked={props.order === option.value}
              disabled={props.feedScoped && option.value === "interest"}
              onClick={() => {
                props.onOrder(option.value);
                props.onClose();
              }}
            >
              <Icon name="check" size={18} />
              <span>{option.label}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={props.feedScoped}>
        <p class="scope-order-lock" id={lockID}>
          <Icon name="lock" size={14} />
          <span>
            Newest first while scoped to a Feed. Show all feeds to use the Front
            Page.
          </span>
        </p>
      </Show>
      <p class="filter-section-label">Dates</p>
      <div role="radiogroup" aria-label="Items shown">
        <For each={ITEM_WINDOWS}>
          {(option) => (
            <button
              class="filter-date"
              type="button"
              role="radio"
              aria-label={option.label}
              aria-checked={props.window === option.value}
              onClick={() => {
                props.onWindow(option.value);
                props.onClose();
              }}
            >
              <Icon name="check" size={18} />
              <span>{option.label}</span>
              <span class="scope-count">
                {props.counts[option.value]?.toLocaleString("en-US")}
              </span>
            </button>
          )}
        </For>
      </div>
      <p class="filter-section-label">Reading status</p>
      <button
        class="filter-unread"
        type="button"
        role="switch"
        aria-label="Unread only"
        aria-checked={props.unreadOnly}
        onClick={() => props.onUnreadOnly(!props.unreadOnly)}
      >
        <span>
          Unread only<small>Combines with any date</small>
        </span>
        <i class="filter-switch" aria-hidden="true" />
      </button>
    </HeaderSheet>
  );
}
