import { cursorID } from "../cursor";
import type { FrontPageEntry, Item, Story } from "../types";

export interface LayoutCell {
  item: Item;
  story?: Story;
  width: number;
  left: number;
  effectiveSize: "S" | "M" | "L";
  height?: number;
  offsetY?: number;
  span?: 2;
  tall?: true;
  mobileStoryCard?: true;
  headlineHeight?: number;
  headlineItemCount?: number;
  headlineRemaining?: number;
  headlineExpanded?: true;
}

/**
 * The full-width strip under a desktop row that holds the Headlines its expanded
 * Story's cell doesn't show (#241). It is part of its row, `row.height`
 * included, so a row isn't passed or paged over until its shelf is.
 */
export interface LayoutShelf {
  storyID: string;
  /** From the row's top. */
  top: number;
  height: number;
  width: number;
  columns: number;
  /** The index, among the Story's Members, of the first Headline it holds. */
  first: number;
  /** The Headlines it shows, and those behind its "+N more". */
  shown: number;
  hidden: number;
  /** Ends on its own "Show less", the cell's being out of view from there. */
  closes: boolean;
}

export interface LayoutRow {
  cells: LayoutCell[];
  height: number;
  top: number;
  gap: number;
  kind: "span" | "tall" | "hero" | "pair" | "standard" | "compact";
  shelf?: LayoutShelf;
}

export interface JustifyOptions {
  /** Phone rows; Grid takes it from `gridFrame`. */
  phone?: boolean;
  completeSegment?: boolean;
  /** The expanded Stories: any number on a phone, one on desktop. */
  expandedStoryIDs?: ReadonlySet<string>;
  /** The expanded Story whose shelf shows every Headline, past its cap. */
  revealedStoryID?: string;
  storyLeadHeights?: ReadonlyMap<string, number>;
  storyHeadlineHeights?: ReadonlyMap<string, number>;
  storyCardMinHeight?: number;
  /** The height the desktop grid shows at once. */
  viewportHeight?: number;
}

interface LayoutItem extends Item {
  layoutStory?: Story;
  layoutHeadlineMode?: "collapsed" | "expanded";
}

/**
 * Where a phone ends for the grid: a grid narrower than this lays out a
 * phone. The grid's phone CSS keys on the class Grid sets from `phone`, never
 * on a media query, so markup and CSS switch together. The viewport's phone
 * edge (`phoneViewportMaxWidth`) is separate.
 */
export const phoneGridMaxWidth = 724;
/** Each side's gutter between the grid's edge and its rows. */
const phoneGutter = 12;
const desktopGutter = 16;

export interface GridFrame {
  phone: boolean;
  contentWidth: number;
}

/** A grid of this width: whether it is a phone, and the width rows fill. */
export function gridFrame(gridWidth: number): GridFrame {
  const phone = gridWidth < phoneGridMaxWidth;
  const gutter = phone ? phoneGutter : desktopGutter;
  return { phone, contentWidth: Math.max(0, gridWidth - 2 * gutter) };
}

const desktopGap = 10;
const mobileGap = 8;
const standardHeight = 172;
const spanHeight = 354;
const tallHeight = 288;
const compactHeight = 132;
const spanAspectMax = 1.2;
const spanCompanionCount = 5;
const tallCompanionCount = 3;
const mosaicMinimumCompanions = 3;
const sizeFactor = { S: 0.8, M: 1.05, L: 1.6 } as const;
const tallLargeFactor = 1.75;
/** Vertical inset between the scroller's top edge and the first row. */
export const gridCanvasPadding = 14;
export const storyHeadlineHeight = 52;
export const storyMoreHeight = 33;
export const storyCardBorderHeight = 3;
/** A phone Headline strip; styles.css draws it as --story-strip-h. */
export const mobileStoryHeadlineHeight = 52;
export const mobileStoryMoreHeight = 44;
/** A phone Story's Lead; its Headline strips and more row sit below it. */
export const mobileStoryLeadHeight = 200;
/** A phone Story card's top and bottom border lines. */
export const mobileStoryCardBorderHeight = 2;
const storyLeadMinimumHeight = 120;
/** A shelf's Headline strip, whether a title or "Also covered by". */
export const shelfHeadlineHeight = 72;
/** What a shelf's outline adds: its hairlines lie inside its strips, and the
 * last line's falls under the outline. */
const shelfOutlineHeight = 1;
const shelfColumnMinWidth = 300;
const shelfMaxColumns = 5;
const shelfMaxLines = 8;
const shelfCappedLines = 6;
const mobileLargeHeight = 168;
const mobileMediumHeight = 150;
const mobileSmallHeight = 124;

function storyFor(item: Item): Story | undefined {
  return (item as LayoutItem).layoutStory;
}

