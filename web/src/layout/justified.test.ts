import { describe, expect, it } from "vitest";
import type { Item, Story } from "../types";
import {
  gridFrame,
  justify,
  type LayoutRow,
  largeRunWeight,
  mobileStoryHeadlineHeight,
  mobileStoryMoreHeight,
  reuseLayoutRows,
  shelfShape,
  spanEligible,
  unshownHeadlines,
  visibleRows,
} from "./justified";

const item = (
  id: string | number,
  size: Item["size"],
  ratio = 1.5,
  media = true,
): Item => ({
  item_id: String(id),
  feed_id: "f",
  url: "https://example.com",
  title: `Item ${id}`,
  summary_source: "",
  published_ts: "2026-08-24T00:00:00Z",
  fetched_ts: "2026-08-24T00:00:00Z",
  has_body: true,
  extract_quality: 1,
  score: 0.5,
  size,
  read: false,
  signal: 0,
  hearted: false,
  media_url: media ? `https://example.com/${id}.jpg` : undefined,
  media_w: media ? ratio * 100 : undefined,
  media_h: media ? 100 : undefined,
});

/** Phone content widths: viewport minus the 12px side insets, plus 320. */
const phoneWidths = [320, 369, 390, 430];

/** `justify` for a phone grid, as Grid passes it from `gridFrame`. */
const phoneJustify = (
  entries: Parameters<typeof justify>[0],
  width: number,
  hasMore = false,
  options: Parameters<typeof justify>[3] = {},
) => justify(entries, width, hasMore, { ...options, phone: true });

const ids = (rows: ReturnType<typeof justify>) =>
  rows.flatMap((row) => row.cells.map((cell) => cell.item.item_id));

const fillRatio = (row: ReturnType<typeof justify>[number], width: number) =>
  (row.cells.reduce((sum, cell) => sum + cell.width, 0) +
    row.gap * Math.max(0, row.cells.length - 1)) /
  width;

const cellsAt = (row: ReturnType<typeof justify>[number], y: number) =>
  row.cells
    .filter((cell) => {
      const top = cell.offsetY ?? 0;
      return top <= y && top + (cell.height ?? row.height) >= y;
    })
    .sort((left, right) => left.left - right.left);

const expectLineFilled = (
  row: ReturnType<typeof justify>[number],
  y: number,
  width: number,
) => {
  const cells = cellsAt(row, y);
  const first = cells[0];
  const last = cells.at(-1);
  if (!first || !last) throw new Error("expected a populated visual line");
  expect(first.left).toBeCloseTo(0, 5);
  expect(last.left + last.width).toBeCloseTo(width, 5);
};

const expectNoOverlaps = (row: ReturnType<typeof justify>[number]) => {
  for (let leftIndex = 0; leftIndex < row.cells.length; leftIndex++) {
    const left = row.cells[leftIndex];
    const leftTop = left.offsetY ?? 0;
    const leftBottom = leftTop + (left.height ?? row.height);
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < row.cells.length;
      rightIndex++
    ) {
      const right = row.cells[rightIndex];
      const rightTop = right.offsetY ?? 0;
      const rightBottom = rightTop + (right.height ?? row.height);
      const horizontal =
        left.left < right.left + right.width &&
        right.left < left.left + left.width;
      const vertical = leftTop < rightBottom && rightTop < leftBottom;
      expect(horizontal && vertical).toBe(false);
    }
  }
};

describe("grid frame", () => {
  it("is a phone grid with 12px gutters below 724px and desktop with 16px from 724px", () => {
    expect(gridFrame(390)).toEqual({ phone: true, contentWidth: 366 });
    expect(gridFrame(723)).toEqual({ phone: true, contentWidth: 699 });
    expect(gridFrame(724)).toEqual({ phone: false, contentWidth: 692 });
    expect(gridFrame(1440)).toEqual({ phone: false, contentWidth: 1408 });
  });

  it("has no content width before the grid is measured", () => {
    expect(gridFrame(0)).toEqual({ phone: true, contentWidth: 0 });
  });

  it("lays out the rows its frame names, not ones re-derived from the content width", () => {
    const small = Array.from({ length: 6 }, (_, index) => item(index, "S"));
    const desktop = gridFrame(724);
    const phone = gridFrame(723);

    expect(
      justify(small, desktop.contentWidth, false, { phone: desktop.phone })[0]
        .cells.length,
    ).toBeGreaterThan(2);
    expect(
      justify(small, phone.contentWidth, false, { phone: phone.phone }).map(
        (row) => [row.cells.length, row.height],
      ),
    ).toEqual([
      [2, 124],
      [2, 124],
      [2, 124],
    ]);
  });
});

