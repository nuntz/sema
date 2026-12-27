import {
  gridCanvasPadding,
  type LayoutRow,
  layoutCellKey,
  mobileStoryHeadlineHeight,
  shelfHeadlineHeight,
  storyHeadlineHeight,
} from "./justified";

export type LayoutDirection = "up" | "down" | "left" | "right";

// The scroll position that puts a row at the top of the viewport with the row
// gap as air above it, so the previous row ends exactly at the top edge.
export function gridLandingTop(row: Pick<LayoutRow, "top" | "gap">): number {
  return row.top + gridCanvasPadding - row.gap;
}

// Scroll positions that bring a cell into view the way a page lands: the whole
// row (not just the focus target, which excludes story headlines) with the row
// gap as air. Rows taller than the viewport fall back to the target's own edges.
export function cellLandingTop(
  rect: LayoutRect,
  scrollTop: number,
  viewportHeight: number,
): number {
  const row = rect.row ?? {
    top: rect.top,
    height: rect.bottom - rect.top,
    gap: 0,
  };
  const targetTop = rect.top + gridCanvasPadding - row.gap;
  const targetBottom = rect.bottom + gridCanvasPadding + row.gap;
  const rowBottom = row.top + row.height + gridCanvasPadding + row.gap;
  if (targetTop < scrollTop)
    return Math.max(gridLandingTop(row), targetBottom - viewportHeight);
  if (targetBottom > scrollTop + viewportHeight)
    return Math.min(targetTop, rowBottom - viewportHeight);
  return scrollTop;
}

export function nextGridPageTop(
  rows: LayoutRow[],
  scrollTop: number,
  viewportHeight: number,
): number {
  const bottom = scrollTop + viewportHeight;
  const nextRow = rows.find(
    (row) => row.top + gridCanvasPadding + row.height > bottom,
  );
  // Oversized rows must still allow paging through their remaining content.
  return nextRow && nextRow.top > scrollTop ? gridLandingTop(nextRow) : bottom;
}

export function previousGridPageTop(
  rows: LayoutRow[],
  scrollTop: number,
  viewportHeight: number,
): number {
  // A step past the start shows everything above the first row (e.g. a top slot).
  if (scrollTop <= viewportHeight) return 0;
  const target = scrollTop - viewportHeight;
  const firstWholeRow = rows.find((row) => gridLandingTop(row) >= target);
  const top = firstWholeRow ? gridLandingTop(firstWholeRow) : target;
  // Oversized rows must still allow paging back through their content.
  return top <= scrollTop - 1 ? top : target;
}

export interface LayoutRect {
  id: string;
  /** Owning layout row; absent for rects measured from the DOM. */
  row?: Pick<LayoutRow, "top" | "height" | "gap">;
  left: number;
  right: number;
  top: number;
  bottom: number;
  centerX: number;
  centerY: number;
}

export function cellRects(rows: LayoutRow[]): LayoutRect[] {
  return rows.flatMap((row) => [
    ...row.cells.flatMap((cell) => {
      const left = cell.left;
      const top = row.top + (cell.offsetY ?? 0);
      const right = left + cell.width;
      const bottom =
        top + (cell.height ?? row.height) - (cell.headlineHeight ?? 0);
      const lead = {
        id: layoutCellKey(cell),
        row: { top: row.top, height: row.height, gap: row.gap },
        left,
        right,
        top,
        bottom,
        centerX: (left + right) / 2,
        centerY: (top + bottom) / 2,
      };
      const headlineHeight = cell.mobileStoryCard
        ? mobileStoryHeadlineHeight
        : storyHeadlineHeight;
      const headlines =
        cell.story?.items.slice(1, 1 + (cell.headlineItemCount ?? 0)) ?? [];
      return [
        lead,
        ...headlines.map((item, index) => {
          const headlineTop = bottom + index * headlineHeight;
          return {
            ...lead,
            id: item.item_id,
            top: headlineTop,
            bottom: headlineTop + headlineHeight,
            centerY: headlineTop + headlineHeight / 2,
          };
        }),
      ];
    }),
    ...shelfRects(row),
  ]);
}

/** The shelf's Headlines, left to right and then line by line. */
function shelfRects(row: LayoutRow): LayoutRect[] {
  const { shelf } = row;
  if (!shelf) return [];
  const story = row.cells.find(
    (cell) => cell.story?.story_id === shelf.storyID,
  )?.story;
  const width = shelf.width / shelf.columns;
  return (story?.items ?? [])
    .slice(shelf.first, shelf.first + shelf.shown)
    .map((item, index) => {
      const left = (index % shelf.columns) * width;
      const top =
        row.top +
        shelf.top +
        Math.floor(index / shelf.columns) * shelfHeadlineHeight;
      return {
        id: item.item_id,
        row: { top: row.top, height: row.height, gap: row.gap },
        left,
        right: left + width,
        top,
        bottom: top + shelfHeadlineHeight,
        centerX: left + width / 2,
        centerY: top + shelfHeadlineHeight / 2,
      };
    });
}

function overlaps(startA: number, endA: number, startB: number, endB: number) {
  return startA < endB && startB < endA;
}

export function nearestPageCell(
  rects: LayoutRect[],
  x: number,
  y: number,
  viewportTop: number,
  viewportBottom: number,
): string | undefined {
  const visible = rects.filter((rect) =>
    overlaps(rect.top, rect.bottom, viewportTop, viewportBottom),
  );
  const fullyVisible = visible.filter(
    (rect) => rect.top >= viewportTop && rect.bottom <= viewportBottom,
  );
  const candidates = fullyVisible.length > 0 ? fullyVisible : visible;
  const distance = (rect: LayoutRect) => {
    const centerY =
      (Math.max(rect.top, viewportTop) +
        Math.min(rect.bottom, viewportBottom)) /
      2;
    return Math.hypot(rect.centerX - x, centerY - y);
  };
  return candidates.sort((a, b) => distance(a) - distance(b))[0]?.id;
}

export function nearestCellRect(
  rects: LayoutRect[],
  focusedID: string,
  direction: LayoutDirection,
): LayoutRect | undefined {
  const current = rects.find((rect) => rect.id === focusedID) ?? rects.at(0);
  if (!current) return undefined;

  // Keep the first minimum, preserving layout order on a tie.
  let best = current;
  let bestScore = Infinity;
  let bestDistance = Infinity;
  for (const rect of rects) {
    if (rect.id === current.id) continue;
    const dx = rect.centerX - current.centerX;
    const dy = rect.centerY - current.centerY;
    if (direction === "left" || direction === "right") {
      if (direction === "left" ? dx >= 0 : dx <= 0) continue;
      if (!overlaps(rect.top, rect.bottom, current.top, current.bottom))
        continue;
      const score = Math.abs(dy);
      const distance = Math.abs(dx);
      if (
        score < bestScore ||
        (score === bestScore && distance < bestDistance)
      ) {
        bestScore = score;
        bestDistance = distance;
        best = rect;
      }
    } else {
      if (
        direction === "up"
          ? dy >= 0 || rect.top >= current.top - 1
          : dy <= 0 || rect.top <= current.top + 1
      )
        continue;
      const score = Math.abs(dy) + Math.abs(dx) * 0.35;
      if (score < bestScore) {
        bestScore = score;
        best = rect;
      }
    }
  }
  return best;
}