function toLayoutItems(
  entries: Array<Item | FrontPageEntry>,
  options: JustifyOptions,
): LayoutItem[] {
  return entries.flatMap((entry) => {
    if (!("kind" in entry)) return [entry];
    if (entry.kind === "item") return [entry.item];
    const lead = entry.story.items[0];
    if (!lead) return [];
    const expanded =
      entry.story.size === "L" &&
      options.expandedStoryIDs?.has(entry.story.story_id);
    return [
      {
        ...lead,
        score: entry.story.order_key,
        size: entry.story.size,
        layoutStory: entry.story,
        layoutHeadlineMode: expanded
          ? "expanded"
          : entry.story.size === "L"
            ? "collapsed"
            : undefined,
      },
    ];
  });
}

function aspect(item: Item): number {
  if (!item.media_w || !item.media_h) return 1.4;
  return Math.max(0.75, Math.min(2.1, item.media_w / item.media_h));
}

export function spanEligible(item: Item): boolean {
  return (
    item.size === "L" &&
    Boolean(item.media_url) &&
    Boolean(item.media_w && item.media_h) &&
    (item.media_w ?? 0) / (item.media_h ?? 1) <= spanAspectMax
  );
}

const largeRunAnchors = [
  [0.75, 0.9],
  [1, 1],
  [1.5, 1.2],
  [16 / 9, 1.5],
  [2, 1.6],
] as const;

export function largeRunWeight(item: Item): number {
  if (!item.media_url || !item.media_w || !item.media_h) return 1;
  const ratio = clamp(item.media_w / item.media_h, 0.75, 2);
  for (let index = 1; index < largeRunAnchors.length; index++) {
    const [rightAspect, rightWeight] = largeRunAnchors[index];
    if (ratio > rightAspect) continue;
    const [leftAspect, leftWeight] = largeRunAnchors[index - 1];
    const progress = (ratio - leftAspect) / (rightAspect - leftAspect);
    return leftWeight + (rightWeight - leftWeight) * progress;
  }
  return 1.6;
}

function naturalWidth(
  item: Item,
  baseUnit: number,
  largeFactor: number = sizeFactor.L,
): number {
  const factor = item.size === "L" ? largeFactor : sizeFactor[item.size];
  return baseUnit * factor * Math.sqrt(aspect(item));
}