describe("17c desktop bands", () => {
  it("lays out an L story as one third of a three-cell L run", () => {
    const lead = item("story-lead", "L", 1.5);
    const story: Story = {
      story_id: "story",
      source_count: 2,
      order_key: 0.9,
      size: "L",
      items: [lead, item("headline", "S")],
    };
    const [row] = justify(
      [
        { kind: "story", story },
        item("large-1", "L", 1.5),
        item("large-2", "L", 1.5),
      ],
      1248,
    );

    expect(row.kind).toBe("hero");
    expect(row.cells).toHaveLength(3);
    expect(row.cells[0].story?.story_id).toBe("story");
    expect(row.cells[0].width).toBeCloseTo((1248 - 20) / 3, 5);
  });

  it("keeps a singleton between two stories in their regular row", () => {
    const makeStory = (id: string): Story => ({
      story_id: id,
      source_count: 2,
      order_key: 0.6,
      size: "M",
      items: [item(`${id}-lead`, "M"), item(`${id}-headline`, "S")],
    });
    const [row] = justify(
      [
        { kind: "story", story: makeStory("left") },
        item("singleton", "M"),
        { kind: "story", story: makeStory("right") },
      ],
      1248,
    );

    expect(row.cells.map((cell) => cell.item.item_id)).toEqual([
      "left-lead",
      "singleton",
      "right-lead",
    ]);
    expect(row.cells).toHaveLength(3);
    expect(row.cells[0].headlineHeight).toBeUndefined();
    expect(row.cells[2].headlineHeight).toBeUndefined();

    const [expanded] = justify(
      [
        { kind: "story", story: makeStory("left") },
        item("singleton", "M"),
        { kind: "story", story: makeStory("right") },
      ],
      1248,
      false,
      { expandedStoryIDs: new Set(["left", "right"]) },
    );
    expect(expanded.cells[0].headlineHeight).toBeUndefined();
    expect(expanded.cells[2].headlineHeight).toBeUndefined();
  });

  it("fits story headlines inside a tall band, open or closed", () => {
    const lead = item("story-lead", "L", 1.5);
    const story: Story = {
      story_id: "story",
      source_count: 7,
      order_key: 0.9,
      size: "L",
      items: [
        lead,
        ...Array.from({ length: 7 }, (_, index) =>
          item(`headline-${index}`, "S"),
        ),
      ],
    };
    const entries = [
      { kind: "story" as const, story },
      item("companion-1", "M"),
      item("companion-2", "S"),
      item("companion-3", "S"),
    ];
    const [collapsed] = justify(entries, 1248);
    const collapsedStory = collapsed.cells[0];

    expect(collapsed.kind).toBe("tall");
    expect(collapsed.height).toBe(288);
    expect(collapsedStory.headlineHeight).toBe(2 * 52 + 33);
    expect(collapsedStory.headlineItemCount).toBe(2);
    expect(collapsedStory.headlineRemaining).toBe(5);
    expect(
      (collapsedStory.height ?? collapsed.height) - (2 * 52 + 33),
    ).toBeGreaterThanOrEqual(120);

    const [expanded] = justify(entries, 1248, false, {
      expandedStoryIDs: new Set(["story"]),
    });
    expect(expanded.height).toBeGreaterThan(collapsed.height);
    expect(expanded.cells[0].height).toBe(collapsedStory.height);
    expect(expanded.cells[0].headlineItemCount).toBe(2);
    expect(expanded.shelf?.shown).toBe(5);
  });

  it.each([0, 7])(
    "reserves measured lead space and moves later rows with %i related headlines",
    (headlineCount) => {
      const story: Story = {
        story_id: "long-title",
        source_count: headlineCount + 1,
        order_key: 0.9,
        size: "L",
        items: [
          item("lead", "L", 1),
          ...Array.from({ length: headlineCount }, (_, index) =>
            item(`related-${index}`, "S"),
          ),
        ],
      };
      const entries = [
        { kind: "story" as const, story },
        ...Array.from({ length: 12 }, (_, index) => item(index, "M")),
      ];
      for (const expanded of [false, true]) {
        const rows = justify(entries, 1248, false, {
          storyLeadHeights: new Map([[story.story_id, 400]]),
          expandedStoryIDs: new Set(expanded ? [story.story_id] : []),
        });
        const cell = rows[0].cells[0];
        expect(
          (cell.height ?? rows[0].height) - (cell.headlineHeight ?? 0) - 3,
        ).toBe(400);
        expect(cell.headlineItemCount).toBe(0);
        expect(cell.headlineRemaining).toBe(headlineCount);
        expect(rows[0].shelf?.shown ?? 0).toBe(expanded ? headlineCount : 0);
        expect(rows[1].top).toBe(rows[0].height + rows[0].gap);
        const cells = rows.flatMap((row) =>
          row.cells.map((entry) => ({
            left: entry.left,
            right: entry.left + entry.width,
            top: row.top + (entry.offsetY ?? 0),
            bottom:
              row.top + (entry.offsetY ?? 0) + (entry.height ?? row.height),
          })),
        );
        for (let i = 0; i < cells.length; i++) {
          for (let j = i + 1; j < cells.length; j++) {
            const a = cells[i];
            const b = cells[j];
            expect(
              a.left < b.right &&
                b.left < a.right &&
                a.top < b.bottom &&
                b.top < a.bottom,
            ).toBe(false);
          }
        }
      }
    },
  );

  it("matches the handoff span threshold and 354px geometry", () => {
    expect(spanEligible(item("boundary", "L", 1.2))).toBe(true);
    expect(spanEligible(item("wide", "L", 1.201))).toBe(false);
    expect(spanEligible(item("text", "L", 1, false))).toBe(false);

    const width = 1248;
    const companions = Array.from({ length: 5 }, (_, index) =>
      item(`c${index}`, index < 2 ? "M" : "S"),
    );
    const row = justify(
      [item("hero", "L", 1.2), ...companions, item("next", "L", 1.8)],
      width,
    )[0];
    const hero = row.cells[0];
    const subHeight = row.cells[1]?.height ?? 0;

    expect(row.kind).toBe("span");
    expect(row.cells).toHaveLength(6);
    expect(row.height).toBe(354);
    expect(subHeight).toBe(172);
    expect(hero.span).toBe(2);
    expect(hero.width).toBeCloseTo(((width - 10) * 1.1) / 3.6, 5);
    expectNoOverlaps(row);
    expectLineFilled(row, subHeight / 2, width);
    expectLineFilled(row, subHeight + row.gap + subHeight / 2, width);
  });

  it.each([
    ["single M", [item("lead-m", "M", 1)]],
    ["single S", [item("lead-s", "S", 1)]],
    ["pair", [item("lead-m", "M", 1), item("lead-s", "S", 1)]],
  ])("absorbs a %s before L without reordering", (_, leading) => {
    const needed = 3 - leading.length;
    const following = Array.from({ length: needed }, (_, index) =>
      item(`after-${index}`, index % 2 === 0 ? "M" : "S", 1),
    );
    const hero = item("hero", "L", 0.8);
    const entries = [
      ...leading,
      hero,
      ...following,
      item("terminal", "L", 1.8),
    ];
    const row = justify(entries, 1248)[0];

    expect(row.kind).toBe("tall");
    expect(row.height).toBe(288);
    expect(row.cells.map((cell) => cell.item.item_id)).toEqual(
      [...leading, hero, ...following].map((entry) => entry.item_id),
    );
    expect(row.cells.find((cell) => cell.item.item_id === "hero")?.tall).toBe(
      true,
    );
    expect(fillRatio(row, 1248)).toBeCloseTo(1, 5);
  });

  it("uses 3–5-cell standards and never applies final widths inside the feed", () => {
    const run = Array.from({ length: 11 }, (_, index) =>
      item(`run-${index}`, index % 3 === 0 ? "M" : "S", 1),
    );
    const entries = [
      ...run,
      item("portrait", "L", 1),
      item("after-a", "M", 1),
      item("after-b", "S", 1),
      item("terminal", "L", 1.8),
    ];
    const rows = justify(entries, 1248);
    const standards = rows.filter((row) => row.kind === "standard");

    expect(standards.map((row) => row.cells.length)).toEqual([5, 5]);
    for (const row of standards)
      expect(fillRatio(row, 1248)).toBeGreaterThanOrEqual(0.98);
    expect(ids(rows)).toEqual(entries.map((entry) => entry.item_id));
  });

  it("fills every non-degenerate band in representative feeds", () => {
    const cases = [
      [
        item("a-hero", "L", 0.8),
        ...Array.from({ length: 6 }, (_, index) =>
          item(`a-${index}`, index % 2 === 0 ? "M" : "S"),
        ),
        item("a-straggler", "M"),
        item("a-wide", "L", 1.8),
        ...Array.from({ length: 4 }, (_, index) =>
          item(`a-tail-${index}`, "S"),
        ),
        item("a-next", "L", 1),
        ...Array.from({ length: 5 }, (_, index) =>
          item(`a-last-${index}`, "M"),
        ),
      ],
      [
        item("b-0", "L", 0.8),
        item("b-1", "L", 0.9),
        item("b-2", "L", 1.8),
        ...Array.from({ length: 7 }, (_, index) =>
          item(`b-tail-${index}`, index === 0 ? "M" : "S"),
        ),
      ],
      [
        item("c-wide", "L", 1.8),
        item("c-m", "M"),
        ...Array.from({ length: 7 }, (_, index) => item(`c-s-${index}`, "S")),
      ],
    ];

    let unsanctioned = 0;
    for (const entries of cases) {
      const rows = justify(entries, 1248);
      rows.forEach((row, index) => {
        const final = index === rows.length - 1;
        const shortSpan = row.kind === "span" && row.cells.length < 6;
        const sanctioned = final || shortSpan;
        if (fillRatio(row, 1248) < 0.9 && !sanctioned) unsanctioned++;
        if (!sanctioned)
          expect(fillRatio(row, 1248)).toBeGreaterThanOrEqual(0.98);
      });
    }
    expect(unsanctioned).toBe(0);
  });

  it("fills compact rows while keeping partial tails natural and left-aligned", () => {
    const width = 1248;
    const shortSpan = justify(
      [
        item("short-hero", "L", 1),
        ...Array.from({ length: 4 }, (_, index) =>
          item(`short-${index}`, "S", 1),
        ),
      ],
      width,
    )[0];
    expect(shortSpan.kind).toBe("span");
    expect(shortSpan.cells.slice(1).map((cell) => cell.width)).toEqual([
      120, 120, 120, 120,
    ]);
    expect(fillRatio(shortSpan, width)).toBeLessThan(0.9);

    const final = justify(
      [item("final-m", "M", 1), item("final-s", "S", 1)],
      width,
    )[0];
    expect(final.cells[0].left).toBe(0);
    expect(final.cells[0].width).toBeCloseTo(157.5, 5);
    expect(final.cells[1].width).toBeCloseTo(120, 5);
    expect(fillRatio(final, width)).toBeLessThan(0.9);

    const loneLargeRows = justify(
      [
        item("prefix-0", "M", 1),
        item("prefix-1", "S", 1),
        item("prefix-2", "M", 1),
        item("lone", "L", 1),
      ],
      width,
    );
    const loneLarge = loneLargeRows.at(-1);
    expect(loneLarge?.kind).toBe("tall");
    expect(loneLarge?.cells[0].left).toBe(0);
    expect(loneLarge?.cells[0].width).toBeCloseTo(262.5, 5);

    const compactOverflow = justify(
      Array.from({ length: 7 }, (_, index) => item(`compact-${index}`, "S", 1)),
      width,
    );
    expect(compactOverflow[0].kind).toBe("compact");
    expect(compactOverflow[0].height).toBe(132);
    expect(compactOverflow[0].cells).toHaveLength(6);
    expect(fillRatio(compactOverflow[0], width)).toBeCloseTo(1, 5);
    expect(compactOverflow[1].cells).toHaveLength(1);
    expect(compactOverflow[1].cells[0].left).toBe(0);
    expect(compactOverflow[1].height).toBe(132);
  });

  it("fills a terminal row of five small items", () => {
    const width = 1248;
    const [row] = justify(
      Array.from({ length: 5 }, (_, index) => item(`small-${index}`, "S", 1)),
      width,
    );

    expect(row.kind).toBe("compact");
    expect(row.cells).toHaveLength(5);
    expect(row.cells.every((cell) => cell.width > 132)).toBe(true);
    expect(fillRatio(row, width)).toBeCloseTo(1, 5);
  });

  it("keeps one L per mosaic band, prevents adjacent spans, and alternates span sides", () => {
    const first = [
      item("first", "L", 1),
      ...Array.from({ length: 5 }, (_, index) => item(`first-${index}`, "M")),
    ];
    const second = [
      item("second", "L", 1),
      ...Array.from({ length: 8 }, (_, index) => item(`second-${index}`, "S")),
    ];
    const third = [
      item("third", "L", 1),
      ...Array.from({ length: 5 }, (_, index) => item(`third-${index}`, "M")),
    ];
    const entries = [...first, ...second, ...third];
    const rows = justify(entries, 1248);
    const spans = rows.filter((row) => row.kind === "span");

    expect(rows.map((row) => row.kind)).toEqual([
      "span",
      "tall",
      "compact",
      "span",
    ]);
    expect(spans).toHaveLength(2);
    expect(spans[0].cells[0].left).toBe(0);
    expect(spans[1].cells[0].left).toBeGreaterThan(1248 / 2);
    expect(
      rows.every(
        (row) => row.cells.filter((cell) => cell.item.size === "L").length <= 1,
      ),
    ).toBe(true);
    expect(ids(rows)).toEqual(entries.map((entry) => entry.item_id));

    const consecutive = justify(
      [item("l0", "L", 1), item("l1", "L", 1), item("l2", "L", 1)],
      1248,
    );
    expect(consecutive.map((row) => [row.kind, row.cells.length])).toEqual([
      ["hero", 3],
    ]);
  });

  it("uses 288px tall bands with the L at 1.75 basis", () => {
    const row = justify(
      [
        item("wide", "L", 1.8),
        item("m", "M", 1.8),
        item("s", "S", 1.8),
        item("m2", "M", 1.8),
        item("next", "L", 1.8),
      ],
      1248,
    )[0];
    expect(row.kind).toBe("tall");
    expect(row.height).toBe(288);
    expect(row.cells[0].width / row.cells[2].width).toBeCloseTo(1.75 / 0.8);
    expect(row.cells[1].width / row.cells[2].width).toBeCloseTo(1.05 / 0.8);
  });

  it("renders the stable desktop prefix of a paginated L run", () => {
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      item(`large-${index}`, "L", 1),
    );
    const before = justify(firstPage, 1248, true);
    const after = justify(
      [
        ...firstPage,
        item("next-large", "L", 1),
        item("next-m", "M", 1),
        item("next-s", "S", 1),
        item("next-s-2", "S", 1),
      ],
      1248,
      true,
    );

    expect(before.length).toBeGreaterThan(0);
    expect(ids(before).length).toBeLessThan(firstPage.length);
    expect(after.slice(0, before.length)).toEqual(before);
  });
});

