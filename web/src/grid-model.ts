import { feedbackEligibility } from "./feedback";
import type { ItemWindow } from "./item-view";
import {
  endMarkActionEnabled,
  gridReadStateContext,
  type ReadStateContext,
  readVisualState,
} from "./layout/read-state";
import type { ScopeCellModel } from "./scope-cell";
import type { FrontPageEntry, GridScope, Item, Order, Story } from "./types";
export interface GridData {
  scopeCell?: ScopeCellModel;
  scope?: GridScope;
  scopeTitle?: string;
  itemWindow?: ItemWindow;
  clearedCount?: number;
  items: Item[];
  entries: FrontPageEntry[];
  stories?: Story[];
  expandedStoryIDs?: ReadonlySet<string>;
  /** The expanded Story whose shelf shows every Headline, past its cap (#241). */
  revealedStoryID?: string;
  hasMore: boolean;
  archive: boolean;
  unreadOnly: boolean;
  order: Order;
}
export function gridCell(item: Item, context: ReadStateContext) {
  const archive = context === "archive";
  return {
    item,
    archive: archive || item.archived === true,
    ...feedbackEligibility(item, archive),
    ...readVisualState(context, item.read),
  };
}

export function createGridModel(data: GridData) {
  const readContext = gridReadStateContext(data.archive, data.unreadOnly);
  const cell = (item: Item) => gridCell(item, readContext);
  const members = new Map<string, Item>();
  for (const item of data.items) members.set(item.item_id, item);
  for (const story of data.stories ?? [])
    for (const item of story.items) members.set(item.item_id, item);
  let unreadCount = 0;
  for (const item of members.values()) if (!item.read) unreadCount++;
  const canFinish =
    endMarkActionEnabled(readContext) && data.entries.length > 0;
  return { ...data, readContext, cell, members, unreadCount, canFinish };
}
export type GridModel = ReturnType<typeof createGridModel>;
export interface GridActions {
  onClearScope(): void;
  onShowAll(): void;
  onShowRead(): void;
  onOpenArchive(): void;
  onSelectView(view: "today" | "yesterday"): void;
  onFocus(id: string): void;
  onOpen(item: Item): void;
  /** Flips the Peek into this Item's reader, which takes the Peek's place. */
  onFlip(item: Item): void;
  /** Peeks a Video Item on the shared stage, Expanding it if it is Docked.
   * A new Peek grows from `origin`, its cell's image, for a pointer (#135). */
  onVideoPeek?(item: Item, origin: HTMLElement | undefined): void;
  onOpenStoryLead(story: Story): void;
  onExternalOpen(item: Item): void;
  onDiscussion(item: Item): void;
  onSignal(item: Item, value: -1 | 0 | 1): void;
  onHeart(item: Item): void;
  onToggleRead(item: Item): void;
  onToggleStoryRead(story: Story): void;
  onCopy(item: Item): void;
  onSend?(item: Item): void;
  onOriginal(item: Item): void;
  onSimilar(item: Item): void;
  onApplyFeed(item: Item): void;
  onMarkBelow(item: Item): void;
  onMarkStoryBelow(storyID: string): void;
  onExpandStory(storyID: string): void;
  onRevealShelf(storyID: string): void;
  onToggleOrder(): void;
  onUndo(): void;
  /** Says what came of a grid action, such as a Peek with no images to show. */
  onToast(kind: "success" | "info" | "error", message: string): void;
}