function topAfter(rows: LayoutRow[], gap: number): number {
  const last = rows.at(-1);
  return last ? last.top + last.height + gap : 0;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function cellsWithWidths(
  items: Item[],
  widths: number[],
  startLeft: number,
  offsetY: number,
  height: number,
  gap: number,
): LayoutCell[] {
  let left = startLeft;
  return items.map((item, index) => {
    const width = widths[index] ?? 0;
    const cell: LayoutCell = {
      item,
      story: storyFor(item),
      width,
      left,
      effectiveSize: item.size,
      height,
      offsetY,
    };
    left += width + gap;
    return cell;
  });
}

function weightedLineCells(
  items: Item[],
  weights: number[],
  availableWidth: number,
  height: number,
  gap: number,
): LayoutCell[] {
  const contentWidth = availableWidth - gap * Math.max(0, items.length - 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const widths = weights.map((weight) => (contentWidth * weight) / total);
  const usedBeforeLast = widths
    .slice(0, -1)
    .reduce((sum, width) => sum + width, 0);
  widths[widths.length - 1] = contentWidth - usedBeforeLast;
  return cellsWithWidths(items, widths, 0, 0, height, gap);
}

function justifiedLineCells(
  items: Item[],
  availableWidth: number,
  startLeft: number,
  offsetY: number,
  height: number,
  gap: number,
  baseUnit: number,
  largeFactor: number = sizeFactor.L,
): LayoutCell[] {
  if (items.length === 0) return [];
  const natural = items.map((item) =>
    naturalWidth(item, baseUnit, largeFactor),
  );
  const contentWidth = availableWidth - gap * Math.max(0, items.length - 1);
  const scale = contentWidth / natural.reduce((sum, width) => sum + width, 0);
  const widths = natural.map((width) => width * scale);
  const usedBeforeLast = widths
    .slice(0, -1)
    .reduce((sum, width) => sum + width, 0);
  widths[widths.length - 1] = contentWidth - usedBeforeLast;
  return cellsWithWidths(items, widths, startLeft, offsetY, height, gap);
}

function naturalLineCells(
  items: Item[],
  availableWidth: number,
  startLeft: number,
  offsetY: number,
  height: number,
  gap: number,
  baseUnit: number,
  largeFactor: number = sizeFactor.L,
): LayoutCell[] {
  if (items.length === 0) return [];
  const natural = items.map((item) =>
    naturalWidth(item, baseUnit, largeFactor),
  );
  const contentWidth = availableWidth - gap * Math.max(0, items.length - 1);
  const naturalTotal = natural.reduce((sum, width) => sum + width, 0);
  const scale = Math.min(1, contentWidth / naturalTotal);
  return cellsWithWidths(
    items,
    natural.map((width) => width * scale),
    startLeft,
    offsetY,
    height,
    gap,
  );
}

function followingCompanions(
  items: Item[],
  start: number,
  limit: number,
): Item[] {
  const companions: Item[] = [];
  for (
    let index = start;
    index < items.length && companions.length < limit;
    index++
  ) {
    if (items[index].size === "L") break;
    companions.push(items[index]);
  }
  return companions;
}

function companionCountBeforeLarge(items: Item[], start: number): number {
  let count = 0;
  for (let index = start; index < items.length; index++) {
    if (items[index].size === "L") break;
    count++;
  }
  return count;
}

function stableDesktopLargeRunLength(items: Item[]): number {
  let index = 0;
  let previousPair = false;
  while (items.length - index >= 5) {
    const remaining = items.length - index;
    const pair =
      !previousPair &&
      spanEligible(items[index]) &&
      spanEligible(items[index + 1]);
    if (pair) {
      previousPair = true;
      index += 2;
    } else {
      previousPair = false;
      index += Math.min(3, remaining);
    }
  }
  return index;
}

function desktopSpanBand(
  hero: Item,
  companions: Item[],
  containerWidth: number,
  heroRight: boolean,
  top: number,
  naturalCompanions: boolean,
): LayoutRow {
  const subHeight = (spanHeight - desktopGap) / 2;
  const heroWidth = ((containerWidth - desktopGap) * 1.1) / (1.1 + 2.5);
  const columnWidth = containerWidth - desktopGap - heroWidth;
  const heroLeft = heroRight ? columnWidth + desktopGap : 0;
  const columnLeft = heroRight ? 0 : heroWidth + desktopGap;
  const split = Math.min(3, Math.ceil(companions.length / 2));
  const baseUnit = clamp(containerWidth / 8, 92, 150);
  const line = naturalCompanions ? naturalLineCells : justifiedLineCells;
  const cells: LayoutCell[] = [
    {
      item: hero,
      story: storyFor(hero),
      width: heroWidth,
      left: heroLeft,
      effectiveSize: "L",
      height: spanHeight,
      offsetY: 0,
      span: 2,
    },
    ...line(
      companions.slice(0, split),
      columnWidth,
      columnLeft,
      0,
      subHeight,
      desktopGap,
      baseUnit,
    ),
    ...line(
      companions.slice(split),
      columnWidth,
      columnLeft,
      subHeight + desktopGap,
      subHeight,
      desktopGap,
      baseUnit,
    ),
  ];
  return {
    cells,
    height: spanHeight,
    top,
    gap: desktopGap,
    kind: "span",
  };
}

function desktopTallBand(
  items: Item[],
  heroIndex: number,
  containerWidth: number,
  top: number,
  natural: boolean,
): LayoutRow {
  const baseUnit = clamp(containerWidth / 8, 92, 150);
  const line = natural ? naturalLineCells : justifiedLineCells;
  const cells = line(
    items,
    containerWidth,
    0,
    0,
    tallHeight,
    desktopGap,
    baseUnit,
    tallLargeFactor,
  );
  const hero = cells[heroIndex];
  if (hero) hero.tall = true;
  return {
    cells,
    height: tallHeight,
    top,
    gap: desktopGap,
    kind: "tall",
  };
}

function desktopLargeBand(
  items: Item[],
  containerWidth: number,
  top: number,
  pair: boolean,
): LayoutRow {
  const height = pair ? spanHeight : tallHeight;
  return {
    cells: weightedLineCells(
      items,
      pair ? items.map(() => 1) : items.map(largeRunWeight),
      containerWidth,
      height,
      desktopGap,
    ),
    height,
    top,
    gap: desktopGap,
    kind: pair ? "pair" : "hero",
  };
}

function appendDesktopLargeRun(
  rows: LayoutRow[],
  items: Item[],
  containerWidth: number,
): void {
  let index = 0;
  let previousPair = false;
  while (index < items.length) {
    const remaining = items.length - index;
    const pair =
      remaining >= 2 &&
      remaining !== 3 &&
      !previousPair &&
      spanEligible(items[index]) &&
      spanEligible(items[index + 1]);
    if (pair) {
      rows.push(
        desktopLargeBand(
          items.slice(index, index + 2),
          containerWidth,
          topAfter(rows, desktopGap),
          true,
        ),
      );
      previousPair = true;
      index += 2;
      continue;
    }

    const count = remaining === 4 ? 2 : Math.min(3, remaining);
    rows.push(
      desktopLargeBand(
        items.slice(index, index + count),
        containerWidth,
        topAfter(rows, desktopGap),
        false,
      ),
    );
    previousPair = false;
    index += count;
  }
}

function regularGroups(items: Item[], followedByLarge: boolean) {
  const groups: Item[][] = [];
  let index = 0;
  while (index < items.length) {
    const remaining = items.length - index;
    const nextSix = items.slice(index, index + 6);
    const groupSize =
      nextSix.length === 6 && nextSix.every((item) => item.size === "S")
        ? 6
        : Math.min(5, remaining);
    groups.push(items.slice(index, index + groupSize));
    index += groupSize;
  }

  let stragglers: Item[] = [];
  const tail = groups.at(-1);
  if (followedByLarge && tail && tail.length <= 2) {
    stragglers = tail;
    groups.pop();
  }
  return { groups, stragglers };
}

function stableRegularGroupCount(items: Item[]): number {
  let index = 0;
  while (index < items.length) {
    const remaining = items.length - index;
    const nextSix = items.slice(index, index + 6);
    if (nextSix.length === 6) {
      index += nextSix.every((item) => item.size === "S") ? 6 : 5;
      continue;
    }
    if (
      remaining >= 5 &&
      nextSix.slice(0, 5).some((item) => item.size === "M")
    ) {
      index += 5;
      continue;
    }
    break;
  }
  return index;
}

function appendDesktopRegularRows(
  rows: LayoutRow[],
  groups: Item[][],
  containerWidth: number,
  finalRun: boolean,
): void {
  const baseUnit = clamp(containerWidth / 8, 92, 150);
  groups.forEach((group, index) => {
    const final = finalRun && index === groups.length - 1;
    const compact =
      group.length >= 5 && group.every((item) => item.size === "S");
    let cells: LayoutCell[];
    let height: number;
    if (compact) {
      const cellWidth =
        (containerWidth - desktopGap * Math.max(0, group.length - 1)) /
        group.length;
      cells = cellsWithWidths(
        group,
        group.map(() => cellWidth),
        0,
        0,
        compactHeight,
        desktopGap,
      );
      height = compactHeight;
    } else {
      const line = final ? naturalLineCells : justifiedLineCells;
      const rowHeight = final
        ? (rows.at(-1)?.height ?? standardHeight)
        : standardHeight;
      cells = line(
        group,
        containerWidth,
        0,
        0,
        rowHeight,
        desktopGap,
        baseUnit,
      );
      height = rowHeight;
    }
    rows.push({
      cells,
      height,
      top: topAfter(rows, desktopGap),
      gap: desktopGap,
      kind: compact ? "compact" : "standard",
    });
  });
}

function appendAbsorbedTallBand(
  rows: LayoutRow[],
  items: Item[],
  largeIndex: number,
  leading: Item[],
  containerWidth: number,
  finalFeed: boolean,
): number {
  const large = items[largeIndex];
  const following = followingCompanions(
    items,
    largeIndex + 1,
    tallCompanionCount - leading.length,
  );
  const nextIndex = largeIndex + 1 + following.length;
  rows.push(
    desktopTallBand(
      [...leading, large, ...following],
      leading.length,
      containerWidth,
      topAfter(rows, desktopGap),
      finalFeed && nextIndex === items.length,
    ),
  );
  return nextIndex;
}

export function justify(
  entries: Array<Item | FrontPageEntry>,
  containerWidth: number,
  hasMore = false,
  options: JustifyOptions = {},
): LayoutRow[] {
  if (containerWidth <= 0 || entries.length === 0) return [];
  const items = toLayoutItems(entries, options);
  const paginationOpen = hasMore && !options.completeSegment;
  const finalFeed = !hasMore;
  if (options.phone)
    return layoutStoryHeadlines(
      mobileRows(items, containerWidth, paginationOpen),
      containerWidth,
      options,
    );

  const rows: LayoutRow[] = [];
  let spanIndex = 0;
  for (let index = 0; index < items.length; ) {
    const item = items[index];
    if (item.size === "L") {
      let runEnd = index + 1;
      while (runEnd < items.length && items[runEnd].size === "L") runEnd++;
      const runLength = runEnd - index;
      const boundaryCompanions = companionCountBeforeLarge(items, runEnd);
      const companionEnd = runEnd + boundaryCompanions;
      const openLargeRun = paginationOpen && runEnd === items.length;
      const openCompanionRun =
        paginationOpen &&
        runEnd < items.length &&
        companionEnd === items.length;
      if (
        openLargeRun ||
        (runLength >= 3 && openCompanionRun && boundaryCompanions < 3)
      ) {
        // Reserve the boundary L because a later page can either extend its
        // run or turn it into the hero of a mosaic. Only complete leading
        // large bands are safe to paint.
        const stableLength = stableDesktopLargeRunLength(
          items.slice(index, Math.max(index, runEnd - 1)),
        );
        if (stableLength > 0)
          appendDesktopLargeRun(
            rows,
            items.slice(index, index + stableLength),
            containerWidth,
          );
        break;
      }
      const mosaicTransition =
        runLength >= 3 && boundaryCompanions >= mosaicMinimumCompanions;
      if (runLength >= 2) {
        const largeRunEnd = mosaicTransition ? runEnd - 1 : runEnd;
        appendDesktopLargeRun(
          rows,
          items.slice(index, largeRunEnd),
          containerWidth,
        );
        index = largeRunEnd;
        continue;
      }

      const companions = followingCompanions(
        items,
        index + 1,
        spanCompanionCount,
      );
      const opensMosaic = boundaryCompanions >= mosaicMinimumCompanions;
      const finalBand =
        finalFeed && index + 1 + boundaryCompanions === items.length;
      const adjacentSpan = rows.at(-1)?.kind === "span";
      const openBand = paginationOpen && companionEnd === items.length;
      const requiredCompanions =
        spanEligible(item) && !adjacentSpan
          ? spanCompanionCount
          : tallCompanionCount;
      if (openBand && boundaryCompanions < requiredCompanions) break;
      const opensSpan =
        spanEligible(item) &&
        !adjacentSpan &&
        ((opensMosaic && companions.length >= spanCompanionCount) ||
          (finalBand && companions.length > 0));
      if (opensSpan) {
        const nextIndex = index + 1 + companions.length;
        const short = companions.length < spanCompanionCount;
        rows.push(
          desktopSpanBand(
            item,
            companions,
            containerWidth,
            spanIndex % 2 === 1,
            topAfter(rows, desktopGap),
            short || (finalFeed && nextIndex === items.length),
          ),
        );
        spanIndex++;
        index = nextIndex;
        continue;
      }

      const tallCompanions = followingCompanions(
        items,
        index + 1,
        tallCompanionCount,
      );
      const nextIndex = index + 1 + tallCompanions.length;
      rows.push(
        desktopTallBand(
          [item, ...tallCompanions],
          0,
          containerWidth,
          topAfter(rows, desktopGap),
          tallCompanions.length === 0 ||
            (finalFeed && nextIndex === items.length),
        ),
      );
      index = nextIndex;
      continue;
    }

    let end = index;
    while (end < items.length && items[end].size !== "L") end++;
    const followedByLarge = end < items.length;
    const regularRun = items.slice(index, end);
    const stableCount =
      paginationOpen && !followedByLarge
        ? stableRegularGroupCount(regularRun)
        : regularRun.length;
    const { groups, stragglers } = regularGroups(
      regularRun.slice(0, stableCount),
      followedByLarge,
    );
    appendDesktopRegularRows(
      rows,
      groups,
      containerWidth,
      finalFeed && !followedByLarge,
    );
    if (stragglers.length > 0 && followedByLarge) {
      const followingCapacity = tallCompanionCount - stragglers.length;
      const following = followingCompanions(items, end + 1, followingCapacity);
      const nextIndex = end + 1 + following.length;
      if (
        paginationOpen &&
        nextIndex === items.length &&
        following.length < followingCapacity
      )
        break;
      index = appendAbsorbedTallBand(
        rows,
        items,
        end,
        stragglers,
        containerWidth,
        finalFeed,
      );
      continue;
    }
    if (stableCount < regularRun.length) break;
    index = end;
  }
  return layoutStoryHeadlines(rows, containerWidth, options);
}

/**
 * Phone rows rank by Size: an L Item or Story takes a full-width row, and M
 * and S Items sit two-up in equal widths, shorter when both are S. A lone M
 * or S keeps half width, and is held back while another page could pair it.
 */
function mobileRows(
  items: Item[],
  containerWidth: number,
  paginationOpen: boolean,
): LayoutRow[] {
  const rows: LayoutRow[] = [];
  const push = (cells: LayoutCell[], height: number, kind: LayoutRow["kind"]) =>
    rows.push({
      cells,
      height,
      top: topAfter(rows, mobileGap),
      gap: mobileGap,
      kind,
    });
  for (let index = 0; index < items.length; ) {
    const item = items[index];
    if (item.size === "L") {
      const story = storyFor(item);
      const height = story ? mobileStoryLeadHeight : mobileLargeHeight;
      const cells = cellsWithWidths(
        [item],
        [containerWidth],
        0,
        0,
        height,
        mobileGap,
      );
      cells[0].tall = true;
      if (story) cells[0].mobileStoryCard = true;
      push(cells, height, "tall");
      index++;
      continue;
    }

    const next = items[index + 1];
    const pair = next && next.size !== "L" ? [item, next] : [item];
    if (pair.length === 1 && paginationOpen && !next) break;
    const height = pair.some((cell) => cell.size === "M")
      ? mobileMediumHeight
      : mobileSmallHeight;
    push(
      cellsWithWidths(
        pair,
        pair.map(() => (containerWidth - mobileGap) / 2),
        0,
        0,
        height,
        mobileGap,
      ),
      height,
      "standard",
    );
    index += pair.length;
  }
  return rows;
}

function horizontalOverlap(left: LayoutCell, right: LayoutCell): boolean {
  return (
    left.left < right.left + right.width && right.left < left.left + left.width
  );
}

/**
 * A Story's measured height, or undefined when none was taken. A cell
 * measured after it detached reads NaN; treat it as never taken, since one
 * NaN row height hides every row (#58).
 */
export function measuredHeight(
  heights: ReadonlyMap<string, number> | undefined,
  id: string,
): number | undefined {
  const height = heights?.get(id);
  return height !== undefined && Number.isFinite(height) ? height : undefined;
}

/**
 * How a shelf of `count` Headlines lays out: columns follow the content width,
 * and a short list takes fewer, wider ones. Past eight lines it shows six,
 * whose last place is its "+N more". Revealing the rest keeps the columns, so
 * nothing already shown moves.
 */
export function shelfShape(
  count: number,
  contentWidth: number,
  revealed = false,
): { columns: number; lines: number; shown: number } {
  const maxColumns = clamp(
    Math.floor(contentWidth / shelfColumnMinWidth),
    1,
    shelfMaxColumns,
  );
  const lines = Math.ceil(count / maxColumns);
  if (lines > shelfMaxLines && !revealed)
    return {
      columns: maxColumns,
      lines: shelfCappedLines,
      shown: shelfCappedLines * maxColumns - 1,
    };
  return { columns: Math.ceil(count / lines), lines, shown: count };
}

/** The shelf under a row of `rowHeight` whose expanded Story leaves Headlines out. */
function shelfUnder(
  cells: LayoutCell[],
  rowHeight: number,
  gap: number,
  contentWidth: number,
  {
    revealedStoryID,
    viewportHeight = Number.POSITIVE_INFINITY,
  }: JustifyOptions,
): LayoutShelf | undefined {
  const cell = cells.find(
    (candidate) =>
      (candidate.item as LayoutItem).layoutHeadlineMode === "expanded" &&
      (candidate.headlineRemaining ?? 0) > 0,
  );
  if (!cell?.story) return undefined;
  cell.headlineExpanded = true;
  const storyID = cell.story.story_id;
  const count = cell.headlineRemaining ?? 0;
  const { columns, lines, shown } = shelfShape(
    count,
    contentWidth,
    storyID === revealedStoryID,
  );
  const height = lines * shelfHeadlineHeight + shelfOutlineHeight;
  // Its end and the cell's "Show less" don't fit the grid together.
  const closes = storyMoreHeight + gap + height > viewportHeight;
  return {
    storyID,
    top: rowHeight + gap,
    height: height + (closes ? storyMoreHeight : 0),
    width: contentWidth,
    columns,
    first: 1 + (cell.headlineItemCount ?? 0),
    shown,
    hidden: count - shown,
    closes,
  };
}

/** The cell of the Story whose shelf lies under `row`. */
export function shelfCell(row: LayoutRow): LayoutCell | undefined {
  const { shelf } = row;
  return (
    shelf && row.cells.find((cell) => cell.story?.story_id === shelf.storyID)
  );
}

/** The Headlines `shelf` shows, of its Story's Members. */
export function shelfHeadlines(shelf: LayoutShelf, items: Item[]): Item[] {
  return items.slice(shelf.first, shelf.first + shelf.shown);
}

/**
 * The Headlines of the L Stories in `rows` that neither their cell nor a shelf
 * shows, so the grid has no place for the Cursor on them.
 */
export function unshownHeadlines(rows: LayoutRow[]): Set<string> {
  const unshown = new Set<string>();
  for (const { cells, shelf } of rows)
    for (const { story, headlineItemCount } of cells) {
      if (story?.size !== "L") continue;
      const shown =
        1 +
        (headlineItemCount ?? 0) +
        (shelf?.storyID === story.story_id ? shelf.shown : 0);
      for (const item of story.items.slice(shown)) unshown.add(item.item_id);
    }
  return unshown;
}

function layoutStoryHeadlines(
  rows: LayoutRow[],
  contentWidth: number,
  options: JustifyOptions,
): LayoutRow[] {
  const {
    phone: mobile = false,
    storyLeadHeights: leadHeights,
    storyHeadlineHeights: headlineHeights,
    storyCardMinHeight: minimumCardHeight = 0,
  } = options;
  let top = 0;
  return rows.map((row) => {
    const cells = row.cells.map((cell) => ({ ...cell }));
    for (const cell of cells) {
      const story = cell.story;
      if (!story) continue;
      const mode = (cell.item as LayoutItem).layoutHeadlineMode;
      if (!mode) continue;
      const headlineCount = Math.max(0, story.items.length - 1);
      if (mobile) {
        // A phone Story is its Lead plus a 52px strip per shown Headline: the
        // first one collapsed, every one expanded, then a more or less row.
        const expanded = mode === "expanded";
        const shown = expanded ? headlineCount : Math.min(1, headlineCount);
        cell.headlineItemCount = shown;
        cell.headlineRemaining = headlineCount - shown;
        cell.headlineHeight =
          shown * mobileStoryHeadlineHeight +
          (expanded || shown < headlineCount ? mobileStoryMoreHeight : 0);
        if (expanded) cell.headlineExpanded = true;
        cell.height = (cell.height ?? row.height) + cell.headlineHeight;
        continue;
      }
      const heights = story.items
        .slice(1)
        .map(
          (item) =>
            measuredHeight(headlineHeights, item.item_id) ??
            storyHeadlineHeight,
        );
      const allHeadlineHeight = heights.reduce(
        (sum, height) => sum + height,
        0,
      );
      const baseHeight = cell.height ?? row.height;
      const leadMinimumHeight = Math.max(
        storyLeadMinimumHeight,
        measuredHeight(leadHeights, story.story_id) ?? 0,
      );
      // An expanded Story's cell shows what it shows collapsed; the rest go to the
      // shelf under its row (#241).
      // Taller related-coverage rows must retain at least one actionable
      // headline. Grow the card instead of replacing its entire footer with +1.
      const availableHeight = Math.max(
        baseHeight - leadMinimumHeight - storyCardBorderHeight,
        headlineHeights
          ? (heights[0] ?? 0) + (headlineCount > 1 ? storyMoreHeight : 0)
          : 0,
      );
      let shown = headlineCount;
      let shownHeight = allHeadlineHeight;
      if (allHeadlineHeight > availableHeight) {
        shown = 0;
        shownHeight = 0;
        for (const height of heights) {
          if (shownHeight + height + storyMoreHeight > availableHeight) break;
          shownHeight += height;
          shown++;
        }
      }
      const footerHeight = shown < headlineCount ? storyMoreHeight : 0;
      // A lone Headline left over takes the footer's place, and the cell grows
      // by the difference, so its Lead keeps its height.
      const lone = shown === headlineCount - 1;
      const loneGrowth = lone ? heights[shown] - footerHeight : 0;
      if (lone) shown = headlineCount;
      cell.headlineHeight = shownHeight + footerHeight + loneGrowth;
      cell.headlineItemCount = shown;
      cell.headlineRemaining = headlineCount - shown;

      // Desktop borders surround both the lead and the related-headline strip.
      const neededHeight = Math.max(
        minimumCardHeight,
        leadMinimumHeight + shownHeight + footerHeight + storyCardBorderHeight,
      );
      const growth = Math.max(0, neededHeight - baseHeight) + loneGrowth;
      cell.height = baseHeight + growth;
      if (growth === 0) continue;
      const baseBottom = (cell.offsetY ?? 0) + baseHeight;
      for (const companion of cells) {
        if (
          companion !== cell &&
          (companion.offsetY ?? 0) >= baseBottom &&
          horizontalOverlap(cell, companion)
        )
          companion.offsetY = (companion.offsetY ?? 0) + growth;
      }
    }
    const height = Math.max(
      row.height,
      ...cells.map((cell) => (cell.offsetY ?? 0) + (cell.height ?? row.height)),
    );
    // A single horizontal band shares one bottom edge, even when a story
    // needs extra room. Keep the individual heights in stacked mosaic rows.
    if (
      !mobile &&
      height > row.height &&
      row.cells.every(
        (cell) =>
          (cell.offsetY ?? 0) === 0 &&
          (cell.height ?? row.height) === row.height,
      )
    ) {
      for (const cell of cells) cell.height = height;
    }
    const shelf = mobile
      ? undefined
      : shelfUnder(cells, height, row.gap, contentWidth, options);
    // The row takes in its shelf, so no cell may fall back to its height.
    if (shelf) for (const cell of cells) cell.height ??= height;
    const result: LayoutRow = {
      ...row,
      cells,
      height: shelf ? shelf.top + shelf.height : height,
      top,
      ...(shelf ? { shelf } : {}),
    };
    top += result.height + row.gap;
    return result;
  });
}

export function totalHeight(rows: LayoutRow[]): number {
  const last = rows.at(-1);
  return last ? last.top + last.height : 0;
}

function sameLayoutCell(left: LayoutCell, right: LayoutCell): boolean {
  const leftMembers = left.story?.items.map((item) => item.item_id) ?? [];
  const rightMembers = right.story?.items.map((item) => item.item_id) ?? [];
  return (
    left.item.item_id === right.item.item_id &&
    left.story?.story_id === right.story?.story_id &&
    leftMembers.length === rightMembers.length &&
    leftMembers.every((id, index) => id === rightMembers[index]) &&
    left.width === right.width &&
    left.left === right.left &&
    left.effectiveSize === right.effectiveSize &&
    left.height === right.height &&
    left.offsetY === right.offsetY &&
    left.span === right.span &&
    left.tall === right.tall &&
    left.mobileStoryCard === right.mobileStoryCard &&
    left.headlineHeight === right.headlineHeight &&
    left.headlineItemCount === right.headlineItemCount &&
    left.headlineRemaining === right.headlineRemaining &&
    left.headlineExpanded === right.headlineExpanded
  );
}

function sameShelf(left?: LayoutShelf, right?: LayoutShelf): boolean {
  if (!left || !right) return left === right;
  return (
    left.storyID === right.storyID &&
    left.top === right.top &&
    left.height === right.height &&
    left.width === right.width &&
    left.columns === right.columns &&
    left.first === right.first &&
    left.shown === right.shown &&
    left.hidden === right.hidden &&
    left.closes === right.closes
  );
}

function sameLayoutRow(left: LayoutRow, right: LayoutRow): boolean {
  return (
    sameShelf(left.shelf, right.shelf) &&
    left.height === right.height &&
    left.top === right.top &&
    left.gap === right.gap &&
    left.kind === right.kind &&
    left.cells.length === right.cells.length &&
    left.cells.every((cell, index) => sameLayoutCell(cell, right.cells[index]))
  );
}

/**
 * Key a cell by its Cursor ID. A relayout that only moves or resizes the cell
 * keeps the key, so the grid keeps its DOM, decoded images included (#82).
 */
export function layoutCellKey(cell: LayoutCell): string {
  return cursorID(cell.item, cell.story);
}

/**
 * Key rows by their first cell, in order. A relayout that moves a row or
 * resizes its cells keeps its key; one that starts it with a different cell
 * doesn't. A repeated key, which `justify` never produces, gets a suffix so
 * keys stay unique.
 */
export function keyLayoutRows(rows: LayoutRow[]): Map<string, LayoutRow> {
  const keyed = new Map<string, LayoutRow>();
  rows.forEach((row, index) => {
    const first = row.cells[0];
    const key = first ? layoutCellKey(first) : `row:${index}`;
    keyed.set(keyed.has(key) ? `${key}#${index}` : key, row);
  });
  return keyed;
}

/**
 * Preserve row references when a relayout leaves their item and geometry
 * unchanged, so memos downstream of the layout see the same rows while
 * pagination appends or reflows only the tail of the grid. The grid mounts
 * rows and cells by key (`keyLayoutRows`, `layoutCellKey`), not by reference.
 */
export function reuseLayoutRows(
  previous: LayoutRow[],
  next: LayoutRow[],
): LayoutRow[] {
  if (previous.length === 0 || next.length === 0) return next;

  const firstKey = (row: LayoutRow) =>
    row.cells[0] ? layoutCellKey(row.cells[0]) : undefined;
  const previousByFirstCell = new Map<string, LayoutRow>();
  for (const row of previous) {
    const key = firstKey(row);
    if (key && !previousByFirstCell.has(key)) previousByFirstCell.set(key, row);
  }

  return next.map((row) => {
    const key = firstKey(row);
    const prior = key ? previousByFirstCell.get(key) : undefined;
    return prior && sameLayoutRow(prior, row) ? prior : row;
  });
}

export function visibleRows(
  rows: LayoutRow[],
  scrollTop: number,
  viewportHeight: number,
  overscan = { top: 360, bottom: 360 },
): LayoutRow[] {
  const start = Math.max(0, scrollTop - overscan.top);
  const end = scrollTop + viewportHeight + overscan.bottom;
  // Justified rows never overlap. Find the first bottom touching the
  // window, then visit only the mounted rows even deep into a long grid.
  let first = 0;
  let high = rows.length;
  while (first < high) {
    const mid = Math.floor((first + high) / 2);
    if (rows[mid].top + rows[mid].height < start) first = mid + 1;
    else high = mid;
  }
  let after = first;
  while (after < rows.length && rows[after].top <= end) after++;
  return rows.slice(first, after);
}