describe("pagination layout invariants", () => {
  const story = (id: string, size: "M" | "L", ratio: number): Story => ({
    story_id: `story-${id}`,
    source_count: 2,
    order_key: size === "L" ? 0.9 : 0.6,
    size,
    items: [
      item(`story-lead-${id}`, size, ratio),
      item(`story-headline-${id}`, "S"),
    ],
  });

  const entry = (
    id: string,
    size: Item["size"],
    ratio: number,
    asStory = false,
  ) =>
    asStory && size !== "S"
      ? ({ kind: "story" as const, story: story(id, size, ratio) } as const)
      : item(id, size, ratio, ratio > 0);

  const random = (seed: number) => {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
  };

  it("keeps every painted row exact when arbitrary continuations arrive", () => {
    const widths = [1440, 1024, 768, ...phoneWidths];
    let paintedRows = 0;
    for (let seed = 1; seed <= 240; seed++) {
      const next = random(seed);
      const prefixLength = 8 + Math.floor(next() * 45);
      const continuationLength = 1 + Math.floor(next() * 24);
      const sizes: Item["size"][] = ["S", "M", "L"];
      const entries = Array.from(
        { length: prefixLength + continuationLength },
        (_, index) => {
          const size = sizes[Math.floor(next() * sizes.length)];
          const ratios = [0, 0.8, 1, 1.2, 1.5, 1.8, 2.1];
          return entry(
            `${seed}-${index}`,
            size,
            ratios[Math.floor(next() * ratios.length)],
            next() < 0.28,
          );
        },
      );
      const prefix = entries.slice(0, prefixLength);
      for (const width of widths) {
        const before = justify(prefix, width, true);
        const after = justify(entries, width, seed % 3 !== 0);
        expect(
          after.slice(0, before.length),
          `seed ${seed}, width ${width}`,
        ).toEqual(before);
        paintedRows += before.length;
      }
    }
    expect(paintedRows).toBeGreaterThan(0);
  });

  it("does not re-chunk an all-S prefix when the next page starts with M", () => {
    const firstPage = Array.from({ length: 10 }, (_, index) =>
      item(`small-${index}`, "S"),
    );
    const before = justify(firstPage, 1440, true);
    const after = justify([...firstPage, item("medium", "M")], 1440, true);

    expect(ids(before)).toEqual(
      firstPage.slice(0, 6).map((value) => value.item_id),
    );
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[1].cells.map((cell) => cell.item.item_id)).toEqual(
      [...firstPage.slice(6), item("medium", "M")].map(
        (value) => value.item_id,
      ),
    );
  });

  it("withholds a two-cell tail until a following L band is complete", () => {
    const stable = [
      item("stable-0", "M"),
      item("stable-1", "S"),
      item("stable-2", "S"),
      item("stable-3", "M"),
      item("stable-4", "S"),
    ];
    const tail = [item("tail-0", "M"), item("tail-1", "S")];
    const before = justify([...stable, ...tail], 1440, true);
    const after = justify(
      [
        ...stable,
        ...tail,
        item("large", "L", 1),
        item("companion", "M"),
        item("boundary", "L", 1.8),
      ],
      1440,
      true,
    );

    expect(ids(before)).toEqual(stable.map((value) => value.item_id));
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[1].cells.map((cell) => cell.item.item_id)).toEqual([
      "tail-0",
      "tail-1",
      "large",
      "companion",
    ]);
  });

  it("lays a later M story only with previously withheld cells", () => {
    const stable = [
      item("stable-0", "M"),
      item("stable-1", "S"),
      item("stable-2", "S"),
      item("stable-3", "M"),
      item("stable-4", "S"),
    ];
    const tail = [item("tail-0", "M"), item("tail-1", "S")];
    const before = justify([...stable, ...tail], 1440, true);
    const mediumStory = story("later", "M", 1.5);
    const after = justify(
      [
        ...stable,
        ...tail,
        { kind: "story", story: mediumStory },
        item("after-0", "S"),
        item("after-1", "M"),
      ],
      1440,
      true,
    );

    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[1].cells.map((cell) => cell.item.item_id)).toEqual([
      "tail-0",
      "tail-1",
      "story-lead-later",
      "after-0",
      "after-1",
    ]);
  });
});

describe("v2 L-run bands", () => {
  it("interpolates the ratified aspect weights and uses 1.0 for text-only Ls", () => {
    expect(largeRunWeight(item("3:4", "L", 0.75))).toBeCloseTo(0.9);
    expect(largeRunWeight(item("1:1", "L", 1))).toBeCloseTo(1);
    expect(largeRunWeight(item("5:4", "L", 1.25))).toBeCloseTo(1.1);
    expect(largeRunWeight(item("3:2", "L", 1.5))).toBeCloseTo(1.2);
    expect(largeRunWeight(item("16:9", "L", 16 / 9))).toBeCloseTo(1.5);
    expect(largeRunWeight(item("2:1", "L", 2))).toBeCloseTo(1.6);
    expect(largeRunWeight(item("narrow", "L", 0.5))).toBeCloseTo(0.9);
    expect(largeRunWeight(item("wide", "L", 3))).toBeCloseTo(1.6);
    expect(largeRunWeight(item("text", "L", 1, false))).toBeCloseTo(1);
  });

  it("packs a fully stratified feed into 3-up hero rows with no lone L bands", () => {
    const large = [
      item("l0", "L", 0.75),
      item("l1", "L", 1.5),
      item("l2-video", "L", 16 / 9),
      item("l3-text", "L", 1, false),
      item("l4", "L", 1),
      item("l5", "L", 2),
      item("l6", "L", 1),
    ];
    const medium = Array.from({ length: 6 }, (_, index) =>
      item(`m${index}`, "M", 1 + index / 10),
    );
    const small = Array.from({ length: 6 }, (_, index) =>
      item(`s${index}`, "S", 1 + index / 10),
    );
    const entries = [...large, ...medium, ...small];
    const rows = justify(entries, 1248);

    expect(rows.slice(0, 3).map((row) => [row.kind, row.cells.length])).toEqual(
      [
        ["hero", 3],
        ["hero", 3],
        ["span", 6],
      ],
    );
    expect(
      rows.some(
        (row) => row.cells.length === 1 && row.cells[0]?.item.size === "L",
      ),
    ).toBe(false);
    rows.slice(0, -1).forEach((row) => {
      expect(fillRatio(row, 1248)).toBeGreaterThanOrEqual(0.9);
    });
    expect(ids(rows)).toEqual(entries.map((entry) => entry.item_id));
  });

  it("opens a mosaic at exactly three companions but keeps exactly two in the L-run", () => {
    const withThree = justify(
      [
        item("l0", "L", 1.5),
        item("l1", "L", 1.5),
        item("transition", "L", 1),
        item("m0", "M"),
        item("s0", "S"),
        item("m1", "M"),
        item("next-l", "L", 1.8),
      ],
      1248,
    );
    expect(withThree[0].cells.map((cell) => cell.item.item_id)).toEqual([
      "l0",
      "l1",
    ]);
    expect(withThree[1].kind).toBe("tall");
    expect(withThree[1].cells.map((cell) => cell.item.item_id)).toEqual([
      "transition",
      "m0",
      "s0",
      "m1",
    ]);

    const withTwo = justify(
      [
        item("l0", "L", 1.5),
        item("l1", "L", 1.5),
        item("stays-in-run", "L", 1),
        item("m0", "M"),
        item("s0", "S"),
        item("next-l", "L", 1.8),
      ],
      1248,
    );
    expect(withTwo[0].kind).toBe("hero");
    expect(withTwo[0].cells.map((cell) => cell.item.item_id)).toEqual([
      "l0",
      "l1",
      "stays-in-run",
    ]);
  });

  it("caps portrait pairs at one before a hero row breaks the run", () => {
    const rows = justify(
      Array.from({ length: 4 }, (_, index) => item(`l${index}`, "L", 1)),
      1248,
    );
    expect(rows.map((row) => [row.kind, row.cells.length])).toEqual([
      ["pair", 2],
      ["hero", 2],
    ]);
    expect(rows[0].height).toBe(354);
    expect(rows[1].height).toBe(288);
    expect(rows.every((row) => fillRatio(row, 1248) >= 0.999)).toBe(true);
  });

  it("rebalances a four-L tail and sends only its boundary L to mosaic", () => {
    const tail = justify(
      Array.from({ length: 4 }, (_, index) => item(`tail-${index}`, "L", 1.5)),
      1248,
    );
    expect(tail.map((row) => [row.kind, row.cells.length])).toEqual([
      ["hero", 2],
      ["hero", 2],
    ]);
    expect(tail.every((row) => row.cells.length > 1)).toBe(true);

    const transition = justify(
      [
        ...Array.from({ length: 4 }, (_, index) =>
          item(`run-${index}`, "L", index === 3 ? 1 : 1.5),
        ),
        ...Array.from({ length: 5 }, (_, index) => item(`m${index}`, "M")),
      ],
      1248,
    );
    expect(
      transition.slice(0, 2).map((row) => [row.kind, row.cells.length]),
    ).toEqual([
      ["hero", 3],
      ["span", 6],
    ]);
    expect(
      transition
        .flatMap((row) => row.cells)
        .filter((cell) => cell.item.size === "L"),
    ).toHaveLength(4);
  });

  it("withholds an unresolved L pagination tail and bands it exactly once later", () => {
    const stable = [
      item("stable-0", "M"),
      item("stable-1", "S"),
      item("stable-2", "M"),
    ];
    const pending = item("pending-l", "L", 1);
    const before = justify(
      [...stable, pending, item("lookahead-1", "M")],
      1248,
      true,
    );
    expect(ids(before)).toEqual(stable.map((entry) => entry.item_id));

    const afterItems = [
      ...stable,
      pending,
      item("lookahead-1", "M"),
      item("lookahead-2", "S"),
      item("lookahead-3", "M"),
      item("next-l", "L", 1.8),
    ];
    const after = justify(afterItems, 1248, true);
    expect(after[0].cells.map((cell) => cell.item.item_id)).toEqual(
      before[0].cells.map((cell) => cell.item.item_id),
    );
    expect(
      after.flatMap((row) => row.cells).filter((cell) => cell.item === pending),
    ).toHaveLength(1);
    expect(ids(after)).toEqual(
      afterItems.slice(0, -1).map((entry) => entry.item_id),
    );

    const trailingRun = justify(
      [
        ...stable,
        item("run-0", "L", 1.5),
        item("run-1", "L", 1.5),
        item("unresolved", "L", 1.5),
        item("one-lookahead", "M"),
      ],
      1248,
      true,
    );
    expect(ids(trailingRun)).toEqual(stable.map((entry) => entry.item_id));
  });

  it("lays out an unresolved L tail when its section is complete", () => {
    const section = [item("large", "L", 1.5), item("small", "S")];

    expect(justify(section, 1248, true)).toEqual([]);
    expect(
      ids(justify(section, 1248, true, { completeSegment: true })),
    ).toEqual(["large", "small"]);
  });
});

describe("phone rows ranked by Size", () => {
  const largeStory = (id: string, relatedCount = 1): Story => ({
    story_id: id,
    source_count: relatedCount + 1,
    order_key: 0.9,
    size: "L",
    items: [
      item(`${id}-lead`, "L"),
      ...Array.from({ length: relatedCount }, (_, index) =>
        item(`${id}-headline-${index}`, "S"),
      ),
    ],
  });
  const geometry = (rows: LayoutRow[]) =>
    rows.map((row) => ({
      height: row.height,
      cells: row.cells.map((cell) => [cell.left, cell.width]),
    }));

  describe.each(phoneWidths)("%ipx content width", (width) => {
    const half = (width - 8) / 2;

    it("gives every L Item its own full-width 168px row, even in an even run", () => {
      const rows = phoneJustify(
        [
          item("portrait", "L", 0.8),
          item("square", "L", 1),
          item("wide", "L", 2.1),
          item("text", "L", 1, false),
        ],
        width,
      );

      expect(geometry(rows)).toEqual(
        Array.from({ length: 4 }, () => ({ height: 168, cells: [[0, width]] })),
      );
    });

    it("sets M and S two-up in equal widths: 150px with any M, 124px for S+S", () => {
      const rows = phoneJustify(
        [
          item("m0", "M"),
          item("m1", "M", 1, false),
          item("m2", "M"),
          item("s0", "S"),
          item("s1", "S", 0.8),
          item("m3", "M"),
          item("s2", "S", 1, false),
          item("s3", "S"),
        ],
        width,
      );

      const pair = [
        [0, half],
        [half + 8, half],
      ];
      expect(geometry(rows)).toEqual([
        { height: 150, cells: pair },
        { height: 150, cells: pair },
        { height: 150, cells: pair },
        { height: 124, cells: pair },
      ]);
    });

    it("keeps a trailing single M or S at half width", () => {
      const rows = phoneJustify(
        [item("m", "M"), item("l0", "L"), item("s", "S", 1, false)],
        width,
      );

      expect(geometry(rows)).toEqual([
        { height: 150, cells: [[0, half]] },
        { height: 168, cells: [[0, width]] },
        { height: 124, cells: [[0, half]] },
      ]);
    });

    it("stacks rows 8px apart", () => {
      const rows = phoneJustify(
        [
          item("l", "L"),
          item("m0", "M"),
          item("s0", "S"),
          item("s1", "S"),
          item("s2", "S"),
          item("l1", "L", 1, false),
        ],
        width,
      );

      expect(rows.map((row) => row.top)).toEqual([
        0,
        168 + 8,
        168 + 8 + 150 + 8,
        168 + 8 + 150 + 8 + 124 + 8,
      ]);
    });

    it("gives every L Story its own full-width row instead of pairing two-up", () => {
      const rows = phoneJustify(
        [
          { kind: "story", story: largeStory("left", 3) },
          { kind: "story", story: largeStory("right", 4) },
          item("l", "L"),
        ],
        width,
      );

      expect(rows.map((row) => row.cells.map((cell) => cell.width))).toEqual([
        [width],
        [width],
        [width],
      ]);
      for (const cell of rows.slice(0, 2).map((row) => row.cells[0]))
        expect(cell.headlineItemCount).toBeGreaterThan(0);
    });

    it("holds back only a trailing single while another page can still pair it", () => {
      const painted = [
        item("l0", "L"),
        item("m0", "M"),
        item("s0", "S"),
        item("s1", "S"),
        item("s2", "S"),
        item("l1", "L"),
      ];
      expect(ids(phoneJustify(painted, width, true))).toEqual(
        painted.map((value) => value.item_id),
      );

      const lone = [...painted, item("lone", "S")];
      const before = phoneJustify(lone, width, true);
      expect(ids(before)).toEqual(painted.map((value) => value.item_id));
      const after = phoneJustify([...lone, item("partner", "M")], width, true);
      expect(after.slice(0, before.length)).toEqual(before);
      expect(geometry(after.slice(before.length))).toEqual([
        {
          height: 150,
          cells: [
            [0, half],
            [half + 8, half],
          ],
        },
      ]);
      expect(
        ids(phoneJustify(lone, width, true, { completeSegment: true })),
      ).toEqual(lone.map((value) => value.item_id));
    });
  });
});

describe("phone Story rows", () => {
  const largeStory = (id: string, relatedCount = 1): Story => ({
    story_id: id,
    source_count: relatedCount + 1,
    order_key: 0.9,
    size: "L",
    items: [
      item(`${id}-lead`, "L"),
      ...Array.from({ length: relatedCount }, (_, index) =>
        item(`${id}-headline-${index}`, "S"),
      ),
    ],
  });
  // What Grid passes: measured desktop copy and related-coverage heights.
  const measured = (story: Story) => ({
    storyLeadHeights: new Map([[story.story_id, 270]]),
    storyHeadlineHeights: new Map(
      story.items
        .slice(1)
        .map((item, index) => [item.item_id, index === 0 ? 44 : 72] as const),
    ),
  });

  for (const width of phoneWidths) {
    describe(`at ${width}px`, () => {
      it("is a full-width 200px Lead plus one 52px Headline strip", () => {
        const story = largeStory("pair", 1);
        const [row, tail] = phoneJustify(
          [{ kind: "story", story }, item("tail", "M"), item("next", "S")],
          width,
          false,
          measured(story),
        );
        const [cell] = row.cells;

        expect(row.cells).toHaveLength(1);
        expect(cell.left).toBe(0);
        expect(cell.width).toBe(width);
        expect(row.height).toBe(200 + 52);
        expect(cell.height ?? row.height).toBe(252);
        expect(cell.headlineItemCount).toBe(1);
        expect(cell.headlineRemaining).toBe(0);
        expect(cell.headlineHeight).toBe(52);
        expect(tail.top).toBe(252 + 8);
      });

      it("shows the first Headline and a 44px more row when more remain", () => {
        const story = largeStory("more", 3);
        const [row] = phoneJustify(
          [{ kind: "story", story }],
          width,
          false,
          measured(story),
        );
        const [cell] = row.cells;

        expect(row.height).toBe(200 + 52 + 44);
        expect(cell.headlineItemCount).toBe(1);
        expect(cell.headlineRemaining).toBe(2);
        expect(cell.headlineHeight).toBe(52 + 44);
        expect((cell.height ?? row.height) - (cell.headlineHeight ?? 0)).toBe(
          200,
        );
      });

      it("lists every Headline in 52px strips and a 44px show-less row when expanded", () => {
        const story = largeStory("open", 3);
        const [row] = phoneJustify([{ kind: "story", story }], width, false, {
          ...measured(story),
          expandedStoryIDs: new Set(["open"]),
        });
        const [cell] = row.cells;

        expect(row.height).toBe(200 + 3 * 52 + 44);
        expect(cell.height).toBe(400);
        expect(cell.headlineItemCount).toBe(3);
        expect(cell.headlineRemaining).toBe(0);
        expect(cell.headlineExpanded).toBe(true);
        expect(cell.headlineHeight).toBe(3 * 52 + 44);
      });
    });
  }

  it("budgets the strips Cursor navigation assumes", () => {
    expect(mobileStoryHeadlineHeight).toBe(52);
    expect(mobileStoryMoreHeight).toBe(44);
  });
});

describe("layout row identity", () => {
  const row = (
    entries: Item[],
    overrides: Partial<LayoutRow> = {},
  ): LayoutRow => ({
    cells: entries.map((entry, index) => ({
      item: entry,
      width: 120,
      left: index * 130,
      effectiveSize: entry.size,
      height: 172,
      offsetY: 0,
    })),
    height: 172,
    top: 0,
    gap: 10,
    kind: "standard",
    ...overrides,
  });

  it("reuses an unchanged row when pagination appends another row", () => {
    const previous = row([item("a", "M"), item("b", "S")]);
    const equivalent = row([
      { ...item("a", "M"), read: true },
      { ...item("b", "S"), read: true },
    ]);
    const appended = row([item("c", "M")], { top: 182 });

    const stabilized = reuseLayoutRows([previous], [equivalent, appended]);

    expect(stabilized[0]).toBe(previous);
    expect(stabilized[1]).toBe(appended);
  });

  it("replaces a row whose geometry or membership changed", () => {
    const previous = row([item("a", "M"), item("b", "S")]);
    const resized = row([item("a", "M"), item("b", "S")]);
    resized.cells[0].width += 1;
    const regrouped = row([item("a", "M"), item("c", "S")]);

    expect(reuseLayoutRows([previous], [resized])[0]).toBe(resized);
    expect(reuseLayoutRows([previous], [regrouped])[0]).toBe(regrouped);
  });
});

describe("related coverage row sizing", () => {
  it("grows a long lead to retain an actionable footer and keeps it on expansion", () => {
    const story: Story = {
      story_id: "refined",
      source_count: 4,
      order_key: 0.9,
      size: "L",
      items: [
        item("lead", "L"),
        item("angle", "S"),
        item("repeat", "S"),
        item("another-angle", "S"),
      ],
    };
    const entries = [
      { kind: "story" as const, story },
      ...Array.from({ length: 12 }, (_, index) => item(index, "M")),
    ];
    const options = {
      storyLeadHeights: new Map([[story.story_id, 280]]),
      storyHeadlineHeights: new Map([
        ["angle", 72],
        ["repeat", 44],
        ["another-angle", 72],
      ]),
      storyCardMinHeight: 310,
    };
    const collapsed = justify(entries, 1248, false, options);
    expect(collapsed[0].cells[0].headlineItemCount).toBe(1);
    expect(collapsed[0].cells[0].headlineRemaining).toBe(2);
    expect(collapsed[0].cells[0].headlineHeight).toBe(72 + 33);
    expect(collapsed[0].cells[0].height).toBe(280 + 72 + 33 + 3);
    expect(collapsed[1].top).toBe(collapsed[0].height + collapsed[0].gap);
    const expanded = justify(entries, 1248, false, {
      ...options,
      expandedStoryIDs: new Set([story.story_id]),
    });
    expect(expanded[0].cells[0].headlineItemCount).toBe(1);
    expect(expanded[0].cells[0].headlineHeight).toBe(72 + 33);
    expect(expanded[0].cells[0].height).toBe(280 + 72 + 33 + 3);
    expect(expanded[0].shelf?.shown).toBe(2);
    expect(expanded[1].top).toBe(expanded[0].height + expanded[0].gap);
  });

  // A cell measured after it detached reads NaN; one bad height once blanked
  // the whole grid, because no row with a NaN height is ever visible (#58).
  it("ignores a measured height that is not a finite number", () => {
    const story: Story = {
      story_id: "detached",
      source_count: 2,
      order_key: 0.9,
      size: "L",
      items: [item("lead", "L"), item("angle", "S")],
    };
    const entries = [
      { kind: "story" as const, story },
      ...Array.from({ length: 6 }, (_, index) => item(index, "M")),
    ];
    const unmeasured = justify(entries, 1248, false, {
      storyCardMinHeight: 310,
    });
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const rows = justify(entries, 1248, false, {
        storyLeadHeights: new Map([[story.story_id, bad]]),
        storyHeadlineHeights: new Map([["angle", bad]]),
        storyCardMinHeight: 310,
      });
      expect(rows.map((row) => [row.top, row.height])).toEqual(
        unmeasured.map((row) => [row.top, row.height]),
      );
    }
  });
});

describe("story and singleton row alignment", () => {
  it("shares the tallest height across a horizontal band when stories grow or expand", () => {
    const story: Story = {
      story_id: "aligned",
      source_count: 6,
      order_key: 0.9,
      size: "L",
      items: [
        item("story-lead", "L"),
        ...Array.from({ length: 5 }, (_, index) =>
          item(`related-${index}`, "S"),
        ),
      ],
    };
    const entries = [
      item("left", "L"),
      { kind: "story" as const, story },
      item("right", "L"),
      ...Array.from({ length: 3 }, (_, index) => item(`next-${index}`, "L")),
    ];
    const options = {
      storyLeadHeights: new Map([[story.story_id, 280]]),
      storyHeadlineHeights: new Map(
        story.items.slice(1).map((member) => [member.item_id, 72]),
      ),
      storyCardMinHeight: 310,
    };
    for (const expanded of [false, true, false]) {
      const rows = justify(entries, 1481, false, {
        ...options,
        expandedStoryIDs: new Set(expanded ? [story.story_id] : []),
      });
      const row = rows[0];
      expect(row.cells.map((cell) => cell.item.item_id)).toEqual([
        "left",
        "story-lead",
        "right",
      ]);
      const height = 280 + 72 + 33 + 3;
      expect(row.cells.map((cell) => cell.height)).toEqual([
        height,
        height,
        height,
      ]);
      // Four Headlines on one shelf line.
      expect(row.height).toBe(expanded ? height + 10 + 72 + 1 : height);
      expect(rows[1].top).toBe(row.height + row.gap);
    }
  });
});

describe("the shelf under a desktop Story's row", () => {
  // The issue's table (#241).
  it.each([
    [4, 1408, { columns: 4, lines: 1, shown: 4 }],
    [5, 1408, { columns: 3, lines: 2, shown: 5 }],
    [19, 1408, { columns: 4, lines: 5, shown: 19 }],
    [19, 992, { columns: 3, lines: 7, shown: 19 }],
    [32, 1408, { columns: 4, lines: 8, shown: 32 }],
    [33, 1408, { columns: 4, lines: 6, shown: 23 }],
    [40, 1408, { columns: 4, lines: 6, shown: 23 }],
  ])("lays %i Headlines out at %ipx", (count, width, shape) => {
    expect(shelfShape(count, width)).toEqual(shape);
  });

  it("keeps the capped columns once the rest is revealed", () => {
    expect(shelfShape(33, 1408, true)).toEqual({
      columns: 4,
      lines: 9,
      shown: 33,
    });
    expect(shelfShape(46, 1800, true).columns).toBe(
      shelfShape(46, 1800).columns,
    );
  });

  const story = (count: number): Story => ({
    story_id: "big",
    source_count: count + 1,
    order_key: 0.9,
    size: "L",
    items: [
      item("lead", "L"),
      ...Array.from({ length: count }, (_, index) =>
        item(`headline-${index + 1}`, "S"),
      ),
    ],
  });
  const options = (big: Story, open: boolean, revealed = false) => ({
    storyLeadHeights: new Map([["big", 280]]),
    storyHeadlineHeights: new Map(
      big.items.slice(1).map((member) => [member.item_id, 72]),
    ),
    storyCardMinHeight: 310,
    expandedStoryIDs: new Set(open ? ["big"] : []),
    revealedStoryID: revealed ? "big" : "",
  });
  const tail = Array.from({ length: 12 }, (_, index) =>
    item(`tail-${index}`, "M"),
  );
  const bands = {
    "a plain row": (big: Story) => [
      item("left", "L"),
      { kind: "story" as const, story: big },
      item("right", "L"),
    ],
    "a tall band": (big: Story) => [
      { kind: "story" as const, story: big },
      item("beside-1", "M", 1.5),
      item("beside-2", "S", 1.5),
      item("beside-3", "S", 1.5),
      item("beside-4", "S", 1.5),
      item("beside-5", "S", 1.5),
    ],
    "a mosaic": (big: Story) => [
      {
        kind: "story" as const,
        story: {
          ...big,
          items: [item("lead", "L", 1), ...big.items.slice(1)],
        },
      },
      ...tail,
    ],
  };

  it("ends on its own Show less once the cell's can't show beside its end", () => {
    const big = story(20);
    const shelfIn = (viewportHeight: number) =>
      justify(bands["a plain row"](big), 1408, false, {
        ...options(big, true),
        viewportHeight,
      }).find((row) => row.shelf)?.shelf;
    // Five lines and the outline are 361px, under the 10px gap and the
    // cell's 33px button.
    expect(shelfIn(404)).toMatchObject({ closes: false, height: 361 });
    expect(shelfIn(403)).toMatchObject({ closes: true, height: 394 });
  });

  it.each(Object.entries(bands))(
    "goes under the whole of %s and moves only the rows below",
    (name, entries) => {
      const big = story(20);
      const closed = justify(entries(big), 1408, false, options(big, false));
      const open = justify(entries(big), 1408, false, options(big, true));
      expect(open[0].kind).toBe(
        { "a plain row": "hero", "a tall band": "tall", "a mosaic": "span" }[
          name
        ],
      );
      const box = (cell: LayoutRow["cells"][number]) => [
        cell.left,
        cell.offsetY,
        cell.width,
        cell.height,
      ];
      expect(open[0].cells.map(box)).toEqual(closed[0].cells.map(box));
      expect(open[0].cells.every((cell) => Number.isFinite(cell.height))).toBe(
        true,
      );
      const shown = closed[0].cells.find((cell) => cell.story);
      const cell = open[0].cells.find((entry) => entry.story);
      expect(cell?.headlineItemCount).toBe(shown?.headlineItemCount);
      expect(cell?.headlineExpanded).toBe(true);
      expect(shown?.headlineItemCount).toBe(1);
      // 19 Headlines: 5 lines of 72px and the outline.
      expect(open[0].shelf).toEqual({
        storyID: "big",
        top: closed[0].height + 10,
        height: 361,
        width: 1408,
        columns: 4,
        first: 2,
        shown: 19,
        hidden: 0,
        closes: false,
      });
      expect(open[0].height).toBe(closed[0].height + 10 + 361);
      for (const [index, row] of open.slice(1).entries())
        expect(row.top).toBe(closed[index + 1].top + 371);
    },
  );

  it("caps a very long shelf until the rest is revealed", () => {
    const big = story(34);
    const entries = bands["a plain row"](big);
    const [capped] = justify(entries, 1408, false, options(big, true));
    expect(capped.shelf).toMatchObject({ shown: 23, hidden: 10, height: 433 });
    const [revealed] = justify(entries, 1408, false, options(big, true, true));
    expect(revealed.shelf).toMatchObject({
      columns: 4,
      shown: 33,
      hidden: 0,
      height: 649,
    });
  });

  it("lists the Headlines the grid holds but doesn't show", () => {
    const big = story(34);
    const entries = bands["a plain row"](big);
    const headlines = big.items.slice(1).map((member) => member.item_id);
    expect([
      ...unshownHeadlines(justify(entries, 1408, false, options(big, true))),
    ]).toEqual(headlines.slice(24));
    expect([
      ...unshownHeadlines(justify(entries, 1408, false, options(big, false))),
    ]).toEqual(headlines.slice(1));
    expect(
      unshownHeadlines(justify(entries, 1408, false, options(big, true, true)))
        .size,
    ).toBe(0);
  });

  // The strip that takes the 33px footer's place is 72 or 44px tall.
  it.each([
    [72, 39],
    [44, 11],
  ])(
    "shows a lone %ipx leftover in the cell, %ipx taller",
    (height, growth) => {
      const three = story(3);
      const two = story(2);
      const heights = (big: Story) => ({
        ...options(big, false),
        storyHeadlineHeights: new Map([
          ["headline-1", 72],
          ["headline-2", height],
          ["headline-3", 72],
        ]),
      });
      const [more] = justify(
        bands["a plain row"](three),
        1408,
        false,
        heights(three),
      );
      expect(more.cells[1].headlineRemaining).toBe(2);
      for (const open of [false, true]) {
        const [row] = justify(bands["a plain row"](two), 1408, false, {
          ...heights(two),
          expandedStoryIDs: new Set(open ? ["big"] : []),
        });
        expect(row.cells[1].headlineItemCount).toBe(2);
        expect(row.cells[1].headlineRemaining).toBe(0);
        expect(row.shelf).toBeUndefined();
        expect(row.height).toBe(more.height + growth);
        const lead = (cell: LayoutRow["cells"][number]) =>
          (cell.height ?? 0) - (cell.headlineHeight ?? 0);
        expect(lead(row.cells[1])).toBe(lead(more.cells[1]));
      }
    },
  );

  it("gives a relayout that only opens the shelf a new row", () => {
    const big = story(20);
    const entries = bands["a plain row"](big);
    const closed = justify(entries, 1408, false, options(big, false));
    const open = justify(entries, 1408, false, options(big, true));
    expect(reuseLayoutRows(closed, open)[0]).toBe(open[0]);
    const again = justify(entries, 1408, false, options(big, true));
    expect(reuseLayoutRows(open, again)[0]).toBe(open[0]);
  });
});

describe("visibleRows", () => {
  const rows: LayoutRow[] = Array.from({ length: 30 }, (_, index) => ({
    kind: "standard",
    top: index * 100,
    height: 80,
    gap: 10,
    cells: [],
  }));

  it("matches intersection through unequal rows, a top slot and gaps", () => {
    let top = 57;
    const mixed = rows.map((row, i) => {
      const next = { ...row, top, height: [124, 168, 452][i % 3] };
      top += next.height + next.gap;
      return next;
    });
    const overscan = { top: 70, bottom: 500 };
    for (let scroll = 0; scroll <= top + 100; scroll += 37) {
      expect(visibleRows(mixed, scroll, 300, overscan)).toEqual(
        mixed.filter(
          (row) =>
            row.top + row.height >= scroll - overscan.top &&
            row.top <= scroll + 300 + overscan.bottom,
        ),
      );
    }
  });

  it("mounts a page ahead while retaining only a small buffer above", () => {
    expect(visibleRows(rows, 680, 400, { top: 100, bottom: 500 })).toEqual(
      rows.slice(5, 16),
    );
  });

  it("includes edge contact and excludes rows just beyond either edge", () => {
    expect(visibleRows(rows, 680, 420, { top: 100, bottom: 500 })).toEqual(
      rows.slice(5, 17),
    );
    expect(visibleRows(rows, 681, 418, { top: 100, bottom: 500 })).toEqual(
      rows.slice(6, 16),
    );
  });

  it("handles the beginning and end of the grid", () => {
    expect(visibleRows(rows, 0, 400, { top: 100, bottom: 500 })).toEqual(
      rows.slice(0, 10),
    );
    expect(visibleRows(rows, 2800, 400, { top: 100, bottom: 500 })).toEqual(
      rows.slice(27),
    );
    expect(visibleRows([], 0, 400, { top: 100, bottom: 500 })).toEqual([]);
  });
});
