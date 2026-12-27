import { phoneGridMaxWidth } from "../src/layout/justified";
import { compactHeaderMaxWidth, phoneViewportMaxWidth } from "../src/viewport";
import { animationsFinished } from "./animations";
import { nextPageTop } from "./grid-paging";
import { gridScrollbar, resizeGrid } from "./grid-resize";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";

declare global {
  interface Window {
    /** Whether two rects overlap by more than `slack` pixels on both axes. */
    rectsOverlap(
      a: DOMRectReadOnly,
      b: DOMRectReadOnly,
      slack?: number,
    ): boolean;
    /** How many times each grid cell was added to the page, by Item or Story. */
    cellMounts?: Record<string, number>;
    /** Each grid row's `top` when it first mounted, by its first cell. */
    rowFirstTops?: Record<string, number>;
  }
}

const published = "2026-09-04T18:00:00Z";
const item = (
  itemID: string,
  feedID: string,
  title: string,
  score: number,
  size: "S" | "M" | "L",
) => ({
  item_id: itemID,
  feed_id: feedID,
  feed_title: `Feed ${feedID}`,
  connector: "rss",
  url: `https://example.com/${itemID}`,
  title,
  summary: `Summary for ${title}`,
  summary_source: "feed",
  published_ts: published,
  fetched_ts: published,
  has_body: false,
  extract_quality: 0.8,
  score,
  size,
  read: false,
  signal: 0,
  hearted: false,
  ...(size === "L"
    ? { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 }
    : {}),
});

async function stubFrontPage(
  page: Page,
  stories: unknown[],
  items: unknown[],
  readBatches: Array<{ ids: string[]; read: boolean }>,
  signals: Array<{ itemID: string; value: number }> = [],
  pagination: {
    nextCursor?: string;
    nextItems?: unknown[];
    page2Gate?: Promise<void>;
    onPage2Request?: () => void;
  } = {},
) {
  await page.clock.setFixedTime(new Date("2026-09-05T18:00:00Z"));
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  // The layout checks below run in the page, so their shared helper lives there.
  await page.addInitScript(() => {
    window.rectsOverlap = (a, b, slack = 0) =>
      a.left < b.right - slack &&
      b.left < a.right - slack &&
      a.top < b.bottom - slack &&
      b.top < a.bottom - slack;
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }
    if (request.method() !== "GET") {
      if (url.pathname === "/api/items/read-batch") {
        const body = request.postDataJSON() as {
          ids: string[];
          read?: boolean;
        };
        readBatches.push({ ids: body.ids, read: body.read ?? true });
      }
      const signalMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/signal$/);
      if (signalMatch) {
        const body = request.postDataJSON() as { value: number };
        signals.push({
          itemID: decodeURIComponent(signalMatch[1]),
          value: body.value,
        });
      }
      await route.fulfill({ status: 204 });
      return;
    }
    if (url.pathname === "/api/me") {
      await route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: published,
            order_pref: "interest",
            heart_count: 0,
          },
          heart_count: 0,
          signal_count: 0,
          model: {
            explicit_count: 0,
            liked_count: 0,
            disliked_count: 0,
            implicit_count: 0,
          },
        },
      });
      return;
    }
    if (url.pathname === "/api/feeds") {
      await route.fulfill({ json: { feeds: [] } });
      return;
    }
    if (url.pathname === "/api/stories") {
      await route.fulfill({ json: { stories } });
      return;
    }
    if (url.pathname === "/api/items") {
      if (url.searchParams.has("cursor") && pagination.nextItems) {
        pagination.onPage2Request?.();
        await pagination.page2Gate;
        await route.fulfill({
          json: { items: pagination.nextItems, next_cursor: null },
        });
      } else {
        await route.fulfill({
          json: { items, next_cursor: pagination.nextCursor ?? null },
        });
      }
      return;
    }
    await route.fulfill({ json: {} });
  });
}

// The brightest photo a cell can carry: a title over it relies on the scrim.
const whitePhoto =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#fff"/></svg>';

// Lists how single Items with a lead image depart from the title-over-image
// cell: the image fills the cell, the title and feed line sit inside it, and
// the age and unread dot sit in the top-right corner.
function singleImageCellProblems(grid: Element): string[] {
  const problems: string[] = [];
  const cells = grid.querySelectorAll<HTMLElement>(
    ".grid-cell[data-item-id]:not([data-story-id])",
  );
  for (const cell of cells) {
    const img = cell.querySelector(":scope > img");
    if (!img) continue;
    const id = cell.dataset.itemId;
    const box = cell.getBoundingClientRect();
    const media = img.getBoundingClientRect();
    const inner = {
      top: box.top + cell.clientTop,
      left: box.left + cell.clientLeft,
      width: cell.clientWidth,
      height: cell.clientHeight,
    };
    if (
      Math.abs(media.top - inner.top) > 1 ||
      Math.abs(media.left - inner.left) > 1 ||
      Math.abs(media.width - inner.width) > 1 ||
      Math.abs(media.height - inner.height) > 1
    )
      problems.push(`${id}: image does not cover the cell`);
    const onImage = (element: Element | null, what: string) => {
      const r = element?.getBoundingClientRect();
      if (!r || r.width === 0) return problems.push(`${id}: no ${what}`);
      const out = Math.max(
        media.top - r.top,
        r.bottom - media.bottom,
        media.left - r.left,
        r.right - media.right,
      );
      if (out > 1)
        problems.push(
          `${id}: ${what} is ${Math.round(out)}px outside the image`,
        );
    };
    const title = cell.querySelector(".cell-copy h2");
    const meta = cell.querySelector<HTMLElement>(".cell-meta");
    const feed = meta?.querySelector<HTMLElement>(".cell-feed");
    onImage(title, "title");
    onImage(meta, "feed line");
    const summary = cell.querySelector(".cell-copy p");
    if (summary && summary.getBoundingClientRect().height > 0)
      onImage(summary, "summary");
    if (
      title &&
      meta &&
      meta.getBoundingClientRect().top < title.getBoundingClientRect().bottom
    )
      problems.push(`${id}: feed line is not under the title`);
    // A Read cell's feed line ends on its read mark (#98).
    const readMark = meta?.querySelector<HTMLElement>(".refined-read-label");
    const feedLine = [feed?.innerText, readMark?.innerText]
      .join(" ")
      .trim()
      .split(/\s+/)
      .join(" ");
    if (
      meta &&
      feed &&
      meta.innerText.trim().split(/\s+/).join(" ") !== feedLine
    )
      problems.push(`${id}: feed line reads "${meta.innerText.trim()}"`);
    if (feed) {
      const style = getComputedStyle(feed);
      if (
        style.whiteSpace !== "nowrap" ||
        style.textOverflow !== "ellipsis" ||
        style.overflowX !== "hidden"
      )
        problems.push(`${id}: feed name is not one ellipsed line`);
    }
    const corner = cell.querySelector(".cell-corner");
    const c = corner?.getBoundingClientRect();
    if (
      !corner ||
      !c ||
      c.width === 0 ||
      c.top - box.top > 14 ||
      box.right - c.right > 60
    )
      problems.push(`${id}: corner is not at the top right`);
    const age = corner?.querySelector(".cell-age, .expiry-pill");
    if (!age || age.getBoundingClientRect().width === 0)
      problems.push(`${id}: corner shows no age`);
    const t = title?.getBoundingClientRect();
    for (const control of [age, cell.querySelector(".peek-pill > span")]) {
      const r = control?.getBoundingClientRect();
      if (t && r && r.width > 0 && window.rectsOverlap(t, r))
        problems.push(
          `${id}: title runs into the corner by ${Math.round(Math.min(t.right, r.right) - Math.max(t.left, r.left))}×${Math.round(Math.min(t.bottom, r.bottom) - Math.max(t.top, r.top))}px`,
        );
    }
    const unread = /, unread/.test(
      cell.querySelector(".cell-main")?.getAttribute("aria-label") ?? "",
    );
    const dots = [...cell.querySelectorAll(".unread-dot")].filter(
      (dot) => dot.getBoundingClientRect().width > 0,
    );
    if (unread && !(dots.length === 1 && corner?.contains(dots[0])))
      problems.push(`${id}: unread dot is not in the corner`);
    const d = dots[0]?.getBoundingClientRect();
    const a = age?.getBoundingClientRect();
    if (d && a && Math.max(d.left - a.right, a.left - d.right) > 10)
      problems.push(`${id}: unread dot is not beside the age`);
    if (!unread && dots.length > 0)
      problems.push(`${id}: read cell shows an unread dot`);
  }
  return problems;
}

// Lists how Story cells with a lead image depart from the image-cell anatomy:
// the image fills the Lead, the title and feed name sit on it, the Source count
// is at the top left, the age and unread dot are at the top right, and any
// Headline strip starts where the image ends. `unread` holds the Story IDs
// whose Lead should show an unread dot.
function storyCellProblems(grid: Element, unread: string[]): string[] {
  const problems: string[] = [];
  const visible = (element: Element | null | undefined) => {
    const r = element?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? r : undefined;
  };
  for (const cell of grid.querySelectorAll<HTMLElement>(
    ".grid-cell[data-story-id]",
  )) {
    const id = cell.dataset.storyId ?? "";
    const img = cell.querySelector(".story-media img, :scope > img");
    if (!img) continue;
    const shell = cell.querySelector(".story-lead-shell");
    const box = cell.getBoundingClientRect();
    const lead = shell
      ? shell.getBoundingClientRect()
      : new DOMRect(
          box.left + cell.clientLeft,
          box.top + cell.clientTop,
          cell.clientWidth,
          cell.clientHeight,
        );
    const media = img.getBoundingClientRect();
    if (
      Math.abs(media.top - lead.top) > 1 ||
      Math.abs(media.left - lead.left) > 1 ||
      Math.abs(media.right - lead.right) > 1 ||
      Math.abs(media.bottom - lead.bottom) > 1
    )
      problems.push(`${id}: image does not cover the Lead`);
    const onImage = (element: Element | null, what: string) => {
      const r = visible(element);
      if (!r) return problems.push(`${id}: no ${what}`);
      const out = Math.max(
        media.top - r.top,
        r.bottom - media.bottom,
        media.left - r.left,
        r.right - media.right,
      );
      if (out > 1)
        problems.push(
          `${id}: ${what} is ${Math.round(out)}px outside the image`,
        );
    };
    const title = cell.querySelector(".story-lead h2, .cell-copy h2");
    const meta = cell.querySelector<HTMLElement>(".story-meta, .cell-meta");
    const feed = meta?.querySelector<HTMLElement>(".story-feed, .cell-feed");
    onImage(title, "title");
    onImage(meta, "feed line");
    const summary = cell.querySelector(".story-lead p, .cell-copy p");
    if (visible(summary)) onImage(summary, "summary");
    const t = visible(title);
    const m = visible(meta);
    if (t && m && m.top < t.bottom)
      problems.push(`${id}: feed line is not under the title`);
    // An M Story's Source count ends its feed line; an L Story's is at the
    // top left (#87).
    const count = cell.querySelector<HTMLElement>(
      '[role="img"][aria-label$=" sources"]',
    );
    const countOnFeedLine = cell.classList.contains("size-m");
    const words = (text: string | undefined) =>
      (text ?? "").trim().split(/\s+/).join(" ");
    // A Read Story's feed line ends on its read mark (#98).
    const readMark = meta?.querySelector<HTMLElement>(".refined-read-label");
    const feedLine = [
      feed?.innerText,
      countOnFeedLine ? count?.innerText : "",
      readMark?.innerText,
    ].join(" ");
    if (!meta || !feed || words(meta.innerText) !== words(feedLine))
      problems.push(`${id}: feed line reads "${meta?.innerText.trim()}"`);
    let badge: DOMRect | undefined;
    if (countOnFeedLine) {
      if (!count || !visible(count) || !meta?.contains(count))
        problems.push(`${id}: Source count is not on the feed line`);
    } else {
      badge = visible(count);
      if (!badge || badge.top - lead.top > 14 || badge.left - lead.left > 14)
        problems.push(`${id}: Source count is not at the top left`);
    }
    const corner = cell.querySelector(".cell-corner");
    const c = visible(corner);
    if (!c || c.top - lead.top > 14 || lead.right - c.right > 60)
      problems.push(`${id}: corner is not at the top right`);
    const age = visible(corner?.querySelector(".cell-age, .expiry-pill"));
    if (!age) problems.push(`${id}: corner shows no age`);
    for (const r of [
      age,
      badge,
      visible(cell.querySelector(".peek-pill > span")),
    ])
      if (t && r && window.rectsOverlap(t, r))
        problems.push(
          `${id}: title runs into the top of the Lead by ${Math.round(Math.min(t.right, r.right) - Math.max(t.left, r.left))}×${Math.round(Math.min(t.bottom, r.bottom) - Math.max(t.top, r.top))}px`,
        );
    const headlines = cell.querySelector(".story-headlines");
    const dots = [...cell.querySelectorAll(".unread-dot")].filter(
      (dot) => visible(dot) && !headlines?.contains(dot),
    );
    if (unread.includes(id)) {
      if (!(dots.length === 1 && corner?.contains(dots[0])))
        problems.push(`${id}: unread dot is not in the corner`);
      const d = dots[0]?.getBoundingClientRect();
      if (d && age && Math.max(d.left - age.right, age.left - d.right) > 10)
        problems.push(`${id}: unread dot is not beside the age`);
    } else if (dots.length > 0)
      problems.push(`${id}: read Lead shows an unread dot`);
    const strip = visible(headlines);
    if (strip && Math.abs(strip.top - media.bottom) > 1)
      problems.push(`${id}: blank band between the Lead and its Headlines`);
  }
  return problems;
}

// Lists how a phone Story's Headline strips depart from one 52px full-width
// tap target each, with the unread dot, feed name and age over a title that
// stays on one line. `unread` holds the Member IDs that should show a dot.
function phoneHeadlineStripProblems(grid: Element, unread: string[]): string[] {
  const problems: string[] = [];
  for (const strip of grid.querySelectorAll<HTMLElement>(
    "[data-story-id] .story-headline",
  )) {
    const id = strip.dataset.focusId ?? "";
    const cell = strip.closest<HTMLElement>(".grid-cell");
    if (!cell) continue;
    const r = strip.getBoundingClientRect();
    if (Math.abs(r.height - 52) > 0.5)
      problems.push(`${id}: strip is ${r.height}px tall`);
    if (Math.abs(r.width - cell.clientWidth) > 1)
      problems.push(`${id}: strip is not the full cell width`);
    const source = strip.querySelector<HTMLElement>(".story-related-source");
    const s = source?.getBoundingClientRect();
    if (!source || !s || s.width === 0)
      problems.push(`${id}: strip shows no feed name and age`);
    else if (!/ · \d+[mhd]$/.test(source.innerText.trim()))
      problems.push(`${id}: strip source reads "${source.innerText}"`);
    const title = strip.querySelector<HTMLElement>(".story-related-title");
    if (title) {
      const style = getComputedStyle(title);
      if (
        title.getBoundingClientRect().height >
          Number.parseFloat(style.lineHeight) + 1 ||
        style.whiteSpace !== "nowrap" ||
        style.textOverflow !== "ellipsis"
      )
        problems.push(`${id}: title is not one ellipsed line`);
    }
    for (const part of [source, title]) {
      const p = part?.getBoundingClientRect();
      if (p && p.width > 0 && (p.top < r.top - 1 || p.bottom > r.bottom + 1))
        problems.push(`${id}: copy overflows the strip`);
    }
    const dots = [...strip.querySelectorAll(".unread-dot")].filter(
      (dot) => dot.getBoundingClientRect().width > 0,
    );
    if (unread.includes(id) !== (dots.length === 1))
      problems.push(
        `${id}: ${dots.length} unread dots for a${unread.includes(id) ? "n unread" : " read"} Member`,
      );
  }
  return problems;
}

// Contrast between a cell's title colour and the brightest scrim pixel beside
// its first line, measured from a screenshot of the painted cell.
async function titleContrast(page: Page, cellSelector: string) {
  const cell = page.locator(cellSelector);
  const title = cell.locator(".cell-copy h2");
  const measure = () =>
    title.evaluate((h2) => {
      const r = h2.getBoundingClientRect();
      const style = getComputedStyle(h2);
      return {
        x: r.left,
        y: r.top,
        line: Number.parseFloat(style.lineHeight),
        color: style.color,
      };
    });
  // The clip is only the title's backdrop if the title held still while the
  // screenshot was taken; a relayout can move or replace it (#58).
  let geometry = await measure();
  let png: Buffer = Buffer.alloc(0);
  await expect(async () => {
    await title.scrollIntoViewIfNeeded();
    const before = await measure();
    png = await page.screenshot({
      clip: { x: before.x - 9, y: before.y, width: 7, height: before.line },
    });
    geometry = await measure();
    expect(geometry, "title moved during its screenshot").toEqual(before);
  }).toPass();
  return page.evaluate(
    async ({ data, color }) => {
      const luminance = (r: number, g: number, b: number) => {
        const channel = (value: number) => {
          const v = value / 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) return 0;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let background = 0;
      for (let i = 0; i < pixels.length; i += 4)
        background = Math.max(
          background,
          luminance(pixels[i], pixels[i + 1], pixels[i + 2]),
        );
      const [r, g, b] = (color.match(/\d+/g) ?? []).map(Number);
      return (luminance(r, g, b) + 0.05) / (background + 0.05);
    },
    { data: png.toString("base64"), color: geometry.color },
  );
}

test.describe("mobile front-page Size grammar", () => {
  test.use({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true,
  });

  test("ranks phone rows by Size and expands the full-width lead card", async ({
    page,
  }) => {
    const leadStory = {
      story_id: "mobile-lead-story",
      source_count: 4,
      order_key: 0.99,
      size: "L",
      items: [
        {
          ...item(
            "mobile-lead",
            "lead",
            "FBI Probes Service Selling 153M+ Drivers Licenses",
            0.99,
            "L",
          ),
          story_id: "mobile-lead-story",
        },
        ...[
          ["mobile-related-one", "9to5Mac", "First related headline"],
          ["mobile-related-two", "Techmeme", "Second related headline"],
          ["mobile-related-three", "The Verge", "Third related headline"],
        ].map(([itemID, feedID, title], index) => ({
          ...item(itemID, feedID, title, 0.9 - index * 0.01, "S"),
          story_id: "mobile-lead-story",
        })),
      ],
    };
    const imageStory = {
      story_id: "mobile-image-story",
      source_count: 5,
      order_key: 0.98,
      size: "L",
      items: [
        {
          ...item(
            "mobile-image-lead",
            "overworld",
            "Until Dawn 2 Reveals Release Date in New Trailer",
            0.98,
            "L",
          ),
          story_id: "mobile-image-story",
        },
        {
          ...item(
            "mobile-image-related",
            "ign",
            "Other game coverage",
            0.8,
            "S",
          ),
          story_id: "mobile-image-story",
        },
        {
          ...item(
            "mobile-image-related-two",
            "gamespot",
            "Release date analysis",
            0.79,
            "S",
          ),
          story_id: "mobile-image-story",
        },
        {
          ...item(
            "mobile-image-related-three",
            "polygon",
            "What the new trailer reveals",
            0.78,
            "S",
          ),
          story_id: "mobile-image-story",
        },
      ],
    };
    const textStory = {
      story_id: "mobile-text-story",
      source_count: 8,
      order_key: 0.97,
      size: "L",
      items: [
        {
          ...item(
            "mobile-text-lead",
            "maps",
            "Apple Maps changes name of Lake Ontario to Lake America",
            0.97,
            "L",
          ),
          story_id: "mobile-text-story",
          media_url: undefined,
          media_w: undefined,
          media_h: undefined,
        },
        {
          ...item(
            "mobile-text-related",
            "mac",
            "Other maps coverage",
            0.79,
            "S",
          ),
          story_id: "mobile-text-story",
        },
      ],
    };
    const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
    await page.addInitScript(() => localStorage.setItem("sema:theme", "dark"));
    await stubFrontPage(
      page,
      [leadStory, imageStory, textStory],
      [
        item("mobile-large", "large", "A large single Item", 0.9, "L"),
        { ...item("mobile-m0", "m0", "A medium Item", 0.8, "M"), ...photo },
        item("mobile-s0", "s0", "A small Item", 0.7, "S"),
        {
          ...item("mobile-s1", "s1", "Another small Item", 0.6, "S"),
          ...photo,
        },
        item("mobile-s2", "s2", "A third small Item", 0.5, "S"),
        item("mobile-m1", "m1", "A trailing medium Item", 0.4, "M"),
      ],
      [],
    );

    await page.goto("/");

    await expect(page.locator(".grid-cell")).toHaveCount(9);
    for (const [storyID, sources] of [
      ["mobile-lead-story", 4],
      ["mobile-image-story", 5],
      ["mobile-text-story", 8],
    ] as const) {
      const story = page.locator(`[data-story-id="${storyID}"]`);
      await expect(
        story.getByRole("img", { name: `${sources} sources` }),
      ).toBeVisible();
      await expect(story.locator(".story-headline").first()).toBeVisible();
    }
    // Every L Item or Story takes the full width; M and S sit two-up. Read
    // in one layout and polled: each width is a share of the first row's,
    // and the grid lays its rows out from a ResizeObserver.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const rect = (selector: string) =>
            document.querySelector(selector)?.getBoundingClientRect();
          const grid = rect(".grid-row");
          if (!grid) return ["no grid row"];
          const full = grid.width;
          const half = (full - 8) / 2;
          const problems: string[] = [];
          const near = (name: string, actual: number, expected: number) => {
            if (Math.abs(actual - expected) >= 0.5)
              problems.push(`${name}: ${actual}, not ${expected}`);
          };
          const cell = (id: string, width: number, height?: number) => {
            const box = rect(`[data-item-id="${id}"], [data-story-id="${id}"]`);
            if (!box) {
              problems.push(`${id}: missing`);
              return new DOMRect();
            }
            near(`${id} width`, box.width, width);
            if (height !== undefined) near(`${id} height`, box.height, height);
            return box;
          };
          cell("mobile-lead-story", full);
          cell("mobile-image-story", full);
          cell("mobile-text-story", full);
          cell("mobile-large", full, 168);
          const m0 = cell("mobile-m0", half, 150);
          const s0 = cell("mobile-s0", half, 150);
          near("s0 beside m0", s0.y, m0.y);
          near("s0 after m0", s0.x - m0.x, half + 8);
          const s1 = cell("mobile-s1", half, 124);
          const s2 = cell("mobile-s2", half, 124);
          near("s2 beside s1", s2.y, s1.y);
          near("s1 under m0", s1.y - (m0.y + m0.height), 8);
          near("m1 at the row start", cell("mobile-m1", half, 150).x, grid.x);
          return problems;
        }),
      )
      .toEqual([]);

    await page.screenshot({ path: "/tmp/sema-mobile-initial.png" });
    const leadCard = page.locator('[data-story-id="mobile-lead-story"]');
    await expect(
      leadCard.getByText("top 10%").filter({ visible: true }),
    ).toHaveCount(0);
    const collapsedHeadlines = leadCard.locator(".story-headline");
    await expect(collapsedHeadlines).toHaveCount(1);
    await expect
      .poll(() =>
        collapsedHeadlines
          .first()
          .evaluate((element) => element.getBoundingClientRect().height),
      )
      .toBe(52);
    await leadCard.screenshot({
      path: "/tmp/sema-mobile-lead-collapsed.png",
    });

    await leadCard.dispatchEvent("mouseover");
    await expect(leadCard).toHaveClass(/focused/);
    await expect
      .poll(() =>
        leadCard.evaluate((element) => getComputedStyle(element).outlineStyle),
      )
      .toBe("none");

    await leadCard.getByRole("button", { name: "+2 more" }).click();
    await expect(leadCard.locator(".story-headline")).toHaveCount(3);
    await expect(
      leadCard.getByRole("button", { name: "Show less" }),
    ).toBeVisible();
    await expect(leadCard.locator(".story-related-title")).toHaveText([
      "First related headline",
      "Second related headline",
      "Third related headline",
    ]);
    await leadCard.screenshot({
      path: "/tmp/sema-mobile-lead-expanded.png",
    });

    await leadCard.getByRole("button", { name: "Show less" }).click();
    await expect(leadCard.locator(".story-headline")).toHaveCount(1);
    await expect(
      leadCard.getByRole("button", { name: "+2 more" }),
    ).toBeVisible();

    // A Story's sheet lists every Headline.
    await page
      .locator('[data-story-id="mobile-image-story"] .story-lead')
      .focus();
    await page.keyboard.press("Shift+F10");
    const sheet = page.getByRole("dialog", {
      name: "Actions for Until Dawn 2 Reveals Release Date in New Trailer",
    });
    await expect(page.locator(".reader-scroll")).toHaveCount(0);
    await expect(sheet).toContainText("5 sources · Feed overworld · 1d");
    const sheetHeadlines = sheet.locator(".sheet-headline");
    await expect(sheetHeadlines).toHaveCount(3);
    await expect(sheetHeadlines.locator(".story-related-source")).toHaveText([
      "Feed ign · 1d",
      "Feed gamespot · 1d",
      "Feed polygon · 1d",
    ]);
    await expect(sheetHeadlines.locator(".story-related-title")).toHaveText([
      "Other game coverage",
      "Release date analysis",
      "What the new trailer reveals",
    ]);

    await sheet.screenshot({
      path: "/tmp/sema-mobile-story-headlines-sheet.png",
    });

    await sheetHeadlines.nth(1).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".reader-scroll")).toBeVisible();
    await expect(page.locator(".article h1")).toHaveText(
      "Release date analysis",
    );
  });

  for (const theme of ["light", "dark"] as const) {
    test(`a Headline strip opens its Member and Lead actions stay on the Lead in ${theme}`, async ({
      page,
    }) => {
      const members: Parameters<typeof item>[] = [
        ["strip-lead", "lead", "A Story Lead over its photo", 0.99, "L"],
        ["strip-one", "one", "The first Member's own angle", 0.9, "S"],
        ["strip-two", "two", "The second Member's own angle", 0.8, "S"],
      ];
      const story = {
        story_id: "strip-story",
        source_count: 3,
        order_key: 0.99,
        size: "L",
        items: members.map((member) => ({
          ...item(...member),
          story_id: "strip-story",
        })),
      };
      const readBatches: Array<{ ids: string[]; read: boolean }> = [];
      const signals: Array<{ itemID: string; value: number }> = [];
      await page.addInitScript(
        (theme) => localStorage.setItem("sema:theme", theme),
        theme,
      );
      await stubFrontPage(
        page,
        [story],
        [item("strip-tail", "tail", "A medium Item", 0.5, "M")],
        readBatches,
        signals,
      );
      await page.goto("/");
      await page.locator(".filter-button").tap();
      await page
        .getByRole("switch", { name: "Unread only", exact: true })
        .uncheck();
      await page.getByRole("button", { name: "Close filter" }).tap();

      const grid = page.locator(".grid-scroll");
      const cell = page.locator('[data-story-id="strip-story"]');
      await expect(cell.locator(".story-headline")).toHaveCount(1);
      await expect
        .poll(() => grid.evaluate(storyCellProblems, ["strip-story"]))
        .toEqual([]);
      await expect
        .poll(() => grid.evaluate(phoneHeadlineStripProblems, ["strip-one"]))
        .toEqual([]);
      const strip = cell.locator(".story-headline");
      await expect(strip).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(cell.locator(".story-headlines")).toHaveCSS(
        "background-color",
        theme === "light" ? "rgb(255, 255, 255)" : "rgb(23, 24, 26)",
      );
      await expect(strip.locator(".story-related-title")).toHaveCSS(
        "color",
        theme === "light" ? "rgb(61, 67, 75)" : "rgb(199, 204, 211)",
      );
      await expect(strip.locator(".unread-dot")).toHaveCSS(
        "box-shadow",
        theme === "light" ? "rgb(20, 22, 26) 0px 0px 0px 1.5px" : "none",
      );
      await expect(strip).toHaveAccessibleName(
        "Open The first Member's own angle",
      );
      await cell.screenshot({ path: `/tmp/sema-mobile-strip-${theme}.png` });

      // Bury acts on the Lead only; Mark read reaches every Member.
      await cell.locator(".story-lead").focus();
      await page.keyboard.press("Shift+F10");
      const sheet = page.getByRole("dialog", {
        name: "Actions for A Story Lead over its photo",
      });
      await sheet.getByRole("button", { name: "Bury" }).tap();
      await expect
        .poll(() => signals)
        .toEqual([{ itemID: "strip-lead", value: -1 }]);
      await cell.locator(".story-lead").focus();
      await page.keyboard.press("Shift+F10");
      await sheet.getByRole("button", { name: "Mark read" }).tap();
      await expect
        .poll(() => readBatches.at(-1)?.ids)
        .toEqual(["strip-lead", "strip-one", "strip-two"]);

      await strip.tap();
      await expect(page.locator(".reader-scroll")).toBeVisible();
      await expect(page.locator(".article h1")).toHaveText(
        "The first Member's own angle",
      );
    });
  }
});

test("holds below-floor stories until page 2 without moving painted cells", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 5000 });
  const firstPage = Array.from({ length: 45 }, (_, index) =>
    item(
      `page-1-${index}`,
      `feed-${index}`,
      `Page 1 item ${index}`,
      1.3 - index * 0.01,
      "L",
    ),
  );
  const secondPage = Array.from({ length: 6 }, (_, index) =>
    item(
      `page-2-${index}`,
      `later-feed-${index}`,
      `Page 2 item ${index}`,
      0.6 - index * 0.01,
      "M",
    ),
  );
  const heldStory = {
    story_id: "held-story",
    source_count: 2,
    order_key: 0.7,
    size: "M",
    items: [
      {
        ...item("held-lead", "held-one", "Held story", 0.65, "M"),
        story_id: "held-story",
      },
      {
        ...item("held-headline", "held-two", "Held coverage", 0.64, "S"),
        story_id: "held-story",
      },
    ],
  };
  let releasePage2 = () => {};
  const page2Gate = new Promise<void>((resolve) => {
    releasePage2 = resolve;
  });
  let page2Requests = 0;
  await stubFrontPage(page, [heldStory], firstPage, [], [], {
    nextCursor: "page-2",
    nextItems: secondPage,
    page2Gate,
    onPage2Request: () => {
      page2Requests++;
    },
  });

  await page.goto("/");
  await expect(page.locator('[data-item-id="page-1-0"]')).toBeVisible();
  await expect.poll(() => page2Requests).toBe(1);
  await expect(page.locator('[data-story-id="held-story"]')).toHaveCount(0);

  const geometry = () =>
    page.locator("[data-item-id]").evaluateAll((cells) =>
      Object.fromEntries(
        cells.map((cell) => {
          const element = cell as HTMLElement;
          const row = element.closest<HTMLElement>(".grid-row");
          return [
            element.dataset.itemId ?? "",
            {
              top:
                (Number.parseFloat(row?.style.top ?? "") || 0) +
                element.offsetTop,
              left: element.offsetLeft,
              width: element.offsetWidth,
              height: element.offsetHeight,
            },
          ];
        }),
      ),
    );
  const before = await geometry();
  expect(Object.keys(before).length).toBeGreaterThan(0);

  releasePage2();
  await expect(page.locator('[data-story-id="held-story"]')).toBeVisible();
  await expect(page.locator('[data-item-id="page-2-0"]')).toBeVisible();
  const after = await geometry();

  expect(
    Object.fromEntries(
      Object.entries(before).filter(
        ([id, position]) =>
          JSON.stringify(after[id]) !== JSON.stringify(position),
      ),
    ),
  ).toEqual({});
});

test("M story cells use singleton anatomy and lead-scoped sheet actions", async ({
  page,
}) => {
  const lead = {
    ...item("m-lead", "one", "Medium story lead", 0.7, "M"),
    media_url: "/sema-mark.svg",
    media_w: 320,
    media_h: 180,
    story_id: "medium-story",
  };
  const headline = {
    ...item("m-headline", "two", "Other coverage", 0.6, "S"),
    story_id: "medium-story",
  };
  const story = {
    story_id: "medium-story",
    source_count: 2,
    order_key: 0.8,
    size: "M",
    items: [lead, headline],
  };
  const readBatches: Array<{ ids: string[]; read: boolean }> = [];
  const signals: Array<{ itemID: string; value: number }> = [];
  await stubFrontPage(
    page,
    [story],
    [item("singleton", "three", "Singleton", 0.5, "M")],
    readBatches,
    signals,
  );
  await page.goto("/");

  const storyCell = page.locator('[data-story-id="medium-story"]');
  await expect(storyCell.locator(":scope > img")).toHaveCount(1);
  await expect(storyCell.locator(".cell-copy h2")).toHaveText(
    "Medium story lead",
  );
  await expect(storyCell.locator(".cell-meta")).toContainText("Feed one");
  const storyCount = storyCell.locator(".cell-meta").getByLabel("2 sources");
  await expect(storyCount).toBeVisible();
  await expect(storyCell.locator(".story-badges")).toHaveCount(0);
  await expect(storyCell.locator(".story-headlines")).toHaveCount(0);
  await expect
    .poll(() => page.locator(".grid-scroll").evaluate(storyCellProblems, []))
    .toEqual([]);
  await page.screenshot({ path: "/tmp/sema-medium-story.png" });

  // The feed line's count stays under hover, unlike the band's chips.
  await storyCell.hover();
  await expect(storyCell.locator(".cell-actions")).toHaveCSS("opacity", "1");
  await expect(storyCount).toHaveCSS("opacity", "1");
  await storyCell.getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", {
    name: "Actions for Medium story lead",
  });
  await expect(sheet).toContainText("2 sources");
  const sheetHeadline = sheet.locator(".sheet-headline");
  await expect(sheetHeadline).toHaveCount(1);
  await expect(sheetHeadline.locator(".story-related-source")).toHaveText(
    "Feed two · 1d",
  );
  await expect(sheetHeadline.locator(".story-related-title")).toHaveText(
    "Other coverage",
  );

  await sheet.getByRole("button", { name: "Bury" }).click();
  await expect
    .poll(() => signals)
    .toContainEqual({
      itemID: "m-lead",
      value: -1,
    });

  await storyCell.hover();
  await storyCell.getByRole("button", { name: "More actions" }).click();
  await sheet.getByRole("button", { name: "Mark read" }).click();
  await expect
    .poll(() => readBatches.at(-1)?.ids)
    .toEqual(["m-lead", "m-headline"]);

  await storyCell.dispatchEvent("pointerdown", {
    pointerType: "touch",
    clientX: 20,
    clientY: 20,
  });
  await expect(sheet).toBeVisible();
});

test("editorial story actions match singleton hover behavior and light colors", async ({
  page,
}) => {
  const lead = {
    ...item("story-lead", "one", "Story lead", 0.8, "L"),
    story_id: "story-actions",
  };
  const story = {
    story_id: "story-actions",
    source_count: 2,
    order_key: 0.9,
    size: "L",
    items: [
      lead,
      {
        ...item("story-headline", "two", "Other coverage", 0.7, "S"),
        story_id: "story-actions",
      },
    ],
  };
  await page.addInitScript(() => localStorage.setItem("sema:theme", "light"));
  await stubFrontPage(
    page,
    [story],
    [
      {
        ...item("singleton", "three", "Singleton", 0.6, "M"),
        media_url: "/sema-mark.svg",
        media_w: 320,
        media_h: 180,
      },
    ],
    [],
  );
  await page.goto("/");

  const storyCell = page.locator('[data-story-id="story-actions"]');
  const storyActions = storyCell.locator(".story-actions");
  const singletonActions = page
    .locator('[data-item-id="singleton"]')
    .locator(".cell-actions");
  const storyBadges = storyCell.locator(".story-badges");

  // The Source count holds the top left until the actions take its place.
  await expect(storyBadges).toHaveCSS("opacity", "1");
  await expect(storyActions.locator("button.more")).toHaveCSS("opacity", "0");
  await expect(storyActions.locator("button.more")).toHaveCSS(
    "pointer-events",
    "none",
  );

  const cellOffset = (element: typeof storyActions) =>
    element.evaluate((node) => {
      const cell = node.closest(".grid-cell");
      if (!cell) throw new Error("grid cell unavailable");
      const elementRect = node.getBoundingClientRect();
      const cellRect = cell.getBoundingClientRect();
      return {
        left: Math.round(elementRect.left - cellRect.left),
        top: Math.round(elementRect.top - cellRect.top),
      };
    });
  expect(await cellOffset(storyActions)).toEqual(
    await cellOffset(singletonActions),
  );

  await storyCell.hover();
  await expect(storyBadges).toHaveCSS("opacity", "0");
  await expect(storyActions.locator("button.more")).toHaveCSS("opacity", "1");
  await expect(storyActions.locator("button.more")).toHaveCSS(
    "pointer-events",
    "auto",
  );

  const actionColors = async (actions: typeof storyActions) =>
    actions.getByRole("button", { name: "More actions" }).evaluate((button) => {
      const style = getComputedStyle(button);
      return { background: style.backgroundColor, foreground: style.color };
    });
  expect(await actionColors(storyActions)).toEqual(
    await actionColors(singletonActions),
  );

  const headline = storyCell.locator(".story-headline").first();
  await headline.hover();
  await expect(headline).toHaveClass(/focused/);
  await expect(headline).toHaveCSS("background-color", "rgb(239, 236, 229)");
  await expect(headline).toHaveCSS("outline-style", "none");
  await headline.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await expect(headline).toHaveCSS("outline-style", "solid");
  await expect(headline).toBeFocused();
  // Let both queued arrow-key focus moves settle before leaving the grid.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

  await page.locator(".app-header a").first().focus();
  await page.locator(".app-header").hover();
  await expect(storyBadges).toHaveCSS("opacity", "1");
  await expect(storyActions.locator("button.more")).toHaveCSS("opacity", "0");
  await storyActions.getByRole("button", { name: "More actions" }).focus();
  await expect(storyBadges).toHaveCSS("opacity", "0");
  await expect(storyActions.locator("button.more")).toHaveCSS("opacity", "1");
  await expect(storyActions.locator("button.more")).toHaveCSS(
    "pointer-events",
    "auto",
  );
});

for (const selector of [".story-lead", ".story-headline"]) {
  test(`Space pages the grid from a focused ${selector}`, async ({ page }) => {
    const lead = {
      ...item("lead", "one", "Lead coverage", 0.9, "L"),
      story_id: "story-one",
    };
    const headline = {
      ...item("headline", "two", "Another source", 0.8, "S"),
      story_id: "story-one",
    };
    await stubFrontPage(
      page,
      [
        {
          story_id: "story-one",
          source_count: 2,
          order_key: 0.9,
          size: "L",
          items: [lead, headline],
        },
      ],
      Array.from({ length: 20 }, (_, index) =>
        item(`trailing-${index}`, "three", `Trailing item ${index}`, 0.5, "S"),
      ),
      [],
    );
    await page.goto("/");
    const control = page.locator(selector).first();
    await control.focus();
    await expect(control).toBeFocused();
    const grid = page.locator(".grid-scroll");
    const top = await grid.evaluate((element) => element.scrollTop);
    const target = await nextPageTop(grid);
    await page.keyboard.press("Space");
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBe(target);
    await expect(page.locator(".reader")).toHaveCount(0);
    await page.keyboard.press("Shift+Space");
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBe(top);
    await expect(page.locator(".reader")).toHaveCount(0);
  });
}

for (const width of [1024, 768]) {
  test(`arrows follow visual rows with an offscreen story at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const lead = {
      ...item("lead", "one", "Offscreen story", 0.1, "L"),
      story_id: "story-one",
    };
    await stubFrontPage(
      page,
      [
        {
          story_id: "story-one",
          source_count: 1,
          order_key: 0.1,
          size: "L",
          items: [lead],
        },
      ],
      Array.from({ length: 40 }, (_, index) =>
        item(
          `cell-${index}`,
          "two",
          `Grid cell ${index}`,
          0.9 - index / 100,
          "S",
        ),
      ),
      [],
    );
    await page.goto("/");
    const row = page.locator(".grid-row").nth(1);
    await expect(row.locator(".grid-cell").nth(2)).toBeVisible();
    const cell = row
      .locator(".grid-cell")
      .nth(Math.floor((await row.locator(".grid-cell").count()) / 2));
    for (const key of [
      "ArrowUp",
      "k",
      "ArrowDown",
      "j",
      "ArrowLeft",
      "ArrowRight",
    ]) {
      await page.keyboard.press("Home");
      await expect(page.locator(".grid-cell.focused")).toHaveAttribute(
        "data-item-id",
        "cell-0",
      );
      for (
        let column = 0;
        column < Math.floor((await row.locator(".grid-cell").count()) / 2);
        column++
      ) {
        await page.keyboard.press("ArrowRight");
        await expect(
          page.locator(".grid-cell.focused .cell-main"),
        ).toBeFocused();
      }
      await page.keyboard.press("ArrowDown");
      await expect(cell).toHaveClass(/focused/);
      // By its ID: the row's nth cell can change if the move remounts rows.
      const origin = await cell.getAttribute("data-item-id");
      await page.keyboard.press(key);
      const destination = page.locator(".grid-cell.focused");
      await expect(destination.locator(".cell-main")).toBeFocused();
      // Both cells read in one layout, so a scroll the move starts shifts
      // them alike.
      await expect
        .poll(() =>
          page.evaluate((origin) => {
            const before = document
              .querySelector(`[data-item-id="${origin}"]`)
              ?.getBoundingClientRect();
            const after = document
              .querySelector(".grid-cell.focused")
              ?.getBoundingClientRect();
            if (!before?.width || !after?.width) return "missing a cell";
            if (after.y < before.y) return "up";
            if (after.y > before.y) return "down";
            if (after.x < before.x) return "left";
            return after.x > before.x ? "right" : "in place";
          }, origin),
        )
        .toBe(
          key === "ArrowUp" || key === "k"
            ? "up"
            : key === "ArrowDown" || key === "j"
              ? "down"
              : key === "ArrowLeft"
                ? "left"
                : "right",
        );
    }
  });
}

test("stories earn their position in the interest grid", async ({ page }) => {
  const lead = {
    ...item("lead", "one", "Lead coverage", 0.7, "L"),
    story_id: "story-one",
  };
  const headline = {
    ...item("headline", "two", "Another source", 0.6, "S"),
    story_id: "story-one",
  };
  const story = {
    story_id: "story-one",
    source_count: 2,
    order_key: 0.8,
    size: "L",
    items: [lead, headline],
  };
  const large = item("large", "three", "Higher-interest singleton", 0.9, "L");
  const trailing = item(
    "trailing",
    "four",
    "Lower-interest singleton",
    0.5,
    "S",
  );
  const readBatches: Array<{ ids: string[]; read: boolean }> = [];
  await stubFrontPage(page, [story], [large, trailing], readBatches);

  await page.goto("/");
  const storyCell = page.locator('[data-story-id="story-one"]');
  const largeCell = page.locator('[data-item-id="large"]');
  const trailingCell = page.locator('[data-item-id="trailing"]');
  await expect(storyCell).toBeVisible();
  await expect(largeCell).toBeVisible();
  await expect(trailingCell).toBeVisible();
  await expect
    .poll(async () => {
      const [largeBox, storyBox, trailingBox] = await Promise.all([
        largeCell.boundingBox(),
        storyCell.boundingBox(),
        trailingCell.boundingBox(),
      ]);
      if (!largeBox || !storyBox || !trailingBox) return "missing a cell";
      return {
        largeFirst:
          largeBox.y < storyBox.y ||
          (largeBox.y === storyBox.y && largeBox.x < storyBox.x),
        storyAboveTrailing: storyBox.y < trailingBox.y,
      };
    })
    .toEqual({ largeFirst: true, storyAboveTrailing: true });

  await expect(largeCell).toHaveClass(/focused/);
  await storyCell.locator(".story-lead").focus();
  await expect(storyCell).toHaveClass(/focused/);
  await page.keyboard.press("ArrowDown");
  await expect(storyCell.locator('[data-focus-id="headline"]')).toHaveClass(
    /focused/,
  );
  await expect(storyCell.locator('[data-focus-id="headline"]')).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(storyCell.locator(".story-lead")).toBeFocused();

  await page.getByRole("radio", { name: "Latest", exact: true }).click();
  await expect(storyCell).toHaveCount(0);
  await page.getByRole("radio", { name: "Front Page", exact: true }).click();
  await expect(storyCell).toBeVisible();

  for (const width of [1440, 1024, 768, 390]) {
    await resizeGrid(page, width, 900);
    await expect(storyCell).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    await page.screenshot({ path: `/tmp/sema-front-merged-${width}.png` });
  }
  await resizeGrid(page, 768, 900);
  await expect(storyCell.locator(".story-lead")).toBeVisible();

  await page.evaluate(() => {
    document.addEventListener(
      "click",
      (event) => {
        if (
          !(event.target instanceof Element) ||
          !event.target.closest(".story-lead")
        )
          return;
        requestAnimationFrame(() => {
          (
            window as typeof window & {
              __leadFirstFrame?: { readerVisible: boolean; storyRead: boolean };
            }
          ).__leadFirstFrame = {
            readerVisible: document.querySelector(".reader-scroll") !== null,
            storyRead:
              document
                .querySelector('[data-story-id="story-one"] .story-lead h2')
                ?.classList.contains("read") ?? false,
          };
        });
      },
      { capture: true, once: true },
    );
  });
  await storyCell.locator(".story-lead").click();
  await expect(page.locator(".reader-scroll")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as typeof window & {
              __leadFirstFrame?: {
                readerVisible: boolean;
                storyRead: boolean;
              };
            }
          ).__leadFirstFrame,
      ),
    )
    .toEqual({ readerVisible: true, storyRead: false });
  await expect
    .poll(() => readBatches.map((batch) => batch.ids))
    .toContainEqual(["lead", "headline"]);
});

test("scroll-reading a story cell uses all of its unread members", async ({
  page,
}) => {
  const members = Array.from({ length: 8 }, (_, index) => ({
    ...item(
      `story-0-${index}`,
      `feed-${index}`,
      `Story coverage ${index}`,
      1 - index * 0.01,
      index === 0 ? "L" : "S",
    ),
    story_id: "story-0",
    read: index === 0,
  }));
  const story = {
    story_id: "story-0",
    source_count: 8,
    order_key: 1.2,
    size: "L",
    items: members,
  };
  const singletons = Array.from({ length: 30 }, (_, index) =>
    item(
      `singleton-${index}`,
      "single",
      `Singleton ${index}`,
      0.9 - index * 0.01,
      index % 5 === 0 ? "M" : "S",
    ),
  );
  const readBatches: Array<{ ids: string[]; read: boolean }> = [];
  await stubFrontPage(page, [story], singletons, readBatches);
  await page.goto("/");

  const storyCell = page.locator('[data-story-id="story-0"]');
  const scrollPastStoryRow = async () => {
    const scroller = page.locator(".grid-scroll");
    const rowBelowTop = () =>
      scroller.evaluate((scroll) => {
        const row = scroll
          .querySelector('[data-story-id="story-0"]')
          ?.closest<HTMLElement>(".grid-row");
        if (!row) return 0;
        return Math.ceil(
          row.getBoundingClientRect().bottom -
            scroll.getBoundingClientRect().top +
            1,
        );
      });
    const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
    // Changing Read mode reloads the grid; measure the attached replacement
    // row once its Lead's measured height has grown it. A row that grows
    // after the scroll is never passed (#58).
    await expect(storyCell).toHaveAttribute("data-lead-measured");
    let delta = 0;
    await expect
      .poll(async () => {
        delta = await rowBelowTop();
        return delta;
      })
      .toBeGreaterThan(0);
    await scroller.hover();
    await page.mouse.wheel(0, delta);
    await expect.poll(scrollTop).toBeGreaterThanOrEqual(delta);
  };

  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  await scrollPastStoryRow();
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  // biome-ignore lint/plugin: predates the no-sleep check; proves a request was not sent.
  await page.waitForTimeout(100);
  expect(readBatches).toEqual([]);

  await page.getByRole("switch", { name: "Unread", exact: true }).check();
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
    )
    .toBe(0);
  await scrollPastStoryRow();
  const unreadMemberIDs = members.slice(1).map((member) => member.item_id);
  await expect(storyCell.locator(".story-headline").first()).toHaveClass(
    /read/,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect
    .poll(() =>
      unreadMemberIDs.every((id) => readBatches.at(-1)?.ids.includes(id)),
    )
    .toBe(true);
  expect(readBatches.at(-1)?.ids).not.toContain(members[0].item_id);
  await page.keyboard.press("u");
  await expect(storyCell.locator(".story-lead h2")).toHaveClass(/read/);
});

test("dark story read visuals follow the grid's All and Unread contexts", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("sema:theme", "dark"));
  const members = [
    {
      ...item("read-lead", "read-one", "Read lead", 1, "L"),
      story_id: "read-story",
      read: true,
    },
    {
      ...item("read-headline-1", "read-two", "Read headline one", 0.9, "S"),
      story_id: "read-story",
      read: true,
    },
    {
      ...item("read-headline-2", "read-three", "Read headline two", 0.8, "S"),
      story_id: "read-story",
      read: true,
    },
  ];
  const story = {
    story_id: "read-story",
    source_count: 3,
    order_key: 1.2,
    size: "L",
    items: members,
  };
  const companions = Array.from({ length: 3 }, (_, index) =>
    item(`read-companion-${index}`, "single", `Companion ${index}`, 0.7, "S"),
  );
  await stubFrontPage(page, [story], companions, []);
  await page.goto("/");

  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  const storyCell = page.locator('[data-story-id="read-story"]');
  const leadTitle = storyCell.locator(".story-lead h2");
  const headlines = storyCell.locator(".story-headline");
  await expect(headlines).toHaveCount(2);
  await expect(storyCell).not.toHaveClass(/\bread\b/);
  await expect(leadTitle).not.toHaveClass(/\bread\b/);
  await expect(headlines.first()).not.toHaveClass(/\bread\b/);
  await expect(storyCell.locator(".unread-dot")).toHaveCount(0);

  await page.getByRole("switch", { name: "Unread", exact: true }).check();
  await expect(headlines.first()).toHaveClass(/\bread\b/);
  await expect(headlines.first().locator(".unread-dot")).toHaveCount(0);
});

// DESIGN.md: every cell has a 1px hairline border. A dead text-cell rule
// once gave text-only cells a 2px left edge in an off-palette colour (#98).
test("every cell has a 1px hairline border on each side", async ({ page }) => {
  await stubFrontPage(
    page,
    [],
    [
      item("border-photo", "one", "Photo", 0.9, "L"),
      item("border-text", "two", "Text", 0.8, "M"),
      item("border-small", "three", "Small text", 0.4, "S"),
    ],
    [],
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  for (const width of [1280, 390]) {
    await resizeGrid(page, width, 900);
    for (const id of ["border-photo", "border-text", "border-small"])
      await expect
        .poll(() =>
          page.locator(`[data-item-id="${id}"]`).evaluate((cell) => {
            const style = getComputedStyle(cell);
            return [
              style.borderTopWidth,
              style.borderRightWidth,
              style.borderBottomWidth,
              style.borderLeftWidth,
            ].join(" ");
          }),
        )
        .toBe("1px 1px 1px 1px");
  }
});

// In All a Read cell keeps its look and says Read on its feed line, image
// cells included; where that line is narrow the check glyph stands alone,
// so the feed name keeps its width and the Open label says it (#98).
test("Read cells in All show the read mark, the glyph alone on narrow feed lines", async ({
  page,
}) => {
  const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
  // A name that fits a 320px phone's two-up feed line beside the age and
  // the glyph, but not beside "✓ read".
  const night = { feed_id: "night", feed_title: "Nightjar" };
  const fixtures = [
    {
      ...item("read-photo", "night", "Read photo", 0.9, "M"),
      ...photo,
      ...night,
      read: true,
    },
    {
      ...item("unread-photo", "night", "Unread photo", 0.85, "M"),
      ...photo,
      ...night,
    },
    {
      ...item("read-text", "night", "Read text", 0.8, "M"),
      ...night,
      read: true,
    },
    { ...item("unread-text", "night", "Unread text", 0.75, "M"), ...night },
    {
      ...item("read-small", "night", "Read small", 0.4, "S"),
      ...night,
      read: true,
    },
    { ...item("unread-small", "night", "Unread small", 0.35, "S"), ...night },
  ];
  await stubFrontPage(page, [], fixtures, []);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();

  const mark = (id: string) =>
    page.locator(`[data-item-id="${id}"] .cell-meta .refined-read-label`);
  const word = (id: string) => mark(id).locator(".refined-read-word");
  const open = (id: string) =>
    page.locator(`[data-item-id="${id}"] .cell-main`);
  for (const id of ["read-photo", "read-text"]) {
    await expect(page.locator(`[data-item-id="${id}"]`)).not.toHaveClass(
      /\bis-read\b/,
    );
    await expect(mark(id)).toBeVisible();
    await expect(word(id)).toBeVisible();
    await expect(word(id)).toHaveText("read");
    await expect(open(id)).toHaveAccessibleName(/, read\b/);
  }
  await expect(mark("read-photo")).toHaveCSS("color", "rgb(199, 204, 211)");
  for (const id of ["unread-photo", "unread-text"]) {
    await expect(mark(id)).toHaveCount(0);
    await expect(open(id)).toHaveAccessibleName(/, unread\b/);
  }
  // A desktop S cell's feed line keeps the word where it fits, since the
  // glyph-alone form follows the measured line, not the Size (#181).
  await expect(mark("read-small")).toBeVisible();
  await expect(word("read-small")).toBeVisible();
  await expect(open("read-small")).toHaveAccessibleName(/, read\b/);

  await resizeGrid(page, 320, 900);
  await expect(page.locator(".grid-scroll")).toHaveClass(/mobile-refined-grid/);
  // A text cell's feed line holds its age too, so there the word would cut
  // the name; a photo's age is in the corner, so its line keeps the word.
  for (const [id, glyphAlone] of [
    ["read-photo", false],
    ["read-text", true],
    ["read-small", true],
  ] as const) {
    const feed = page.locator(`[data-item-id="${id}"] .cell-meta .cell-feed`);
    await expect(mark(id)).toBeVisible();
    await expect(mark(id).locator(".icon")).toBeVisible();
    if (glyphAlone) await expect(word(id)).toBeHidden();
    else await expect(word(id)).toBeVisible();
    await expect(open(id)).toHaveAccessibleName(/, read\b/);
    // Beside the glyph, alone or with the word, the feed name is set whole.
    await expect
      .poll(() =>
        feed.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && element.scrollWidth <= element.clientWidth
            ? "whole"
            : `${element.clientWidth}px of ${element.scrollWidth}px`;
        }),
      )
      .toBe("whole");
  }
});

// "✓ read" cut a desktop M cell's feed name to "The Long Exposu… ✓ read" in
// All, since its glyph-alone form was keyed on S cells and phones (#181). A
// portrait M photo ends a row about 118px wide on a 1080px grid, where
// "Nightjar" fits beside the glyph but not beside the word.
test("a narrow desktop M Read cell keeps its feed name whole beside the glyph alone", async ({
  page,
}) => {
  const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
  const portrait = { ...photo, media_w: 180, media_h: 320 };
  const night = { feed_id: "night", feed_title: "Nightjar" };
  const fixtures = [
    item("lead", "a", "Lead", 0.95, "L"),
    ...[1, 2, 3].map((n) => ({
      ...item(`wide-${n}`, "night", `Wide ${n}`, 0.9 - n / 100, "M"),
      ...photo,
      ...night,
      read: true,
    })),
    ...[1, 2].map((n) => ({
      ...item(`narrow-${n}`, "night", `Narrow ${n}`, 0.8 - n / 100, "M"),
      ...portrait,
      ...night,
      read: true,
    })),
  ];
  await stubFrontPage(page, [], fixtures, []);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  const scrollbar = await gridScrollbar(page);
  await resizeGrid(page, 1080 + scrollbar, 900);
  await page.evaluate(() => document.fonts.ready);
  const line = (id: string) =>
    page.locator(`[data-item-id="${id}"]`).evaluate((cell) => {
      const feed = cell.querySelector(".cell-meta .cell-feed");
      const word = cell.querySelector(".cell-meta .refined-read-word");
      const glyph = cell.querySelector(".cell-meta .refined-read-label .icon");
      const shown = (el: Element | null) =>
        !!el && el.getBoundingClientRect().width > 0;
      return {
        width: (() => {
          const width = Math.round(cell.getBoundingClientRect().width);
          return Math.abs(width - 118) <= 3 ? "about 118px" : `${width}px`;
        })(),
        feed: feed && feed.scrollWidth <= feed.clientWidth ? "whole" : "cut",
        mark: shown(glyph) ? (shown(word) ? "✓ read" : "✓") : "none",
      };
    });
  for (const id of ["narrow-1", "narrow-2"]) {
    await expect
      .poll(() => line(id))
      .toEqual({ width: "about 118px", feed: "whole", mark: "✓" });
    await expect(
      page.locator(`[data-item-id="${id}"] .cell-main`),
    ).toHaveAccessibleName(/, read\b/);
  }
  // A wider M cell on the same grid keeps the word.
  await expect
    .poll(() => line("wide-1"))
    .toMatchObject({ feed: "whole", mark: "✓ read" });
});

// The room a bottom line's in-flow parts take, the feed name at its whole
// width, with the line's gaps and padding: the narrowest line that sets
// them all whole, plus `extra` (a negative `extra` cuts something).
async function lineRoom(cell: Locator, extra = 0) {
  return cell.locator(".cell-meta").evaluate((line, extra) => {
    const style = getComputedStyle(line);
    const parts = [...line.children].filter(
      (part) =>
        part.getBoundingClientRect().width > 0 &&
        getComputedStyle(part).position !== "absolute",
    );
    const widths = parts.map((part) =>
      part.matches(".cell-feed")
        ? part.scrollWidth
        : part.getBoundingClientRect().width,
    );
    return (
      widths.reduce((sum, width) => sum + width, 0) +
      (parts.length - 1) * (Number.parseFloat(style.columnGap) || 0) +
      Number.parseFloat(style.paddingLeft) +
      Number.parseFloat(style.paddingRight) +
      extra
    );
  }, extra);
}
// Sets a bottom line's width, as a narrower cell would, so a test can put
// its room exactly between two forms.
async function setLineWidth(cell: Locator, width: number) {
  await cell.locator(".cell-meta").evaluate((line, width) => {
    line.style.width = `${width}px`;
  }, width);
}
// What a text cell's bottom line shows: its feed name whole or cut, and its
// read mark's form.
const readLine = (cell: Locator) =>
  cell.evaluate((cell) => {
    const feed = cell.querySelector(".cell-meta > .cell-feed");
    const word = cell.querySelector(".cell-meta .refined-read-word");
    const glyph = cell.querySelector(".cell-meta .refined-read-label .icon");
    const age = cell.querySelector<HTMLElement>(".cell-meta > .refined-age");
    const shown = (el: Element | null) =>
      !!el && el.getBoundingClientRect().width > 0;
    return {
      feed: feed && feed.scrollWidth <= feed.clientWidth ? "whole" : "cut",
      mark: shown(glyph) ? (shown(word) ? "✓ read" : "✓") : "none",
      age: age?.innerText.replace("·", "").trim() ?? "",
    };
  });

// The read mark fitted itself only when its line resized, so what else
// changed on the line went unseen (#181). Marked Read in All, a text cell
// fitted "✓ read" while its unread dot was still leaving, chose the glyph,
// and kept it once the dot had gone. An age ticking from "9h" to "10h"
// widened a line that had fitted the word and cut the feed name.
test("a text cell's read mark re-fits when its unread dot leaves", async ({
  page,
}) => {
  const night = { feed_id: "night", feed_title: "Nightjar" };
  const fixtures = [
    { ...item("lead", "a", "Lead", 0.95, "L"), read: true },
    { ...item("unread-text", "night", "Unread text", 0.9, "M"), ...night },
    {
      ...item("read-text", "night", "Read text", 0.85, "M"),
      ...night,
      read: true,
    },
  ];
  await stubFrontPage(page, [], fixtures, []);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  await page.evaluate(() => document.fonts.ready);
  const cell = page.locator('.grid-row > [data-item-id="unread-text"]');
  const read = page.locator('.grid-row > [data-item-id="read-text"]');
  // A line with room to spare sets the word, whose width this measures.
  await setLineWidth(read, await lineRoom(read, 100));
  await expect.poll(() => readLine(read)).toMatchObject({ mark: "✓ read" });
  await expect(cell.locator(".cell-meta > .unread-dot")).toBeVisible();
  // Room for "✓ read" once the dot has gone, but not beside it.
  const label = await read
    .locator(".cell-meta .refined-read-label")
    .evaluate((label) => label.getBoundingClientRect().width);
  const dot = await cell
    .locator(".cell-meta > .unread-dot")
    .evaluate((dot) => dot.getBoundingClientRect().width);
  await setLineWidth(cell, (await lineRoom(cell)) - dot + label + 1);
  await expect.poll(() => readLine(cell)).toMatchObject({ feed: "whole" });
  await cell.hover();
  await page.keyboard.press("m");
  await expect(cell.locator(".cell-meta > .unread-dot")).toHaveCount(0);
  await expect
    .poll(() => readLine(cell))
    .toMatchObject({ feed: "whole", mark: "✓ read" });
});

test("a text cell's read mark re-fits when its age gains a digit", async ({
  page,
}) => {
  const night = { feed_id: "night", feed_title: "Nightjar" };
  // Nine hours before stubFrontPage's fixed time.
  const fixtures = [
    { ...item("lead", "a", "Lead", 0.95, "L"), read: true },
    {
      ...item("read-text", "night", "Read text", 0.9, "M"),
      ...night,
      published_ts: "2026-09-05T09:00:00Z",
      read: true,
    },
  ];
  await stubFrontPage(page, [], fixtures, []);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  await page.evaluate(() => document.fonts.ready);
  const cell = page.locator('.grid-row > [data-item-id="read-text"]');
  await setLineWidth(cell, await lineRoom(cell, 100));
  await expect
    .poll(() => readLine(cell))
    .toEqual({ feed: "whole", mark: "✓ read", age: "9h" });
  // Room for the word beside "9h", but not beside "10h".
  await setLineWidth(cell, await lineRoom(cell, 1));
  await expect
    .poll(() => readLine(cell))
    .toEqual({ feed: "whole", mark: "✓ read", age: "9h" });
  // The shared clock reads the time on its minute tick or when the page
  // shows again; the second is the one a test can wait on.
  await page.clock.setFixedTime(new Date("2026-09-05T19:00:00Z"));
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect
    .poll(() => readLine(cell))
    .toEqual({ feed: "whole", mark: "✓", age: "10h" });
});

// An S photo's full row was Boost and Bury alone, so where its band held
// that row a mouse couldn't reach Keep, Similar or Copy link from it (#179).
// Its full row ends on More, as every other cell's does.
test("a desktop S photo's full row keeps More, which opens the action sheet", async ({
  page,
}) => {
  const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
  const fixtures = [
    item("lead", "a", "Lead", 0.95, "L"),
    ...[1, 2, 3, 4].map((n) => ({
      ...item(`small-${n}`, "a", `Small ${n}`, 0.5 - n / 100, "S"),
      ...photo,
    })),
  ];
  await page.setViewportSize({ width: 1280, height: 1600 });
  await stubFrontPage(page, [], fixtures, []);
  await page.goto("/");
  const cell = page.locator('.grid-row > [data-item-id="small-1"]');
  await expect(cell).toHaveClass(/\bsize-s\b/);
  await page.evaluate(() => document.fonts.ready);
  await cell.hover();
  // The band holds the full row here, so it isn't the compact row's More.
  await expect
    .poll(() =>
      cell
        .locator(".signal-actions button")
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute("data-action")).join(" "),
        ),
    )
    .toBe("boost bury more");
  await expect
    .poll(() =>
      page
        .locator(".grid-scroll")
        .evaluate(topBandProblems, { id: "small-1", state: "hover" }),
    )
    .toEqual([]);
  const more = cell.locator('.signal-actions [data-action="more"]');
  await expect(more).toHaveCSS("opacity", "1");
  await more.click();
  const sheet = page.getByRole("dialog", { name: "Actions for Small 1" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Keep" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Similar" })).toBeVisible();
});

test("desktop story titles and summaries fit their cards after resizing and expansion", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("sema:theme", "dark"));
  const titles = [
    "The car industry A/B tested selling a car with and without CarPlay",
    "Double Fine’s first game since leaving Xbox is a comedy bus-driving sim called Thank You Bus Driver",
    "Lululemon founder Chip Wilson and wife Shannon Wilson are divorcing after building a business together over several decades",
    "A story without an image still needs enough room for its complete headline, source, and any summary that can fit",
    "A deliberately long headline about the car industry testing the same vehicle with and without CarPlay, what drivers chose, and why those results could change the design of the next generation of vehicles",
    "A single-source story with an unusually long title should also remain readable when the grid is resized to a narrower desktop window",
    "A short story title",
  ];
  const stories = titles.map((title, index) => {
    const storyID = `sizing-story-${index}`;
    const relatedCount = [1, 2, 1, 2, 5, 0, 0][index];
    return {
      story_id: storyID,
      source_count: relatedCount + 1,
      order_key: 1 - index * 0.05,
      size: "L",
      items: [
        {
          ...item(`sizing-lead-${index}`, "lead", title, 1 - index * 0.05, "L"),
          story_id: storyID,
          summary:
            "Article URL: https://example.com/a-long-article-address-that-should-wrap-without-leaking-out-of-the-card Comments URL: https://example.com/discussion More details about the story appear here.",
          ...(index === 3 ? { media_url: undefined } : {}),
        },
        ...Array.from({ length: relatedCount }, (_, related) => ({
          ...item(
            `sizing-related-${index}-${related}`,
            "related",
            "Another source explains what drivers chose, why CarPlay matters, and what the car industry learned from testing vehicles with and without it",
            0.5,
            "S",
          ),
          feed_title: "Daring Fireball",
          story_id: storyID,
        })),
      ],
    };
  });
  await stubFrontPage(page, stories, [], []);
  await page.setViewportSize({ width: 1500, height: 2200 });
  await page.goto("/");
  const cards = page.locator(".story-card");
  await expect(cards).toHaveCount(stories.length);
  await page.evaluate(() => document.fonts.ready);

  const clipping = () =>
    cards.evaluateAll((elements) => {
      const errors: string[] = [];
      for (const card of elements) {
        const shell = card.querySelector(".story-lead-shell");
        if (!shell) throw new Error("Missing story lead");
        const bounds = shell.getBoundingClientRect();
        for (const selector of ["h2", "p", ".story-meta"]) {
          const element = shell.querySelector<HTMLElement>(selector);
          if (!element || getComputedStyle(element).display === "none")
            continue;
          const rect = element.getBoundingClientRect();
          if (rect.top < bounds.top || rect.bottom > bounds.bottom + 1)
            errors.push(
              `${card.getAttribute("data-story-id")}: clipped ${selector}`,
            );
          if (element.scrollWidth > element.clientWidth + 1)
            errors.push(
              `${card.getAttribute("data-story-id")}: wide ${selector}`,
            );
          if (selector === "p") {
            const lineHeight = Number.parseFloat(
              getComputedStyle(element).lineHeight,
            );
            if (
              Math.abs(
                rect.height / lineHeight - Math.round(rect.height / lineHeight),
              ) > 0.02
            )
              errors.push("Summary ends with a partial line");
          }
        }
        const headlines = card.querySelector(".story-headlines");
        if (
          headlines &&
          headlines.getBoundingClientRect().bottom >
            card.getBoundingClientRect().bottom + 1
        )
          errors.push("Related headlines extend beyond the card");
      }
      const boxes = elements.map((element) => element.getBoundingClientRect());
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          if (window.rectsOverlap(boxes[i], boxes[j]))
            errors.push("Story cards overlap");
        }
      }
      return errors;
    });

  for (const width of [1500, 900, 760, 1600]) {
    await page.setViewportSize({ width, height: 2200 });
    await expect.poll(clipping).toEqual([]);
    await expect(cards.locator("h2")).toHaveText(titles);
  }
  await expect(
    page.locator('[data-story-id="sizing-story-6"] .story-lead p'),
  ).toBeVisible();
  const relatedCopy = cards.first().locator(".story-related-title");
  await expect(relatedCopy).toBeVisible();
  await expect
    .poll(() =>
      relatedCopy.evaluate((element) => {
        const height = element.getBoundingClientRect().height;
        return (
          height > Number.parseFloat(getComputedStyle(element).lineHeight) * 1.5
        );
      }),
    )
    .toBe(true);
  await page.screenshot({
    path: "/tmp/sema-story-titles-fixed.png",
    clip: { x: 0, y: 0, width: 1600, height: 900 },
  });

  const expandable = page.locator('[data-story-id="sizing-story-4"]');
  await expandable.getByRole("button", { name: /more$/ }).click();
  await expect(page.locator(".shelf .story-headline")).toHaveCount(4);
  await expect(expandable.locator(".story-headline")).toHaveCount(1);
  await expect.poll(clipping).toEqual([]);
});

for (const alreadyRead of [false, true]) {
  test(`finish and clear removes story cells and undo restores them (${alreadyRead ? "read" : "unread"})`, async ({
    page,
  }) => {
    const story = {
      story_id: "clear-story",
      source_count: 2,
      order_key: 0.8,
      size: "M",
      items: [
        {
          ...item("clear-lead", "one", "Story to clear", 0.8, "M"),
          read: alreadyRead,
        },
        {
          ...item("clear-member", "two", "Related coverage", 0.7, "S"),
          read: alreadyRead,
        },
      ],
    };
    await stubFrontPage(
      page,
      [story],
      [item("clear-singleton", "three", "Ordinary item", 0.5, "M")],
      [],
    );
    await page.goto("/");
    const storyCell = page.locator('[data-story-id="clear-story"]');
    await expect(storyCell).toBeVisible();
    await expect(
      page.locator('[data-item-id="clear-singleton"]'),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Mark the rest read & clear" })
      .click();
    await expect(page.locator(".grid-cell")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "You're all caught up" }),
    ).toBeVisible();
    await expect(page.locator(".grid-scroll")).toBeFocused();
    await page.keyboard.press("u");
    await expect(storyCell).toBeVisible();
    await expect(
      page.locator('[data-item-id="clear-singleton"]'),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Mark the rest read & clear" }),
    ).toBeVisible();
  });
}

// Triage ends: the finish card counts nothing still to do, and the caught-up
// state on a phone sends the user on rather than back into what they read,
// with no lime fill pulling them there (PRODUCT Principle 1, #98).
for (const width of [1440, 390]) {
  test(`the end of the ritual counts no debt at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubFrontPage(
      page,
      [],
      [
        item("ritual-one", "one", "First unread", 0.9, "M"),
        item("ritual-two", "two", "Second unread", 0.8, "M"),
        { ...item("ritual-read", "two", "Already read", 0.7, "M"), read: true },
      ],
      [],
    );
    await page.goto("/");
    const card = page.locator(".end-of-feed.finish-card");
    await expect(card).toBeVisible();
    await expect(
      card.getByRole("heading", { name: "Everything loaded is behind you" }),
    ).toBeVisible();
    // GLOSSARY: Clear marks nothing Read by itself, so the body says the
    // button does both (#184).
    await expect(card.locator(".finish-card__copy p")).toHaveText(
      "This marks the rest Read and Clears the grid. New Items show as they arrive.",
    );
    const finish = card.getByRole("button", {
      name: "Mark the rest read & clear",
      exact: true,
    });
    await expect(finish).toBeVisible();
    await finish.click();

    const caughtUp = page.locator(".end-of-feed.closed-empty--centered");
    await expect(
      caughtUp.getByRole("heading", { name: "You're all caught up" }),
    ).toBeVisible();
    const actions = caughtUp.locator(".empty-actions button");
    const phone = width < phoneViewportMaxWidth;
    await expect(actions).toHaveText(
      phone
        ? ["Archive" + "G R", "Show read Items" + "A"]
        : ["Show read Items" + "A", "Archive" + "G R"],
    );
    for (const action of await actions.all())
      await expect(action).not.toHaveCSS(
        "background-color",
        "rgb(214, 242, 75)",
      );
  });
}

test("Direction A keeps light stories readable and related coverage actionable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1513, height: 1071 });
  await page.emulateMedia({ colorScheme: "light" });
  const titles = [
    "Smartphone makers don't bother to comply with EU repairability requirements",
    "SpaceX rival launches rocket in historic first, says industry is ‘desperate’ for more",
    "EU faces 300,000 factory job cuts as China ‘colonises’ supply chains, industry warns",
    "bzip3",
    "Railtown: Rethinking Vancouver's industrial-creative enclave, without creating ‘another Yaletown’",
    "Conquering Entropy: Cultivating Trust",
    "Sony Is Reportedly Bringing Killzone Back Over A Decade Later",
    "Onimusha Sells 1 million in a Day as Capcom Vows to ‘Re-activate’ More Old Series",
    "Final Fantasy Resonance Mod Brings Back Classic FF Character Ariana Grande",
  ];
  const stories = titles.map((title, index) => ({
    story_id: `light-${index}`,
    source_count: 2,
    order_key: 1 - index * 0.05,
    size: "L",
    items: [
      {
        ...item(`light-lead-${index}`, "lead", title, 1 - index * 0.05, "L"),
        feed_title: index === 0 ? "Hacker News: Front Page" : "Ars Technica",
        media_url: `/light-fixture-${index}.svg`,
        summary: "",
        read: index === 1,
      },
      {
        ...item(
          `light-related-${index}`,
          "related",
          index === 4
            ? title.replace("Vancouver's", "Vancouver&#39;s")
            : index === 1
              ? "German company becomes first in Europe to launch fully commercial orbital rocket"
              : title,
          0.4,
          "S",
        ),
        feed_title:
          index === 0 ? "www.theregister.com - Articles" : "Vancouver Sun",
        read: index === 1,
      },
    ],
  }));
  await page.route("**/light-fixture-*.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#cad6d9"/><path d="M0 160L160 40L340 180L510 50L600 100V200H0Z" fill="#94abad"/></svg>',
    }),
  );
  await stubFrontPage(page, stories, [], []);
  await page.goto("/");
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  const grid = page.locator(".grid-scroll");
  const first = page.locator('[data-story-id="light-0"]');
  const related = first.locator(".story-headline");
  await expect(grid).toHaveClass(/refined-grid/);
  const unreadLeads = titles
    .map((_, index) => `light-${index}`)
    .filter((id) => id !== "light-1");
  await expect
    .poll(() => grid.evaluate(storyCellProblems, unreadLeads))
    .toEqual([]);
  await expect(first).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(first.locator(".story-headlines")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  await expect(first.locator(".story-feed")).toHaveText("Hacker News");
  await expect(related).toHaveText(/Also covered by The Register/);
  await expect(related).toHaveAccessibleName(`Open ${titles[0]}`);
  await expect(
    page.locator('[data-story-id="light-1"] .story-related-title'),
  ).toContainText("German company");
  await expect(page.locator('[data-story-id="light-1"]')).toHaveCSS(
    "opacity",
    "1",
  );
  const readStory = page.locator('[data-story-id="light-1"]');
  await expect(readStory).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(readStory.locator(".story-lead h2")).toHaveCSS(
    "color",
    "rgb(244, 242, 238)",
  );
  await expect(readStory.locator(".story-media")).toHaveCSS("filter", "none");
  await expect(
    page.locator('[data-story-id="light-1"] .refined-read-label'),
  ).toContainText("read");
  await expect(
    page.locator('[data-story-id="light-4"] .related-also'),
  ).toBeVisible();
  await first.hover();
  await expect(first).toHaveCSS("outline-style", "none");
  await page.locator(".app-header").hover();
  await page.screenshot({ path: "/tmp/sema-direction-a-desktop.png" });
  await first.locator(".story-lead").focus();
  await page.keyboard.press("ArrowDown");
  await expect(related).toBeFocused();
  await expect(related).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(openReader(page)).toBeVisible();
  await page.keyboard.press("Escape");
  for (const width of [1024, 768, 720, 390]) {
    await resizeGrid(page, width, 900);
    await expect(first).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    if (width >= phoneGridMaxWidth) {
      await expect
        .poll(() => grid.evaluate(storyCellProblems, unreadLeads))
        .toEqual([]);
      await expect(first.locator(".story-headline")).toBeVisible();
    } else {
      await expect(grid).toHaveClass(/mobile-refined-grid/);
    }
  }
  await page.setViewportSize({ width: 1513, height: 1071 });
  await page.getByRole("switch", { name: "Unread", exact: true }).check();
  await expect(grid.locator(".unread-dot")).toHaveCount(0);
  await expect(readStory).toHaveCSS("background-color", "rgb(247, 245, 241)");
  await expect(readStory.locator(".story-lead h2")).toHaveCSS(
    "color",
    "rgb(199, 204, 211)",
  );
  await expect(readStory.locator(".story-media")).toHaveCSS(
    "filter",
    "opacity(0.55)",
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(grid).toHaveClass(/refined-grid/);
  await expect(first.locator(".story-badges")).toBeVisible();
  await expect(first).toHaveCSS("background-color", "rgb(23, 24, 26)");
  await expect(first.locator(".story-headlines")).toHaveCSS(
    "background-color",
    "rgb(23, 24, 26)",
  );
  await expect(readStory).toHaveCSS("background-color", "rgb(16, 17, 19)");
  await expect(readStory.locator(".story-headlines")).toHaveCSS(
    "background-color",
    "rgb(16, 17, 19)",
  );
  await page.emulateMedia({ colorScheme: "light" });
  await expect(first).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(first.locator(".story-headlines")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  await expect(readStory.locator(".story-headlines")).toHaveCSS(
    "background-color",
    "rgb(247, 245, 241)",
  );
});

test("medium and small singleton photos fit title, feed name and corner", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1513, height: 1071 });
  await page.addInitScript(() => localStorage.setItem("sema:theme", "light"));
  const items = Array.from({ length: 12 }, (_, index) => ({
    ...item(
      `compact-light-${index}`,
      "feed",
      "A long headline about the next generation of software and the people building it, and what they plan to ship next",
      0.8 - index * 0.01,
      index % 2 ? "S" : "M",
    ),
    feed_title: "Hacker News: Front Page",
    summary: "A summary that only large cells show",
    read: index === 0,
    media_url: "/sema-mark.svg",
    media_w: 320,
    media_h: 180,
  }));
  await stubFrontPage(page, [], items, []);
  await page.goto("/");
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  const grid = page.locator(".grid-scroll");
  for (const width of [1513, 1024, 768]) {
    await page.setViewportSize({ width, height: 1071 });
    const first = page.locator('[data-item-id="compact-light-0"]');
    await expect(first).toBeVisible();
    await expect(first.locator(".cell-copy h2")).toHaveCSS(
      "color",
      "rgb(244, 242, 238)",
    );
    await expect(first.locator(":scope > img")).toHaveCSS("filter", "none");
    await expect(first.locator(".cell-age")).toHaveCSS(
      "color",
      "rgb(199, 204, 211)",
    );
    await expect.poll(() => grid.evaluate(singleImageCellProblems)).toEqual([]);
    await expect
      .poll(() =>
        grid.evaluate((el) => ({
          titlesOverTwoLines: [
            ...el.querySelectorAll<HTMLElement>(".cell-copy h2"),
          ].filter(
            (h2) =>
              h2.getBoundingClientRect().height >
              Number.parseFloat(getComputedStyle(h2).lineHeight) * 2 + 1,
          ).length,
          visibleSummaries: [
            ...el.querySelectorAll<HTMLElement>(".cell-copy p"),
          ].filter((p) => p.getBoundingClientRect().height > 0).length,
        })),
      )
      .toEqual({ titlesOverTwoLines: 0, visibleSummaries: 0 });
  }
  await page.screenshot({ path: "/tmp/sema-compact-photos.png" });
  await page.locator(".filter-button").click();
  await page.getByRole("switch", { name: "Unread only", exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(page.locator(".grid-scroll .unread-dot")).toHaveCount(0);
  const sessionRead = page.locator('[data-item-id="compact-light-1"]');
  await sessionRead.hover();
  await page.keyboard.press("m");
  await page.locator(".app-header").hover();
  await expect(sessionRead).toHaveCSS("background-color", "rgb(247, 245, 241)");
  await expect(sessionRead.locator(".cell-copy h2")).toHaveCSS(
    "color",
    "rgb(199, 204, 211)",
  );
  await expect(sessionRead.locator(":scope > img")).toHaveCSS(
    "filter",
    "opacity(0.55)",
  );
  await expect(sessionRead.locator(".unread-dot")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`large singleton photos carry the title, summary and corner in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1071 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(
      (value) => localStorage.setItem("sema:theme", value),
      theme,
    );
    await page.route("**/white-photo.svg", (route) =>
      route.fulfill({ contentType: "image/svg+xml", body: whitePhoto }),
    );
    const titles = [
      "Letter from Paris | Paris, people and power",
      "WhatsApp will soon let users chat with up to five third-party AI agents",
      "UBC and Langara College formalize partnership to strengthen student pathways and success",
      "The complex corporate web behind a $3.2 billion AI data center",
      "Reports describe two ways for Apple to make more money: only one is good",
      "Oil prices rise to 6-week high after Iran and U.S. trade blows",
    ];
    const items = titles.map((title, index) => ({
      ...item(`photo-space-${index}`, "feed", title, 0.9 - index * 0.01, "L"),
      summary:
        "A summary long enough to need more than one line in any large cell, so the cell has to clamp it to a single line of text.",
      feed_title:
        "A feed whose name is far too long to fit on one line in any cell",
      media_url: "/white-photo.svg",
      media_w: 640,
      media_h: 400,
      read: index === 1,
      ...(index === 2
        ? {
            connector: "reddit",
            post_type: "link",
            external_url: "https://news.ubc.ca/example",
            feed_title: "r/vancouver",
          }
        : {}),
      ...(index === 5 ? { published_ts: "2026-08-29T23:00:00Z" } : {}),
    }));
    await stubFrontPage(page, [], items, []);
    await page.goto("/");
    await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
    await expect(page.locator(".grid-cell")).toHaveCount(items.length);
    const grid = page.locator(".grid-scroll");
    const first = page.locator('[data-item-id="photo-space-0"]');
    const read = page.locator('[data-item-id="photo-space-1"]');
    const expiring = page.locator('[data-item-id="photo-space-5"]');
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 1024, 768]) {
      await resizeGrid(page, width, 1071);
      await expect
        .poll(() => grid.evaluate(singleImageCellProblems))
        .toEqual([]);
      for (const id of [0, 1, 3, 4, 5]) {
        const cell = page.locator(`[data-item-id="photo-space-${id}"]`);
        const summary = cell.locator(".cell-copy p");
        await expect(summary).toBeVisible();
        // One line of summary between the title and the feed line; each poll
        // reads one layout and reports it.
        await expect
          .poll(() =>
            summary.evaluate((p) => {
              const r = p.getBoundingClientRect();
              const line = Number.parseFloat(getComputedStyle(p).lineHeight);
              const title = p.parentElement
                ?.querySelector("h2")
                ?.getBoundingClientRect();
              const meta = p.parentElement
                ?.querySelector(".cell-meta")
                ?.getBoundingClientRect();
              if (!p.isConnected) return "summary is detached";
              if (!title || !meta) return "no title or feed line";
              const problems = [];
              if (r.height === 0) problems.push("summary has no height");
              if (r.height > line + 1)
                problems.push(`summary ${r.height}px for a ${line}px line`);
              if (title.bottom > r.top)
                problems.push(
                  `title ends at ${title.bottom}, summary starts at ${r.top}`,
                );
              if (r.bottom > meta.top)
                problems.push(
                  `summary ends at ${r.bottom}, feed line starts at ${meta.top}`,
                );
              return problems.join("; ");
            }),
          )
          .toBe("");
      }
    }
    await resizeGrid(page, 1440, 1071);
    await page.mouse.move(1, 1);
    // Media surfaces never invert, so these read the same in both themes.
    await expect(first.locator("h2")).toHaveCSS("color", "rgb(244, 242, 238)");
    await expect(first.locator(".cell-feed-filter")).toHaveCSS(
      "color",
      "rgb(199, 204, 211)",
    );
    await expect(first.locator(".cell-copy p")).toHaveCSS(
      "color",
      "rgb(199, 204, 211)",
    );
    await expect(first.locator(".cell-age")).toHaveText("1d");
    await expect(first.locator(".cell-age")).toHaveCSS(
      "color",
      "rgb(199, 204, 211)",
    );
    await expect(first.locator(".cell-age")).toHaveCSS(
      "background-color",
      "rgba(6, 7, 9, 0.62)",
    );
    await expect(first.locator(".cell-corner .unread-dot")).toHaveCSS(
      "background-color",
      "rgb(214, 242, 75)",
    );
    await expect(read.locator(".unread-dot")).toHaveCount(0);
    await expect(expiring.locator(".cell-corner .expiry-pill")).toHaveText(
      "5h left",
    );
    await expect(expiring.locator(".cell-age")).toHaveCount(0);
    for (const id of [0, 1, 3, 4, 5]) {
      expect(
        await titleContrast(page, `[data-item-id="photo-space-${id}"]`),
      ).toBeGreaterThanOrEqual(4.5);
    }
    await page.screenshot({
      path: `/tmp/sema-singleton-photos-${theme}.png`,
    });

    await first.hover();
    await expect(first.locator(".cell-actions")).toHaveCSS("opacity", "1");
    await expect(first.locator(".cell-age")).toHaveCSS("opacity", "1");
    const peek = first.getByRole("button", { name: "View images" });
    await expect(peek).toBeVisible();
    await expect
      .poll(async () => {
        const [peekBox, cornerBox, actionsBox] = await Promise.all([
          peek.boundingBox(),
          first.locator(".cell-corner").boundingBox(),
          first.locator(".cell-actions").boundingBox(),
        ]);
        // A zero-size box would pass both bounds (#57).
        if (!peekBox?.width || !cornerBox?.width || !actionsBox?.width)
          return "missing";
        return {
          cornerBeforePeek: cornerBox.x + cornerBox.width <= peekBox.x + 1,
          actionsBeforeCorner: actionsBox.x + actionsBox.width <= cornerBox.x,
        };
      })
      .toEqual({ cornerBeforePeek: true, actionsBeforeCorner: true });
    await expiring.hover();
    await expect(expiring.locator(".expiry-pill")).toHaveCSS("opacity", "1");

    await first.locator(".cell-main").focus();
    await page.keyboard.press("ArrowRight");
    const cursor = page.locator(".grid-cell.focused");
    await expect(cursor).not.toHaveAttribute("data-item-id", "photo-space-0");
    await expect(cursor).toHaveCSS("outline-style", "solid");
    await expect(cursor).toHaveCSS("outline-width", "2px");
    await expect(cursor).toHaveCSS(
      "outline-color",
      theme === "light" ? "rgb(84, 107, 11)" : "rgb(214, 242, 75)",
    );

    await page.locator('[data-item-id="photo-space-0"] .cell-main').click();
    await expect(openReader(page)).toBeVisible();
  });
}

test("delayed singleton photos fill their cards after resizing and scrolling", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1470, height: 833 });
  await page.addInitScript(() => localStorage.setItem("sema:theme", "light"));
  await page.addInitScript(() => {
    HTMLImageElement.prototype.decode = function () {
      this.dataset.decodeAttempted = "true";
      return Promise.resolve();
    };
  });
  let releaseImages = () => {};
  const imagesReady = new Promise<void>((resolve) => {
    releaseImages = resolve;
  });
  await page.route("**/delayed-grid-*.svg", async (route) => {
    await imagesReady;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="240" fill="teal"/><rect y="240" width="640" height="240" fill="coral"/></svg>',
    });
  });
  const items = Array.from({ length: 48 }, (_, index) => ({
    ...item(`delayed-${index}`, "feed", `Delayed photo ${index}`, 0.9, "L"),
    media_url: `/delayed-grid-${index}.svg`,
    media_w: 640,
    media_h: 480,
  }));
  await stubFrontPage(page, [], items, []);
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const photo = page.locator('[data-item-id="delayed-0"] > img');
    await expect(photo).toBeAttached();
    await expect
      .poll(() => photo.evaluate((img: HTMLImageElement) => img.complete))
      .toBe(false);
    await page.setViewportSize({ width: 1024, height: 833 });
    releaseImages();
    const checkPhoto = async () => {
      await expect
        .poll(() =>
          photo.evaluate((img: HTMLImageElement) => {
            const bounds = img.getBoundingClientRect();
            const cell = img.parentElement;
            const title = cell
              ?.querySelector(".cell-copy h2")
              ?.getBoundingClientRect();
            return (
              img.complete &&
              img.dataset.decodeAttempted === "true" &&
              img.naturalWidth === 640 &&
              !!cell &&
              Math.abs(bounds.width - cell.clientWidth) < 1 &&
              Math.abs(bounds.height - cell.clientHeight) < 1 &&
              !!title &&
              title.top >= bounds.top &&
              title.bottom <= bounds.bottom
            );
          }),
        )
        .toBe(true);
      await expect(photo).toHaveCSS("opacity", "1");
    };
    await checkPhoto();
    const grid = page.locator(".grid-scroll");
    await grid.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(photo).toHaveCount(0);
    await grid.evaluate((element) => {
      element.scrollTop = 0;
    });
    await checkPhoto();
    await page.setViewportSize({ width: 1470, height: 833 });
    await checkPhoto();
    await page.screenshot({
      path: testInfo.outputPath("loaded-grid-photos.png"),
    });
  } finally {
    releaseImages();
  }
});

test("overscan photos prefetch just outside the viewport and explicitly decode", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1470, height: 833 });
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      this.dataset.decodeAttempted = "true";
      return decode.call(this);
    };
  });
  await stubFrontPage(
    page,
    [],
    Array.from({ length: 48 }, (_, index) =>
      item(`viewport-${index}`, "feed", `Photo ${index}`, 0.9, "L"),
    ),
    [],
  );
  await page.goto("/");
  const grid = page.locator(".grid-scroll");
  const first = page.locator('[data-item-id="viewport-0"] > img');
  await expect
    .poll(() =>
      first.evaluate(
        (image: HTMLImageElement) => image.complete && image.naturalWidth > 0,
      ),
    )
    .toBe(true);
  await expect(first).toHaveAttribute("data-decode-attempted", "true");
  const bufferedIDs = () =>
    grid.evaluate((element) => {
      const bottom = element.getBoundingClientRect().bottom;
      const margin = Math.min(240, element.clientHeight / 4);
      return Array.from(element.querySelectorAll(".grid-cell > img"))
        .filter((image) => {
          const top = image.getBoundingClientRect().top;
          return top >= bottom && top < bottom + margin;
        })
        .map((image) => image.parentElement?.getAttribute("data-item-id"));
    });
  await expect
    .poll(async () => (await bufferedIDs()).length)
    .toBeGreaterThan(0);
  const targetID = (await bufferedIDs())[0];
  const target = page.locator(`[data-item-id="${targetID}"] > img`);
  // Fetch ahead within the existing mounted buffer, before scrolling to it.
  await expect(target).toHaveAttribute("src", "/sema-mark.svg");
  await expect
    .poll(() =>
      target.evaluate(
        (image: HTMLImageElement) => image.complete && image.naturalWidth > 0,
      ),
    )
    .toBe(true);
  await expect(target).toHaveAttribute("data-decode-attempted", "true");
});

test("a Story Lead's measured height moves the grid's cells without remounting them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1470, height: 833 });
  await page.route("**/remount-fixture/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="teal"/></svg>',
    }),
  );
  const photo = (index: number) => ({
    ...item(`remount-${index}`, "feed", `Photo ${index}`, 0.9, "L"),
    media_url: `/remount-fixture/photo-${index}.svg`,
    media_w: 640,
    media_h: 480,
    favicon_url: "/remount-fixture/favicon.svg",
  });
  // The lead's measured height differs from the layout's first estimate, so
  // the measurement moves every row below the Story (#82).
  await stubFrontPage(
    page,
    [
      {
        story_id: "remount-story",
        source_count: 3,
        order_key: 0.95,
        size: "L",
        items: [photo(100), photo(101), photo(102)],
      },
    ],
    Array.from({ length: 24 }, (_, index) => photo(index)),
    [],
  );
  // Count every grid cell element the page creates, including ones a relayout
  // replaces before the test looks. A cell Solid only moves is counted once.
  // Note where each row first mounted, so the test can tell the measurement
  // moved rows, with or without remounting them.
  await page.addInitScript(() => {
    const mounts: Record<string, number> = {};
    const firstTops: Record<string, number> = {};
    const seen = new WeakSet<Element>();
    window.cellMounts = mounts;
    window.rowFirstTops = firstTops;
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const rows = [
            ...(node.matches(".grid-row") ? [node] : []),
            ...node.querySelectorAll(".grid-row"),
          ];
          for (const row of rows) {
            const key = row
              .querySelector(".grid-cell")
              ?.getAttribute("data-item-id");
            if (key && !(key in firstTops))
              firstTops[key] = Number.parseFloat(
                (row as HTMLElement).style.top,
              );
          }
          const cells = [
            ...(node.matches(".grid-cell") ? [node] : []),
            ...node.querySelectorAll(".grid-cell"),
          ];
          for (const cell of cells) {
            if (seen.has(cell)) continue;
            seen.add(cell);
            // A Story cell's data-item-id is its Cursor ID, `story:<id>`.
            const key = cell.getAttribute("data-item-id") ?? "?";
            mounts[key] = (mounts[key] ?? 0) + 1;
          }
        }
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/");
  await expect(
    page.locator('[data-story-id="remount-story"][data-lead-measured]'),
  ).toBeVisible();
  await expect(page.locator('[data-item-id="remount-0"]')).toBeVisible();
  // The counts are final once the measurement's relayout has landed: rows
  // below the Story sit lower than where they first mounted. This holds
  // whether the grid moved those rows or remounted them.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          [...document.querySelectorAll<HTMLElement>(".grid-row")].filter(
            (row) => {
              const key = row
                .querySelector(".grid-cell")
                ?.getAttribute("data-item-id");
              const first = key ? window.rowFirstTops?.[key] : undefined;
              return (
                first !== undefined && Number.parseFloat(row.style.top) > first
              );
            },
          ).length,
      ),
    )
    .toBeGreaterThan(0);
  const mounts = await page.evaluate(() => window.cellMounts ?? {});
  expect(mounts["story:remount-story"]).toBeDefined();
  expect(Object.entries(mounts).filter(([, count]) => count !== 1)).toEqual([]);
});

for (const width of [1470, 390]) {
  test(`image-free grid preserves layout and suppresses media requests at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 833 });
    // This test assigns scrollTop after PageDown; finish paging synchronously so
    // its animation cannot overwrite the subsequent virtualization checks.
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Each entry names the page that asked for it, so a failure shows whether
    // the image-free page or the one before it made the request.
    const requests: string[] = [];
    await page.route("**/memory-experiment/**", async (route) => {
      const request = route.request();
      requests.push(`${request.url()} from ${request.headers().referer}`);
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="teal"/></svg>',
      });
    });
    const photo = (index: number) => ({
      ...item(`no-images-${index}`, "feed", `Photo ${index}`, 0.9, "L"),
      media_url: `/memory-experiment/photo-${index}.svg`,
      media_w: 640,
      media_h: 480,
      media_variants: [
        {
          url: `/memory-experiment/variant-${index}.svg`,
          width: 640,
          height: 480,
        },
      ],
      favicon_url: "/memory-experiment/favicon.svg",
    });
    await stubFrontPage(
      page,
      [
        {
          story_id: "no-images-story",
          source_count: 3,
          order_key: 0.95,
          size: "L",
          items: [photo(100), photo(101), photo(102)],
        },
      ],
      Array.from({ length: 48 }, (_, index) => photo(index)),
      [],
    );
    // A page can still request media after the test has stopped waiting on
    // it: under SEMA_E2E_STRESS=resize a late ResizeObserver callback can make
    // the images-on grid remount its cells, fetching the favicon and then
    // every image again, while the next goto is still loading (#67). Unload
    // the page first, so every request recorded after the clear comes from
    // the page the test opens next.
    const leaveAndClearRequests = async () => {
      await page.goto("about:blank");
      requests.length = 0;
    };
    const grid = page.locator(".grid-scroll");
    const geometry = () =>
      grid.evaluate((element) => ({
        height: element.scrollHeight,
        cells: Array.from(element.querySelectorAll(".grid-cell")).map(
          (cell) => {
            const rect = (node: Element) => {
              const r = node.getBoundingClientRect();
              return [r.x, r.y, r.width, r.height].map(
                (v) => Math.round(v * 10) / 10,
              );
            };
            return {
              id: cell.getAttribute("data-item-id"),
              rect: rect(cell),
              images: Array.from(cell.querySelectorAll("img")).map(rect),
            };
          },
        ),
      }));
    await page.goto("/");
    await expect(grid).toHaveAttribute("data-grid-images", "on");
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    await expect
      .poll(() =>
        grid
          .locator("img[src]")
          .evaluateAll((images) =>
            images.every((image) => (image as HTMLImageElement).complete),
          ),
      )
      .toBe(true);
    // Wait for image loading and story measurements to finish before comparison.
    await grid.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const normal = await geometry();
    await leaveAndClearRequests();
    await page.goto("/?grid-images=off");
    await expect(grid).toHaveAttribute("data-grid-images", "off");
    await expect.poll(geometry).toEqual(normal);
    await expect(grid.locator("img")).not.toHaveCount(0);
    await expect(grid.locator("img[src], img[srcset]")).toHaveCount(0);
    expect(requests).toEqual([]);
    await page.keyboard.press("PageDown");
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await grid.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.locator('[data-item-id="no-images-47"]')).toBeVisible();
    await expect(grid.locator("img[src], img[srcset]")).toHaveCount(0);
    expect(requests).toEqual([]);
    await grid.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(page.locator('[data-item-id="no-images-0"]')).toBeVisible();
    await page.locator('[data-item-id="no-images-0"] .cell-main').click();
    await expect(page.locator(".reader .article-lead")).toHaveAttribute(
      "src",
      "/memory-experiment/photo-0.svg",
    );
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    await leaveAndClearRequests();
    await page.goto("/");
    await expect(grid).toHaveAttribute("data-grid-images", "on");
    await expect.poll(() => requests.length).toBeGreaterThan(0);
  });
}

test("grid releases detached nodes after repeated scrolling through loaded items", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "DOM counters require Chromium's CDP");
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1470, height: 833 });
  await stubFrontPage(
    page,
    [],
    Array.from({ length: 400 }, (_, index) => ({
      ...item(`retention-${index}`, "feed", `Photo ${index}`, 0.9, "L"),
      // Plain-src fixtures miss retention through native responsive listeners.
      media_variants: [
        { url: `/sema-mark.svg?small=${index}`, width: 768, height: 510 },
        { url: `/sema-mark.svg?large=${index}`, width: 1280, height: 850 },
      ],
    })),
    [],
  );
  await page.goto("/");
  const session = await page.context().newCDPSession(page);
  const grid = page.locator(".grid-scroll");
  const roundTrip = () =>
    grid.evaluate(async (element) => {
      const bottom = element.scrollHeight - element.clientHeight;
      const step = element.clientHeight;
      const visit = async (top: number) => {
        element.scrollTop = top;
        // Let virtual rows, intersection callbacks, and cached loads settle.
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      };
      for (let top = 0; top < bottom; top += step) await visit(top);
      await visit(bottom);
      for (let top = bottom; top > 0; top -= step) await visit(top);
      await visit(0);
    });
  const sample = async () => {
    await expect(
      page.locator('[data-item-id="retention-0"] > img'),
    ).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        Array.from(
          document.querySelectorAll<HTMLImageElement>(".grid-cell > img[src]"),
        ).map((image) => image.decode().catch(() => undefined)),
      );
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    // In some runs Chromium frees unreachable cards only on a third forced
    // collection: a heap snapshot then shows no retainer, yet the DOM counter
    // stays a viewport high across two (#11). So collect at least three times,
    // then until two collections in a row leave the count no lower. Retained
    // cards stay reachable, so they still keep the count high.
    const minCollections = 3;
    const maxCollections = 10;
    const settledCollections = 2;
    const history: number[] = [];
    let flatCollections = 0;
    while (history.length < maxCollections) {
      await session.send("HeapProfiler.collectGarbage");
      // Image decode completion and finalizers can release nodes on the next task.
      await page.evaluate(
        () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
      );
      const counters = await session.send("Memory.getDOMCounters");
      const previousNodes = history.at(-1) ?? Number.POSITIVE_INFINITY;
      flatCollections =
        counters.nodes < previousNodes ? 0 : flatCollections + 1;
      history.push(counters.nodes);
      if (
        history.length >= minCollections &&
        flatCollections >= settledCollections
      ) {
        return {
          ...counters,
          ...(await session.send("Runtime.getHeapUsage")),
        };
      }
    }
    throw new Error(
      `DOM node count never settled after ${maxCollections} collections: ${history.join(", ")}`,
    );
  };
  const initial = await sample();
  await roundTrip();
  const baseline = await sample();
  await roundTrip();
  const after = await sample();
  console.log("Grid retention after warm-up and another round trip", {
    initial,
    baseline,
    after,
  });
  // Count detached as well as connected nodes. Allow small browser bookkeeping
  // differences, but not another viewport's worth of retained cards.
  expect(after.nodes).toBeLessThan(initial.nodes + 400);
  expect(after.nodes).toBeLessThan(baseline.nodes + 200);
  expect(after.jsEventListeners).toBeLessThan(baseline.jsEventListeners + 20);
  await session.detach();
});

test("grid and reader both use the decode workaround", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    HTMLImageElement.prototype.decode = function () {
      this.dataset.decodeAttempted = "true";
      return Promise.reject(
        new DOMException("Source changed", "EncodingError"),
      );
    };
  });
  await stubFrontPage(
    page,
    [],
    [item("decode-error", "feed", "Decode failure", 0.9, "L")],
    [],
  );
  await page.goto("/");
  const card = page.locator('[data-item-id="decode-error"]');
  await expect
    .poll(() =>
      card
        .locator(":scope > img")
        .evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth > 0,
        ),
    )
    .toBe(true);
  await expect(card.locator(":scope > img")).toHaveAttribute(
    "data-decode-attempted",
    "true",
  );
  await card.locator(".cell-main").click();
  await expect(openReader(page)).toBeVisible();
  await expect(page.locator(".reader .article-lead")).toHaveAttribute(
    "data-decode-attempted",
    "true",
  );
  expect(errors).toEqual([]);
});

test("desktop Story Leads keep master's image floor and Headline counts", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("sema:theme", "dark"));
  const titles = [
    "The car industry A/B tested selling a car with and without CarPlay",
    "Double Fine’s first game since leaving Xbox is a comedy bus-driving sim called Thank You Bus Driver",
    "A story without an image still needs enough room for its complete headline",
    "A short story title",
  ];
  const relatedCounts = [1, 2, 3, 5];
  const stories = titles.map((title, index) => {
    const storyID = `floor-story-${index}`;
    return {
      story_id: storyID,
      source_count: relatedCounts[index] + 1,
      order_key: 1 - index * 0.05,
      size: "L",
      items: [
        {
          ...item(`floor-lead-${index}`, "lead", title, 1 - index * 0.05, "L"),
          story_id: storyID,
          ...(index === 2 ? { media_url: undefined } : {}),
        },
        ...Array.from({ length: relatedCounts[index] }, (_, related) => ({
          ...item(
            `floor-related-${index}-${related}`,
            `related-${related}`,
            related % 2
              ? title
              : "Another source explains what drivers chose and what the industry learned",
            0.5,
            "S",
          ),
          story_id: storyID,
        })),
      ],
    };
  });
  const singles = Array.from({ length: 10 }, (_, index) =>
    item(
      `floor-single-${index}`,
      "single",
      `Singleton ${index} with an ordinary headline`,
      0.8 - index * 0.05,
      (["L", "M", "S"] as const)[index % 3],
    ),
  );
  await stubFrontPage(page, stories, singles, []);
  // Measured on master, before #48 put the Lead's copy over its image: the
  // Headlines each Story's cell shows. A lone one left over has since taken
  // the footer's place, and opening its shelf leaves the cell as it was (#241).
  const shown = [1, 2, 1, 1];
  const cards = page.locator(".story-card");
  const geometry = () =>
    cards.evaluateAll((elements) =>
      elements.map((card) => {
        const shell = card.querySelector(".story-lead-shell") as HTMLElement;
        const lead = card.querySelector(".story-lead") as HTMLElement;
        const media = card.querySelector(".story-media-action");
        const headlines = card.querySelector(".story-headlines");
        const shellBox = shell.getBoundingClientRect();
        return {
          headlines: card.querySelectorAll(".story-headline").length,
          // The photo the copy leaves clear, or null for a text-only Lead.
          clearImage: media
            ? Math.round(lead.getBoundingClientRect().top - shellBox.top)
            : null,
          band: headlines
            ? Math.round(
                headlines.getBoundingClientRect().top - shellBox.bottom,
              )
            : 0,
        };
      }),
    );
  const expectLeads = async () => {
    for (const card of await geometry()) {
      expect(card.band).toBe(0);
      if (card.clearImage !== null)
        expect(card.clearImage).toBeGreaterThanOrEqual(126);
    }
  };
  for (const width of [1500, 1024]) {
    await page.setViewportSize({ width, height: 2400 });
    await page.goto("/");
    await expect(cards).toHaveCount(titles.length);
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(async () => (await geometry()).map((card) => card.headlines))
      .toEqual(shown);
    await expectLeads();
    const closed = await geometry();
    for (const [index, count] of relatedCounts.entries()) {
      if (count === shown[index]) continue;
      await page
        .locator(`[data-story-id="floor-story-${index}"]`)
        .getByRole("button", { name: /\+\d+ more$/ })
        .click();
      await expect(page.locator(".shelf .story-headline")).toHaveCount(
        count - shown[index],
      );
      await expect.poll(geometry).toEqual(closed);
    }
    await expectLeads();
  }
});

test("desktop Headline strips show an unread dot at their own heights", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  const title = "A Story about the new trailer and its release date";
  const member = (index: number, memberTitle: string, read: boolean) => ({
    ...item(`dot-member-${index}`, `source-${index}`, memberTitle, 0.6, "S"),
    story_id: "dot-story",
    read,
  });
  const story = {
    story_id: "dot-story",
    source_count: 4,
    order_key: 1,
    size: "L",
    items: [
      { ...item("dot-lead", "lead", title, 1, "L"), story_id: "dot-story" },
      member(0, title, false),
      member(1, "Another angle on what the trailer shows of the game", false),
      member(2, "A read Member about the release date", true),
    ],
  };
  await stubFrontPage(page, [story], [], []);
  await page.goto("/");
  const card = page.locator('[data-story-id="dot-story"]');
  await expect(card).toBeVisible();
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  // The cell shows the first Headline, and its shelf the other two.
  await card.getByRole("button", { name: "+2 more" }).click();
  await expect(page.locator(".shelf .story-headline")).toHaveCount(2);
  const strips = () =>
    page.locator(".story-headline").evaluateAll((elements) =>
      elements.map((strip) => {
        const source = strip.querySelector(".story-related-source");
        const dot = [...strip.querySelectorAll(".unread-dot")].find(
          (element) => element.getBoundingClientRect().width > 0,
        );
        const middle = (r?: DOMRect) => (r ? (r.top + r.bottom) / 2 : NaN);
        const d = dot?.getBoundingClientRect();
        return {
          id: (strip as HTMLElement).dataset.focusId,
          height: Math.round(strip.getBoundingClientRect().height),
          dot: !!dot,
          // The dot sits on the feed name and age line, inside the strip.
          dotOnSourceLine:
            !d ||
            Math.abs(middle(d) - middle(source?.getBoundingClientRect())) <= 3,
        };
      }),
    );
  await expect.poll(strips).toEqual([
    { id: "dot-member-0", height: 44, dot: true, dotOnSourceLine: true },
    { id: "dot-member-1", height: 72, dot: true, dotOnSourceLine: true },
    { id: "dot-member-2", height: 72, dot: false, dotOnSourceLine: true },
  ]);
});

// Size and position are the ranking, so no cell shows a rank: hover and the
// Cursor keep the corner's age, on an Item as on a Story (#95).
test("hover and the Cursor keep the corner's age on an Item and a Story", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  const story = (storyID: string, size: "L" | "M", score: number) => ({
    story_id: storyID,
    source_count: 2,
    order_key: score,
    size,
    items: [
      {
        ...item(`${storyID}-lead`, "lead", `${size} Story Lead`, score, "L"),
        story_id: storyID,
      },
      {
        ...item(`${storyID}-member`, "member", "A Member", score, "S"),
        story_id: storyID,
      },
    ],
  });
  const singles = Array.from({ length: 6 }, (_, index) => ({
    ...item(`rank-single-${index}`, "single", `Singleton ${index}`, 0.5, "S"),
    media_url: "/sema-mark.svg",
    media_w: 320,
    media_h: 180,
  }));
  await stubFrontPage(
    page,
    [story("rank-l", "L", 1), story("rank-m", "M", 0.7)],
    singles,
    [],
  );
  await page.goto("/");
  const cells = [
    page.locator('[data-story-id="rank-l"]'),
    page.locator('[data-story-id="rank-m"]'),
    page.locator('[data-item-id="rank-single-0"]'),
  ];
  // Nothing in the cell reads as a rank: no "top 10%", "top 40%" or "rest"
  // label in the corner, the Source badges or a hover hint.
  const keepsItsAge = async (cell: (typeof cells)[number]) => {
    const age = cell.locator(".cell-corner .cell-age");
    await expect(age).toHaveText("1d");
    await expect(age).toHaveCSS("opacity", "1");
    await expect(age).toBeVisible();
    await expect
      .poll(() =>
        cell.evaluate((c) =>
          [...c.querySelectorAll("*")]
            .filter((el) => el.checkVisibility({ opacityProperty: true }))
            .map((el) => (el as HTMLElement).innerText ?? "")
            .filter((text) => /\btop \d+%|^rest$/.test(text.trim())),
        ),
      )
      .toEqual([]);
  };
  for (const cell of cells) {
    // Hover puts the Cursor on the cell too.
    await cell.locator(".story-lead h2, .cell-copy h2").hover({ force: true });
    await expect(cell).toHaveClass(/\bfocused\b/);
    await keepsItsAge(cell);
  }
  await startKeyboardCursor(page);
  for (const cell of cells) {
    await putKeyboardCursorOn(cell);
    await expect(cell).toHaveClass(/\bfocused\b/);
    await expect(page.locator(".grid-scroll")).toHaveClass(
      /\bkeyboard-focus\b/,
    );
    await expect
      .poll(() =>
        cell.evaluate(
          (c) => !c.matches(":hover") && !!c.querySelector(":focus-visible"),
        ),
      )
      .toBe(true);
    await keepsItsAge(cell);
  }
});

// Puts the keyboard Cursor on `cell` as moving it by key does: the cell is
// the Cursor, its Open control has keyboard focus, and the pointer is off the
// grid. An Item's Open control doesn't take the Cursor when focused from
// script, and hover gives it only to a mouse that moves (#241), so the cell
// gets the `pointermove` of a move onto it, then a key press, which makes the
// Cursor the keyboard's again. Call `startKeyboardCursor` once first. It
// reads nothing back, so the band test's per-cell passes stay fast; callers
// check the state they need, as `topBandProblems` does with `only`.
async function putKeyboardCursorOn(cell: Locator) {
  await cell.evaluate((c) => {
    const { left, top } = c.getBoundingClientRect();
    c.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        clientX: left + 1,
        clientY: top + 1,
      }),
    );
    const control = c.querySelector<HTMLElement>(".story-lead, .cell-main");
    control?.focus();
    control?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Shift" }),
    );
  });
}

// The pointer leaves the grid and a key press marks the grid's focus as the
// keyboard's.
async function startKeyboardCursor(page: Page) {
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
}

test("story footers and neighboring singletons share the same bottom edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1513, height: 1071 });
  await page.addInitScript(() => localStorage.setItem("sema:theme", "light"));
  const story = {
    story_id: "aligned-story",
    source_count: 6,
    order_key: 0.85,
    size: "L",
    items: [
      {
        ...item(
          "aligned-lead",
          "ign",
          "Until Dawn 2 Reveals Release Date in New Trailer",
          0.85,
          "L",
        ),
        summary: "",
      },
      ...Array.from({ length: 5 }, (_, index) =>
        item(
          `aligned-related-${index}`,
          "overworld",
          `Other coverage ${index}: the January release date and new trailer reveal more details`,
          0.7,
          "S",
        ),
      ),
    ],
  };
  const items = Array.from({ length: 8 }, (_, index) => ({
    ...item(
      `aligned-singleton-${index}`,
      "feed",
      `Singleton ${index} with a headline below its photo`,
      0.9 - index * 0.1,
      "L",
    ),
    summary: "",
  }));
  await stubFrontPage(page, [story], items, []);
  await page.goto("/");
  const card = page.locator('[data-story-id="aligned-story"]');
  const row = page.locator(".grid-row").filter({ has: card });
  const expectAligned = async () => {
    await expect(card).toBeVisible();
    await expect
      .poll(() =>
        row.locator(".grid-cell").evaluateAll((cells) => {
          const bounds = cells.map((cell) => cell.getBoundingClientRect());
          return (
            bounds.length > 1 &&
            bounds.every(
              (rect) =>
                Math.abs(rect.top - bounds[0].top) < 1 &&
                Math.abs(rect.bottom - bounds[0].bottom) < 1,
            )
          );
        }),
      )
      .toBe(true);
  };
  for (const width of [1513, 1024, 768]) {
    await page.setViewportSize({ width, height: 1071 });
    await expectAligned();
  }
  await page.setViewportSize({ width: 1513, height: 1071 });
  await expectAligned();
  await page.screenshot({ path: "/tmp/sema-story-row-aligned.png" });
  await card.getByRole("button", { name: /\+\d+ more/ }).click();
  await expect(page.locator(".shelf .story-headline")).toHaveCount(4);
  await expectAligned();
  await expect
    .poll(() =>
      page.locator(".grid-row").evaluateAll((rows) => {
        const bounds = rows
          .map((row) => row.getBoundingClientRect())
          .sort((a, b) => a.top - b.top);
        return bounds.every(
          (rect, index) => index === 0 || rect.top > bounds[index - 1].bottom,
        );
      }),
    )
    .toBe(true);
});

for (const preference of ["dark", "system"] as const) {
  test(`dark grid uses established tokens and shared read states (${preference})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1513, height: 1071 });
    await page.emulateMedia({
      colorScheme: preference === "system" ? "dark" : "light",
    });
    await page.addInitScript(
      (theme) => localStorage.setItem("sema:theme", theme),
      preference,
    );
    const lead = {
      ...item(
        "dark-lead",
        "hn",
        "Smartphone makers don't bother to comply with EU repairability requirements",
        0.95,
        "L",
      ),
      feed_title: "Hacker News: Front Page",
      media_url: "/dark-grid-fixture.svg",
      summary: "",
    };
    const story = {
      story_id: "dark-story",
      source_count: 3,
      order_key: 0.95,
      size: "L",
      items: [
        lead,
        {
          ...item("dark-duplicate", "register", lead.title, 0.7, "S"),
          feed_title: "www.theregister.com - Articles",
        },
        item(
          "dark-angle",
          "ars",
          "Why repairability requirements matter to consumers",
          0.6,
          "S",
        ),
      ],
    };
    const readLead = {
      ...item(
        "dark-read-lead",
        "vancouver",
        "Railtown: Rethinking Vancouver's industrial-creative enclave",
        0.85,
        "L",
      ),
      feed_title: "r/vancouver",
      read: true,
      media_url: "/dark-grid-fixture.svg",
      summary: "",
    };
    const readStory = {
      story_id: "dark-read-story",
      source_count: 2,
      order_key: 0.85,
      size: "L",
      items: [
        readLead,
        {
          ...item(
            "dark-read-related",
            "sun",
            "Vancouver&#39;s industrial future",
            0.5,
            "S",
          ),
          read: true,
        },
      ],
    };
    const items = [
      {
        ...item(
          "dark-single",
          "ars",
          "The complex corporate web behind a $3.2 billion AI data center",
          1,
          "L",
        ),
        summary: "",
        media_url: "/dark-grid-fixture.svg",
      },
      {
        ...item(
          "dark-read-single",
          "9to5",
          "Reports describe two ways for Apple to make more money: only one is good",
          0.9,
          "L",
        ),
        read: true,
        summary: "",
        media_url: "/dark-grid-fixture.svg",
      },
      {
        ...item(
          "dark-low",
          "ign",
          "Until Dawn 2 Reveals Release Date in New Trailer",
          0.8,
          "L",
        ),
        summary: "",
        media_url: "/dark-grid-fixture.svg",
      },
      {
        ...item(
          "dark-last",
          "lobsters",
          "Conquering Entropy: Cultivating Trust",
          0.75,
          "L",
        ),
        summary: "",
        media_url: "/dark-grid-fixture.svg",
      },
    ];
    await page.route("**/dark-grid-fixture.svg", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#50696e"/><path d="M0 250L140 40L360 220L530 70L600 140V300H0Z" fill="#91aaab"/></svg>',
      }),
    );
    await stubFrontPage(page, [story, readStory], items, []);
    await page.goto("/");
    await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
    const grid = page.locator(".grid-scroll");
    const card = page.locator('[data-story-id="dark-story"]');
    const readCard = page.locator('[data-story-id="dark-read-story"]');
    const singleton = page.locator('[data-item-id="dark-single"]');
    const readSingleton = page.locator('[data-item-id="dark-read-single"]');
    await expect(grid).toHaveClass(/refined-grid/);
    await expect(page.locator(".app-header")).toHaveCSS(
      "background-color",
      "rgb(11, 12, 14)",
    );
    for (const cell of [card, readCard, singleton, readSingleton]) {
      await expect(cell).toHaveCSS("background-color", "rgb(23, 24, 26)");
      await expect(cell).toHaveCSS("border-top-color", "rgb(28, 29, 31)");
      await expect(cell.locator("h2").first()).toHaveCSS(
        "color",
        "rgb(244, 242, 238)",
      );
      await expect(cell).toHaveCSS("opacity", "1");
    }
    await expect(readCard.locator(".story-media")).toHaveCSS("filter", "none");
    await expect(readSingleton.locator(":scope > img")).toHaveCSS(
      "filter",
      "none",
    );
    await expect
      .poll(() => grid.evaluate(storyCellProblems, ["dark-story"]))
      .toEqual([]);
    await expect(card.locator(".story-headlines")).toHaveCSS(
      "background-color",
      "rgb(23, 24, 26)",
    );
    await expect(card.locator(".story-feed")).toHaveCSS(
      "color",
      "rgb(199, 204, 211)",
    );
    await expect(card.locator(".cell-corner .unread-dot")).toHaveCSS(
      "background-color",
      "rgb(214, 242, 75)",
    );
    await expect(readCard.locator(".unread-dot")).toHaveCount(0);
    await expect(card.locator(".story-headline").first()).toContainText(
      "Also covered by The Register",
    );
    await singleton.hover();
    await expect(singleton).toHaveCSS("background-color", "rgb(31, 33, 36)");
    await expect(singleton).toHaveCSS("outline-style", "none");
    const footer = card.locator(".story-headline").first();
    await footer.hover();
    await expect(footer).toHaveCSS("background-color", "rgb(31, 33, 36)");
    await card.locator(".story-lead").focus();
    await page.keyboard.press("ArrowDown");
    await expect(footer).toBeFocused();
    await expect(footer).toHaveCSS("outline-color", "rgb(214, 242, 75)");
    await page.keyboard.press("ArrowUp");
    await expect(card.locator(".story-lead")).toBeFocused();
    await expect(card).toHaveCSS("outline-color", "rgb(214, 242, 75)");
    await page.locator(".app-header").hover();
    await page.screenshot({
      path: `/tmp/sema-direction-a-dark-${preference}.png`,
    });
    for (const width of [1024, 768]) {
      await page.setViewportSize({ width, height: 1071 });
      await expect
        .poll(() => grid.evaluate(storyCellProblems, ["dark-story"]))
        .toEqual([]);
      await expect
        .poll(() =>
          singleton
            .locator(":scope > img")
            .evaluate((img) => img.getBoundingClientRect().height),
        )
        .toBeGreaterThan(126);
    }
    await page.setViewportSize({ width: 1513, height: 1071 });
    await page.getByRole("switch", { name: "Unread", exact: true }).check();
    await expect(grid.locator(".unread-dot")).toHaveCount(0);
    await expect(readCard).toHaveCSS("background-color", "rgb(16, 17, 19)");
    await expect(readCard.locator(".story-headlines")).toHaveCSS(
      "background-color",
      "rgb(16, 17, 19)",
    );
    await expect(readCard.locator(".story-lead h2")).toHaveCSS(
      "color",
      "rgb(199, 204, 211)",
    );
    await expect(readCard.locator(".story-media")).toHaveCSS(
      "filter",
      "opacity(0.55)",
    );
    await singleton.hover();
    await page.keyboard.press("m");
    await page.locator(".app-header").hover();
    await expect(singleton.locator(":scope > img")).toHaveCSS(
      "filter",
      "opacity(0.55)",
    );
    await expect(singleton.locator("h2")).toHaveCSS(
      "color",
      "rgb(199, 204, 211)",
    );
    await page.screenshot({
      path: `/tmp/sema-direction-a-dark-unread-${preference}.png`,
    });
  });
}

test.describe("mobile shared grid design", () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const theme of ["light", "dark"] as const) {
    for (const width of [320, 393, 430]) {
      test(`fits cells and Headlines at ${width}px in ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 920 });
        await page.addInitScript(
          (theme) => localStorage.setItem("sema:theme", theme),
          theme,
        );
        await page.route("**/mobile-landscape.svg", (route) =>
          route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><path fill="#50696e" d="M0 0h640v360H0z"/><path fill="#91a9a9" d="m0 300 180-240 220 230L560 100l80 80v180H0z"/></svg>',
          }),
        );
        const photo = {
          media_url: "/mobile-landscape.svg",
          media_w: 640,
          media_h: 360,
        };
        const lead = {
          ...item(
            "phone-lead",
            "hn",
            "Smartphone makers don't bother to comply with EU repairability requirements",
            1,
            "L",
          ),
          ...photo,
          feed_title: "Hacker News: Front Page",
        };
        const duplicate = {
          ...item("phone-duplicate", "register", lead.title, 0.8, "S"),
          feed_title: "www.theregister.com - Articles",
        };
        const story = {
          story_id: "phone-story",
          source_count: 3,
          order_key: 1,
          size: "L",
          items: [
            lead,
            duplicate,
            item(
              "phone-angle",
              "ars",
              "What the new repairability rules mean for consumers and the devices they own",
              0.7,
              "S",
            ),
          ],
        };
        const readLead = {
          ...item(
            "phone-read",
            "ign",
            "Until Dawn 2 Reveals Release Date in New Trailer",
            0.95,
            "L",
          ),
          ...photo,
          feed_title: "IGN All",
          read: true,
        };
        const readStory = {
          story_id: "phone-read-story",
          source_count: 2,
          order_key: 0.95,
          size: "L",
          items: [
            readLead,
            {
              ...item(
                "phone-read-duplicate",
                "eurogamer",
                readLead.title,
                0.6,
                "S",
              ),
              feed_title: "Eurogamer.net Latest Articles Feed",
              read: true,
            },
          ],
        };
        const items = [
          {
            ...item(
              "phone-single",
              "polygon",
              "Apple Maps changes name of Lake Ontario to Lake America",
              0.9,
              "L",
            ),
            ...photo,
            feed_title: "Polygon.com",
          },
          {
            ...item(
              "phone-text",
              "custom",
              "A thoughtful look at Vancouver's changing neighbourhoods",
              0.5,
              "M",
            ),
            feed_title: "A custom community name that should be preserved",
          },
          {
            ...item(
              "phone-medium",
              "news",
              "How a new generation of batteries could change electric vehicles",
              0.4,
              "M",
            ),
            ...photo,
          },
          ...[1, 2, 3].map((n) => ({
            ...item(
              `phone-small-${n}`,
              "hn",
              "Developers discuss a new approach to software performance",
              0.3 - n * 0.01,
              "S",
            ),
            ...photo,
            feed_title: "Hacker News: Front Page",
          })),
        ];
        await stubFrontPage(page, [story, readStory], items, []);
        await page.goto("/");
        const grid = page.locator(".grid-scroll");
        const card = page.locator('[data-story-id="phone-story"]');
        const readCard = page.locator('[data-story-id="phone-read-story"]');
        const single = page.locator('[data-item-id="phone-single"]');
        await expect(grid).toHaveClass(/mobile-refined-grid/);
        await expect(grid.locator(".unread-dot")).toHaveCount(0);
        await expect(card.locator(".story-related-source")).toHaveText(
          "Also covered by The Register · 1d",
        );
        await expect(card.locator(".story-meta")).toContainText("Hacker News");
        // The strip sits on the raised page surface; the Lead stays media.
        await expect(card.locator(".story-headlines")).toHaveCSS(
          "background-color",
          theme === "light" ? "rgb(255, 255, 255)" : "rgb(23, 24, 26)",
        );
        await expect(card.locator(".story-related-source")).toHaveCSS(
          "color",
          theme === "light" ? "rgb(92, 97, 105)" : "rgb(168, 174, 182)",
        );
        await expect(readCard).toHaveClass(/is-read/);
        await expect(readCard.locator(".story-media")).toHaveCSS(
          "filter",
          "opacity(0.55)",
        );
        await page.evaluate(() => document.fonts.ready);
        await expect
          .poll(() =>
            grid.evaluate((el) => {
              const problems: string[] = [];
              for (const card of el.querySelectorAll<HTMLElement>(
                ".grid-cell",
              )) {
                const box = card.getBoundingClientRect();
                for (const copy of card.querySelectorAll<HTMLElement>(
                  "h2, .cell-meta, .story-meta, .story-related-copy",
                )) {
                  const r = copy.getBoundingClientRect();
                  if (r.width === 0) continue;
                  if (
                    r.bottom > box.bottom + 1 ||
                    r.right > box.right + 1 ||
                    r.left < box.left - 1
                  )
                    problems.push(
                      `${card.dataset.itemId}: ${copy.className || copy.tagName}`,
                    );
                }
              }
              return problems;
            }),
          )
          .toEqual([]);
        await expect
          .poll(() => grid.evaluate(singleImageCellProblems))
          .toEqual([]);
        // Unread only shows no dots; the Story is a 200px Lead plus a strip.
        await expect
          .poll(() => grid.evaluate(storyCellProblems, []))
          .toEqual([]);
        await expect
          .poll(() => grid.evaluate(phoneHeadlineStripProblems, []))
          .toEqual([]);
        await expect
          .poll(async () => {
            const [cardBox, firstStrip] = await Promise.all([
              card.boundingBox(),
              card.locator(".story-headline").boundingBox(),
            ]);
            if (!cardBox || !firstStrip) return "missing";
            return {
              height: Math.round(cardBox.height),
              stripTop: Math.round(firstStrip.y - cardBox.y),
            };
          })
          .toEqual({ height: 200 + 52 + 44, stripTop: 199 });
        await card.getByRole("button", { name: "+1 more" }).tap();
        await expect(card.locator(".story-related-title")).toHaveText(
          "What the new repairability rules mean for consumers and the devices they own",
        );
        await expect
          .poll(() =>
            card.evaluate((el) => {
              const meta = el
                .querySelector(".story-meta")
                ?.getBoundingClientRect();
              const footer = el
                .querySelector(".story-headlines")
                ?.getBoundingClientRect();
              const copy = el
                .querySelector(".story-related-title")
                ?.getBoundingClientRect();
              return (
                !!meta &&
                !!footer &&
                !!copy &&
                meta.bottom <= footer.top &&
                copy.bottom <= el.getBoundingClientRect().bottom
              );
            }),
          )
          .toBe(true);
        await card.getByRole("button", { name: "Show less" }).tap();
        await page.locator(".filter-button").tap();
        await page
          .getByRole("switch", { name: "Unread only", exact: true })
          .uncheck();
        await page.getByRole("button", { name: "Close filter" }).tap();
        await expect(readCard).not.toHaveClass(/is-read/);
        await expect(readCard.locator(".story-media")).toHaveCSS(
          "filter",
          "none",
        );
        await expect(readCard.locator("h2")).toHaveCSS(
          "color",
          "rgb(244, 242, 238)",
        );
        await expect
          .poll(() => grid.evaluate(storyCellProblems, ["phone-story"]))
          .toEqual([]);
        await expect
          .poll(() =>
            grid.evaluate(phoneHeadlineStripProblems, ["phone-duplicate"]),
          )
          .toEqual([]);
        await expect(single.locator(".cell-corner .unread-dot")).toBeVisible();
        await expect(single.locator(".cell-corner .cell-age")).toHaveText("1d");
        await expect(readCard.locator(".unread-dot")).toHaveCount(0);
        await expect(single.locator(".cell-feed")).toHaveText("Polygon");
        await expect(single.locator("h2")).toHaveCSS(
          "color",
          "rgb(244, 242, 238)",
        );
        await expect
          .poll(() => grid.evaluate(singleImageCellProblems))
          .toEqual([]);
        for (const id of ["phone-single", "phone-medium", "phone-small-1"])
          expect(
            await titleContrast(page, `[data-item-id="${id}"]`),
          ).toBeGreaterThanOrEqual(4.5);
        await expect
          .poll(() =>
            grid
              .locator(".grid-cell > img")
              .evaluateAll((images) =>
                images.every((img) => getComputedStyle(img).opacity === "1"),
              ),
          )
          .toBe(true);
        await expect(page.locator('[data-item-id="phone-text"] h2')).toHaveCSS(
          "padding-right",
          "0px",
        );
        await page.screenshot({
          path: `/tmp/sema-mobile-${theme}-${width}.png`,
        });
        await readCard.locator(".story-lead").focus();
        await page.keyboard.press("Shift+F10");
        const sheet = page.getByRole("dialog", {
          name: `Actions for ${readLead.title}`,
        });
        await expect(sheet).toBeVisible();
        await expect(sheet.locator(".sheet-headline")).not.toHaveClass(/read/);
        await expect(sheet.locator(".story-related-source")).toHaveText(
          "Also covered by Eurogamer · 1d",
        );
        await sheet
          .getByRole("button", { name: `Open ${readLead.title}`, exact: true })
          .tap();
        await expect(page.locator(".reader-scroll")).toBeVisible();
      });
    }
  }
});

test.describe("text-only cells", () => {
  const longSummary = Array.from(
    { length: 8 },
    (_, index) =>
      `Paragraph ${index + 1} of the summary explains what the article covers and why a reader might care about it today.`,
  ).join(" ");
  const textOnly = (
    itemID: string,
    title: string,
    score: number,
    size: "S" | "M" | "L",
    extra: Record<string, unknown> = {},
  ) => ({
    ...item(itemID, "atlantic", title, score, size),
    media_url: undefined,
    media_w: undefined,
    media_h: undefined,
    feed_title: "The Atlantic",
    summary: longSummary,
    ...extra,
  });
  const items = [
    textOnly(
      "text-large",
      "How cities plan for the next century of growth and what it costs them",
      0.99,
      "L",
    ),
    textOnly(
      "text-medium",
      "A thoughtful look at Vancouver's changing neighbourhoods and the people who live in them",
      0.8,
      "M",
    ),
    textOnly("text-bare", "An Item that arrived without a summary", 0.7, "M", {
      summary: "",
    }),
    textOnly("text-small", "Developers discuss a new approach", 0.6, "S"),
    textOnly("text-read", "A Read text-only Item", 0.5, "S", { read: true }),
    textOnly("text-short", "Short summary", 0.4, "M", {
      summary: "One line.",
    }),
  ];
  // An M Story whose Lead has no photo is a text-only cell under its Source count.
  const story = {
    story_id: "text-story",
    source_count: 2,
    order_key: 0.75,
    size: "M",
    items: [
      textOnly("text-story-lead", "A Story Lead without a photo", 0.75, "M", {
        story_id: "text-story",
      }),
      textOnly("text-story-member", "Another Source on it", 0.74, "S", {
        story_id: "text-story",
      }),
    ],
  };

  for (const theme of ["light", "dark"] as const) {
    for (const width of [320, 393, 430, 1440]) {
      test(`put the title at the top and the summary in the spare space at ${width}px in ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 1400 });
        await page.addInitScript(
          (theme) => localStorage.setItem("sema:theme", theme),
          theme,
        );
        await stubFrontPage(page, [story], items, []);
        await page.goto("/");
        await expect(page.locator(".grid-cell").first()).toBeVisible();
        if (width < phoneViewportMaxWidth) {
          await page.locator(".filter-button").click();
          await page
            .getByRole("switch", { name: "Unread only", exact: true })
            .uncheck();
          await page.getByRole("button", { name: "Close filter" }).click();
        } else {
          await page
            .getByRole("switch", { name: "Unread", exact: true })
            .uncheck();
        }
        await expect(page.locator(".grid-cell")).toHaveCount(items.length + 1);
        await page.evaluate(() => document.fonts.ready);

        const read = page.locator('[data-item-id="text-read"]');
        await expect(read.locator(".unread-dot")).toHaveCount(0);
        const unread = page.locator('[data-item-id="text-medium"]');
        await expect(unread.locator(".cell-meta .unread-dot")).toBeVisible();
        await expect(unread.locator(".cell-copy p")).toHaveText(longSummary);
        await expect(unread.locator(".cell-meta")).toContainText(
          /The Atlantic\s*·\s*1d/,
        );
        await expect(unread).toHaveCSS(
          "background-color",
          theme === "light" ? "rgb(255, 255, 255)" : "rgb(23, 24, 26)",
        );
        await expect(unread.locator("h2")).toHaveCSS(
          "color",
          theme === "light" ? "rgb(20, 22, 26)" : "rgb(244, 242, 238)",
        );
        if (theme === "light")
          await expect(unread.locator(".cell-meta .unread-dot")).toHaveCSS(
            "box-shadow",
            "rgb(20, 22, 26) 0px 0px 0px 1.5px",
          );

        // Short titles leave room for a summary in every row.
        const alwaysRoom = ["text-large", "text-read", "text-short"];
        await expect
          .poll(() =>
            page.locator(".grid-cell").evaluateAll((cells, alwaysRoom) => {
              const problems: string[] = [];
              for (const cell of cells as HTMLElement[]) {
                const id = cell.dataset.itemId ?? "";
                const box = cell.getBoundingClientRect();
                const title = cell.querySelector("h2")?.getBoundingClientRect();
                const meta = cell.querySelector(".cell-meta");
                const metaBox = meta?.getBoundingClientRect();
                const summary = cell.querySelector<HTMLElement>(".cell-copy p");
                if (!title || !meta || !metaBox) {
                  problems.push(`${id}: missing copy`);
                  continue;
                }
                const inside = (r: DOMRect) =>
                  r.top >= box.top - 1 &&
                  r.bottom <= box.bottom + 1 &&
                  r.left >= box.left - 1 &&
                  r.right <= box.right + 1;
                // An M Story's count is on its feed line (#84, #87).
                if (title.top - box.top > 16 || title.top < box.top)
                  problems.push(`${id}: title not at top`);
                if (box.bottom - metaBox.bottom > 16)
                  problems.push(`${id}: bottom line not at bottom`);
                for (const el of [
                  cell.querySelector("h2"),
                  meta,
                  ...meta.children,
                  summary,
                ]) {
                  if (!el) continue;
                  const r = el.getBoundingClientRect();
                  if (r.width > 0 && !inside(r))
                    problems.push(`${id}: ${el.className || el.tagName} out`);
                }
                const parts = [".cell-feed", ".refined-age", ".unread-dot"]
                  .map((selector) => meta.querySelector(selector))
                  .filter((el): el is Element => !!el)
                  .map((el) => el.getBoundingClientRect());
                const middle = (r: DOMRect) => (r.top + r.bottom) / 2;
                if (
                  parts.length < 2 ||
                  parts.some(
                    (r) =>
                      r.width === 0 ||
                      Math.abs(middle(r) - middle(parts[0])) > 3,
                  )
                )
                  problems.push(`${id}: bottom line not one line`);
                if (id === "text-bare") {
                  if (summary && summary.getBoundingClientRect().height > 0)
                    problems.push(`${id}: empty summary shown`);
                  continue;
                }
                const h2 = cell.querySelector("h2");
                const titleLines =
                  title.height /
                  Number.parseFloat(
                    h2 ? getComputedStyle(h2).lineHeight : "NaN",
                  );
                if (Math.abs(titleLines - Math.round(titleLines)) > 0.05)
                  problems.push(`${id}: title shows ${titleLines} lines`);
                const summaryBox = summary?.getBoundingClientRect();
                if (!summary || !summaryBox) {
                  problems.push(`${id}: no summary`);
                  continue;
                }
                const summaryStyle = getComputedStyle(summary);
                const lineHeight = Number.parseFloat(summaryStyle.lineHeight);
                // A short phone row whose title takes its full clamp leaves
                // less than a line; the summary then gives way entirely.
                if (summaryStyle.visibility === "hidden") {
                  const room =
                    metaBox.top -
                    title.bottom -
                    Number.parseFloat(summaryStyle.marginTop) -
                    Number.parseFloat(summaryStyle.marginBottom);
                  if (alwaysRoom.includes(id) || room >= lineHeight)
                    problems.push(`${id}: summary hidden with ${room}px room`);
                  continue;
                }
                const lines = summaryBox.height / lineHeight;
                if (lines < 0.95 || Math.abs(lines - Math.round(lines)) > 0.05)
                  problems.push(`${id}: summary shows ${lines} lines`);
                if (summaryBox.top < title.bottom - 1)
                  problems.push(`${id}: summary over title`);
                if (summaryBox.bottom > metaBox.top + 1)
                  problems.push(`${id}: summary over bottom line`);
                if (
                  id !== "text-short" &&
                  summary.scrollHeight <= summary.clientHeight
                )
                  problems.push(`${id}: long summary not clamped`);
                if (
                  id !== "text-short" &&
                  metaBox.top - summaryBox.bottom > lineHeight + 12
                )
                  problems.push(`${id}: summary leaves a spare line`);
              }
              return problems;
            }, alwaysRoom),
          )
          .toEqual([]);
        await page.screenshot({
          path: `/tmp/sema-text-cells-${theme}-${width}.png`,
        });
      });
    }
  }

  // An L Story whose Lead has no photo takes the large text-only anatomy.
  const largeStory = {
    story_id: "text-large-story",
    source_count: 3,
    order_key: 1.2,
    size: "L",
    items: [
      textOnly(
        "text-large-story-lead",
        "A large Story Lead without a photo",
        1.2,
        "L",
        { story_id: "text-large-story" },
      ),
      ...[0, 1].map((index) =>
        textOnly(
          `text-large-story-member-${index}`,
          `Another Source on the large Story ${index}`,
          1.1,
          "S",
          { story_id: "text-large-story" },
        ),
      ),
    ],
  };
  for (const theme of ["light", "dark"] as const) {
    for (const width of [393, 1440]) {
      test(`give a text-only L Story Lead the large text anatomy at ${width}px in ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 1400 });
        await page.addInitScript(
          (theme) => localStorage.setItem("sema:theme", theme),
          theme,
        );
        await stubFrontPage(page, [largeStory], items, []);
        await page.goto("/");
        const lead = page.locator('[data-story-id="text-large-story"]');
        await expect(lead).toBeVisible();
        // All, not Unread, so the Lead shows its unread dot.
        if (width < phoneViewportMaxWidth) {
          await page.locator(".filter-button").click();
          await page
            .getByRole("switch", { name: "Unread only", exact: true })
            .uncheck();
          await page.getByRole("button", { name: "Close filter" }).click();
        } else {
          await page
            .getByRole("switch", { name: "Unread", exact: true })
            .uncheck();
        }
        await expect(lead.locator(".story-meta .unread-dot")).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const title = lead.locator(".story-lead h2");
        await expect(title).toHaveCSS(
          "font-size",
          width < phoneGridMaxWidth ? "22px" : "27px",
        );
        await expect(title).toHaveCSS("font-weight", "600");
        await expect(lead.locator(".story-lead p")).toHaveText(longSummary);
        await expect
          .poll(() =>
            lead.evaluate((card) => {
              const problems: string[] = [];
              const shell = card.querySelector(".story-lead-shell");
              const h2 = card.querySelector(".story-lead h2");
              const summary = card.querySelector<HTMLElement>(".story-lead p");
              const meta = card.querySelector(".story-meta");
              const badge = card.querySelector(
                '[role="img"][aria-label$=" sources"]',
              );
              if (!shell || !h2 || !summary || !meta || !badge)
                return ["missing Lead copy"];
              const box = shell.getBoundingClientRect();
              const titleBox = h2.getBoundingClientRect();
              const metaBox = meta.getBoundingClientRect();
              const summaryBox = summary.getBoundingClientRect();
              const top = badge.getBoundingClientRect().bottom;
              if (titleBox.top < top || titleBox.top - top > 16)
                problems.push("title not at top");
              if (
                box.bottom - metaBox.bottom > 16 ||
                metaBox.bottom > box.bottom
              )
                problems.push("bottom line not at bottom");
              const parts = [".story-feed", "small", ".unread-dot"]
                .map((selector) => meta.querySelector(selector))
                .map((el) => el?.getBoundingClientRect());
              const middle = (r: DOMRect) => (r.top + r.bottom) / 2;
              if (
                parts.some(
                  (r) =>
                    !r ||
                    r.width === 0 ||
                    Math.abs(middle(r) - middle(metaBox)) > 3,
                )
              )
                problems.push("bottom line not one line");
              const style = getComputedStyle(summary);
              const lineHeight = Number.parseFloat(style.lineHeight);
              const lines = summaryBox.height / lineHeight;
              if (
                style.visibility === "hidden" ||
                lines < 0.95 ||
                Math.abs(lines - Math.round(lines)) > 0.05
              )
                problems.push(`summary shows ${lines} lines`);
              if (summaryBox.top < titleBox.bottom - 1)
                problems.push("summary over title");
              if (summaryBox.bottom > metaBox.top + 1)
                problems.push("summary over bottom line");
              if (summary.scrollHeight <= summary.clientHeight)
                problems.push("long summary not clamped");
              if (metaBox.top - summaryBox.bottom > lineHeight + 12)
                problems.push("summary leaves a spare line");
              return problems;
            }),
          )
          .toEqual([]);
        await lead.screenshot({
          path: `/tmp/sema-text-large-story-${theme}-${width}.png`,
        });
      });
    }
  }
});

// Copy that gave up room it needn't: a gutter for a hidden corner, a phone
// Scope target inside the Open area, unbreakable titles and px titles (#97).
test.describe("cell copy fit", () => {
  const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
  const noPhoto = {
    media_url: undefined,
    media_w: undefined,
    media_h: undefined,
  };
  const long = "with a title long enough to wrap across more than one line";
  const cellOf = (
    id: string,
    size: "S" | "M" | "L",
    media: object,
    score: number,
    extra: Record<string, unknown> = {},
  ) => ({
    ...item(id, "atlantic", `${id} ${long}`, score, size),
    ...media,
    feed_title: "The Atlantic",
    ...extra,
  });
  const storyOf = (
    id: string,
    size: "M" | "L",
    media: object,
    order: number,
  ) => ({
    story_id: id,
    source_count: 3,
    order_key: order,
    size,
    items: [
      cellOf(`${id}-lead`, size, media, order, { story_id: id }),
      cellOf(`${id}-angle`, "S", noPhoto, 0.5, {
        story_id: id,
        feed_id: "angle",
        title: "A different angle on the same news from another Source",
      }),
      cellOf(`${id}-also`, "S", noPhoto, 0.4, {
        story_id: id,
        feed_id: "also",
      }),
    ],
  });
  // Every cell title role: photo and text Items by Size, and photo and text
  // Stories with their Headlines.
  const roles = {
    stories: [
      storyOf("story-photo-l", "L", photo, 0.99),
      storyOf("story-text-l", "L", noPhoto, 0.97),
      storyOf("story-photo-m", "M", photo, 0.95),
      storyOf("story-text-m", "M", noPhoto, 0.93),
    ],
    items: [
      cellOf("photo-l", "L", photo, 0.98),
      cellOf("photo-m", "M", photo, 0.96),
      cellOf("photo-s", "S", photo, 0.94),
      cellOf("text-l", "L", noPhoto, 0.92),
      cellOf("text-m", "M", noPhoto, 0.91),
      cellOf("text-s", "S", noPhoto, 0.9),
    ],
  };
  // Each title's computed font size in px, keyed by its cell and role.
  const titleSizes = (grid: Element) =>
    Object.fromEntries(
      [
        ...grid.querySelectorAll<HTMLElement>(
          ".grid-row > .grid-cell :is(.cell-copy h2, .story-lead h2, .story-headline .story-related-title)",
        ),
      ].map((title) => {
        const cell = title.closest<HTMLElement>(".grid-cell");
        const id = cell?.dataset.storyId ?? cell?.dataset.itemId;
        const headline = title.closest(".story-headline");
        const role = headline
          ? `headline ${[...(cell?.querySelectorAll(".story-headline") ?? [])].indexOf(headline)}`
          : "title";
        return [
          `${id} ${role}`,
          Number.parseFloat(getComputedStyle(title).fontSize),
        ];
      }),
    );
  // The sizes each title rendered at in px before they moved onto rem
  // tokens (#97): the rendered scale is the truth (#93).
  const desktopSizes = {
    "photo-l title": 27,
    "photo-m title": 19,
    "photo-s title": 15,
    "story-photo-l headline 0": 13.5,
    "story-photo-l title": 27,
    "story-photo-m title": 19,
    "story-text-l headline 0": 13.5,
    "story-text-l title": 27,
    "story-text-m title": 17,
    "text-l title": 27,
    "text-m title": 17,
    "text-s title": 15,
  };
  const phoneSizes = {
    "photo-l title": 19,
    "photo-m title": 15,
    "photo-s title": 15,
    "story-photo-l headline 0": 14,
    "story-photo-l title": 22,
    "story-photo-m title": 15,
    "story-text-l headline 0": 14,
    "story-text-l title": 22,
    "story-text-m title": 15,
    "text-l title": 19,
    "text-m title": 15,
    "text-s title": 15,
  };

  for (const width of [390, 1440]) {
    test(`keep every cell title's size at the default root size and scale it with the root at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 4000 });
      await stubFrontPage(page, roles.stories, roles.items, []);
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
        roles.stories.length + roles.items.length,
      );
      const grid = page.locator(".grid-scroll");
      const sizes = width < phoneGridMaxWidth ? phoneSizes : desktopSizes;
      await expect.poll(() => grid.evaluate(titleSizes)).toEqual(sizes);
      // A larger root size scales the titles with the why-line and feed
      // line, which are rem already.
      await page.addStyleTag({ content: ":root { font-size: 20px; }" });
      await expect
        .poll(() => grid.evaluate(titleSizes))
        .toEqual(
          Object.fromEntries(
            Object.entries(sizes).map(([title, px]) => [title, px * 1.25]),
          ),
        );
    });
  }

  // A text-only cell's corner shows only a time-left marker, so its title
  // keeps a gutter only beside one. Checked just below and at the grid's
  // phone edge, where the narrowest desktop cells are, in Unread and All.
  const expiring = { published_ts: "2026-08-30T00:00:00Z" };
  const textCells = [
    cellOf("gutter-l", "L", noPhoto, 0.99),
    cellOf("gutter-m", "M", noPhoto, 0.98),
    cellOf("gutter-s-1", "S", noPhoto, 0.97),
    cellOf("gutter-s-2", "S", noPhoto, 0.96),
    cellOf("gutter-s-read", "S", noPhoto, 0.95, { read: true }),
    cellOf("gutter-s-3", "S", noPhoto, 0.94),
    cellOf("gutter-m-expiring", "M", noPhoto, 0.93, expiring),
    cellOf("gutter-s-expiring", "S", noPhoto, 0.92, expiring),
  ];
  const textStory = storyOf("gutter-story", "M", noPhoto, 0.91);
  // Each text-only cell's title gutter, or how the title meets the
  // time-left marker beside it.
  const gutterProblems = (grid: Element) => {
    const problems: string[] = [];
    for (const cell of grid.querySelectorAll<HTMLElement>(
      ".grid-row > .grid-cell.text-cell",
    )) {
      const id = cell.dataset.storyId ?? cell.dataset.itemId;
      const width = Math.round(cell.getBoundingClientRect().width);
      const title = cell.querySelector<HTMLElement>(".cell-copy h2");
      if (!title) {
        problems.push(`${id}: no title`);
        continue;
      }
      const marker = cell.querySelector(
        ".cell-corner .has-expiry .expiry-pill",
      );
      const gutter = getComputedStyle(title).paddingRight;
      if (!marker) {
        if (gutter !== "0px")
          problems.push(`${id}: ${gutter} title gutter in a ${width}px cell`);
      } else if (
        window.rectsOverlap(
          marker.getBoundingClientRect(),
          title.getBoundingClientRect(),
          1,
        )
      )
        problems.push(`${id}: title meets its time-left marker`);
    }
    return problems;
  };

  for (const width of [phoneGridMaxWidth - 1, phoneGridMaxWidth]) {
    for (const unread of [true, false]) {
      test(`give text-only titles a gutter only beside a time-left marker on a ${width}px grid in ${unread ? "Unread" : "All"}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 2400 });
        await stubFrontPage(page, [textStory], textCells, []);
        await page.goto("/");
        const grid = page.locator(".grid-scroll");
        await expect(
          page.locator(".grid-row > .grid-cell").first(),
        ).toBeVisible();
        // The grid is the viewport less any scrollbar.
        const scrollbar = await gridScrollbar(page);
        await resizeGrid(page, width + scrollbar, 2400);
        await expect(grid).toHaveAttribute("data-layout-width", String(width));
        if (!unread) {
          // Below the compact header's edge, Unread is in the filter sheet.
          if (width + scrollbar < compactHeaderMaxWidth) {
            await page.locator(".filter-button").click();
            await page
              .getByRole("switch", { name: "Unread only", exact: true })
              .uncheck();
            await page.getByRole("button", { name: "Close filter" }).click();
          } else {
            await page
              .getByRole("switch", { name: "Unread", exact: true })
              .uncheck();
          }
          await expect(page.locator(".all-items-cell").first()).toBeVisible();
        }
        await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
          textCells.length + 1 - (unread ? 1 : 0),
        );
        await expect(page.locator(".expiry-pill")).toHaveCount(2);
        await page.evaluate(() => document.fonts.ready);
        await expect.poll(() => grid.evaluate(gutterProblems)).toEqual([]);
      });
    }
  }

  // Worst-case titles: one unbreakable word, and right-to-left script.
  const unbreakable = `Unbreakable${"x".repeat(160)}`;
  const arabic = "عنوان طويل باللغة العربية عن أخبار اليوم والتغييرات القادمة";
  const worstStory = (id: string, size: "M" | "L", media: object) => {
    const story = storyOf(id, size, media, 0.99);
    story.items[0].title = unbreakable;
    story.items[1].title = unbreakable;
    return story;
  };
  const worst = {
    stories: [
      worstStory("worst-story-l", "L", photo),
      worstStory("worst-story-text-l", "L", noPhoto),
      worstStory("worst-story-m", "M", photo),
      {
        ...storyOf("worst-story-arabic", "L", noPhoto, 0.98),
        items: storyOf("worst-story-arabic", "L", noPhoto, 0.98).items.map(
          (member, index) => ({
            ...member,
            title: index ? "تقرير آخر من مصدر مختلف حول الموضوع نفسه" : arabic,
          }),
        ),
      },
    ],
    items: [
      cellOf("worst-photo-l", "L", photo, 0.9, { title: unbreakable }),
      cellOf("worst-photo-m", "M", photo, 0.89, { title: unbreakable }),
      cellOf("worst-text-m", "M", noPhoto, 0.88, { title: unbreakable }),
      cellOf("worst-text-s", "S", noPhoto, 0.87, { title: unbreakable }),
      cellOf("worst-arabic", "M", noPhoto, 0.86, { title: arabic }),
    ],
  };
  // Each title that overflows its box or its cell sideways, or that sets
  // right-to-left script left to right. A one-line Headline strip ends in
  // an ellipsis instead of wrapping.
  const worstTitleProblems = (grid: Element) => {
    const problems: string[] = [];
    for (const title of grid.querySelectorAll<HTMLElement>(
      ".grid-row > .grid-cell :is(.cell-copy h2, .story-lead h2, .story-headline .story-related-title)",
    )) {
      const cell = title.closest<HTMLElement>(".grid-cell");
      if (!cell) continue;
      const id = `${cell.dataset.storyId ?? cell.dataset.itemId} ${title.className || title.tagName}`;
      const style = getComputedStyle(title);
      const ellipsis =
        style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis";
      if (title.scrollWidth > title.clientWidth + 1 && !ellipsis)
        problems.push(
          `${id}: ${title.scrollWidth}px of title in a ${title.clientWidth}px box`,
        );
      const box = cell.getBoundingClientRect();
      const r = title.getBoundingClientRect();
      if (r.left < box.left - 1 || r.right > box.right + 1)
        problems.push(`${id}: title runs out of the cell`);
      if (/[؀-ۿ]/.test(title.textContent ?? "") && style.direction !== "rtl")
        problems.push(`${id}: Arabic title set ${style.direction}`);
    }
    return problems;
  };

  for (const width of [320, 1440]) {
    test(`keep unbreakable and right-to-left titles inside their cells at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 4000 });
      await stubFrontPage(page, worst.stories, worst.items, []);
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
        worst.stories.length + worst.items.length,
      );
      await expect(page.locator(".story-headline").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect
        .poll(() => page.locator(".grid-scroll").evaluate(worstTitleProblems))
        .toEqual([]);
    });
  }

  // On a phone the feed name sits inside the Open area, where a slightly low
  // tap would change the Scope, so Scope by Feed is in the long-press sheet.
  test.describe("on a touch phone", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("show a cell's feed name as plain text and Scope by Feed from the long-press sheet", async ({
      page,
    }) => {
      await page.setViewportSize({
        width: phoneViewportMaxWidth - 1,
        height: 2400,
      });
      const stories = [
        storyOf("scope-story-l", "L", photo, 0.99),
        storyOf("scope-story-m", "M", photo, 0.97),
      ];
      const items = [
        cellOf("scope-photo", "M", photo, 0.98),
        cellOf("scope-text", "S", noPhoto, 0.96),
      ];
      await stubFrontPage(page, stories, items, []);
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
        stories.length + items.length,
      );
      for (const id of ["scope-photo", "scope-text"])
        await expect(
          page.locator(`[data-item-id="${id}"] .cell-meta`),
        ).toContainText("The Atlantic");
      await expect(
        page.locator('[data-story-id="scope-story-m"] .cell-meta'),
      ).toContainText("The Atlantic");
      await expect(page.locator(".cell-feed-filter")).toHaveCount(0);

      const scoped = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return (
          url.pathname === "/api/items" &&
          url.searchParams.get("feed") === "atlantic"
        );
      });
      await page
        .locator('[data-item-id="scope-photo"]')
        .dispatchEvent("pointerdown", {
          pointerType: "touch",
          clientX: 40,
          clientY: 40,
        });
      const sheet = page.getByRole("dialog", {
        name: "Actions for scope-photo",
      });
      await expect(sheet).toBeVisible();
      await sheet
        .getByRole("button", { name: "Show only The Atlantic", exact: true })
        .click();
      await scoped;
      await expect(sheet).toBeHidden();
    });
  });
});

test.describe("grid thumbnail budget", () => {
  test.use({ viewport: { width: 1470, height: 833 }, deviceScaleFactor: 2 });

  test("Retina grid selects a small variant while the reader keeps the large image", async ({
    page,
  }) => {
    const requests: string[] = [];
    await page.route("**/thumbnail-budget/**", async (route) => {
      requests.push(route.request().url());
      const width = route.request().url().includes("small") ? 768 : 1280;
      await route.fulfill({
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width / 2}"><rect width="100%" height="100%" fill="teal"/></svg>`,
      });
    });
    const photo = {
      ...item("thumbnail-budget", "feed", "Thumbnail budget", 0.9, "L"),
      media_url: "/thumbnail-budget/large.svg",
      media_w: 1280,
      media_h: 640,
      media_variants: [
        { url: "/thumbnail-budget/small.svg", width: 768, height: 384 },
        { url: "/thumbnail-budget/large.svg", width: 1280, height: 640 },
      ],
    };
    await stubFrontPage(page, [], [photo], []);
    await page.goto("/");
    const image = page.locator('[data-item-id="thumbnail-budget"] img').first();
    await expect
      .poll(() =>
        image.evaluate((node) => (node as HTMLImageElement).currentSrc),
      )
      .toContain("/thumbnail-budget/small.svg");
    await expect(page.locator(".grid-scroll img[srcset]")).toHaveCount(0);
    expect(requests.some((url) => url.endsWith("/large.svg"))).toBe(false);
    await page.locator('[data-item-id="thumbnail-budget"] .cell-main').click();
    const lead = page.locator(".reader .article-lead");
    await expect
      .poll(() =>
        lead.evaluate((node) => (node as HTMLImageElement).currentSrc),
      )
      .toContain("/thumbnail-budget/large.svg");
  });
});

// Controls over a photo sit on media tokens in both themes, as DESIGN's image
// cell and the Dark Frame Rule say; a text-only cell's follow the page (#98).
for (const theme of ["dark", "light", "system"] as const) {
  const light = theme !== "dark";
  const media = {
    rest: "rgba(6, 7, 9, 0.72)",
    secondary: "rgb(199, 204, 211)",
    selected: "rgb(42, 45, 49)",
    hover: "rgb(31, 33, 36)",
    primary: "rgb(244, 242, 238)",
    kept: "rgb(232, 230, 225)",
  };
  const pageTheme = light
    ? {
        rest: "rgb(244, 241, 234)",
        secondary: "rgb(61, 67, 75)",
        selected: "rgb(224, 220, 210)",
        hover: "rgb(224, 220, 210)",
        primary: "rgb(20, 22, 26)",
        kept: "rgb(74, 67, 57)",
      }
    : media;
  const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
  const fixtures = [
    { ...item("boosted", "one", "Boosted item", 0.9, "M"), signal: 1 },
    { ...item("buried", "one", "Buried image", 0.8, "L"), signal: -1 },
    { ...item("buried-text", "one", "Buried text", 0.7, "M"), signal: -1 },
    {
      ...item("kept", "one", "Kept boosted item", 0.6, "M"),
      signal: 1,
      hearted: true,
    },
    {
      ...item("kept-photo", "one", "Kept photo", 0.5, "S"),
      ...photo,
      signal: 1,
      hearted: true,
    },
    {
      ...item("kept-text", "one", "Kept text", 0.4, "S"),
      signal: 1,
      hearted: true,
    },
  ];
  const palette = (fixture: (typeof fixtures)[number]) =>
    "media_url" in fixture ? media : pageTheme;
  const open = async (page: Page) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.addInitScript(
      (theme) => localStorage.setItem("sema:theme", theme),
      theme,
    );
    await stubFrontPage(page, [], fixtures, []);
    for (const fixture of fixtures) {
      await page.route(`**/api/items/${fixture.item_id}`, (route) =>
        route.fulfill({ json: fixture }),
      );
    }
    await page.goto("/");
  };

  test(`feedback controls follow the ${theme} theme`, async ({ page }) => {
    await open(page);
    for (const fixture of fixtures) {
      const { rest, secondary, selected, hover, primary, kept } =
        palette(fixture);
      const cell = page.locator(`[data-item-id="${fixture.item_id}"]`);
      await expect(cell).toBeVisible();
      const actions = await cell
        .locator(".signal-actions button")
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute("data-action") ?? ""),
        );
      if (fixture.hearted && !actions.includes("keep")) {
        // A cell without the Keep action shows its Kept marker instead.
        await expect(cell.locator(".kept-marker")).toBeVisible();
        await expect(cell.locator(".kept-marker")).toHaveCSS("color", kept);
      }
      await cell.hover();
      if (actions.includes("more")) {
        const more = cell.locator('button[data-action="more"]');
        await expect(more).toHaveCSS("background-color", rest);
        await expect(more.locator(".icon")).toHaveCSS("color", secondary);
      }
      if ("media_url" in fixture && fixture.size !== "S") {
        const peek = cell.locator(".peek-pill > span");
        await expect(peek).toHaveCSS(
          "background-color",
          "rgba(23, 24, 26, 0.72)",
        );
        await expect(peek).toHaveCSS("color", primary);
        // The glyph takes the pill's media ink, not the page's icon colour,
        // at rest and under the pointer (#182).
        const glyph = peek.locator(".icon");
        await expect(glyph).toHaveCSS("color", primary);
        await cell.locator(".peek-pill").hover();
        await expect(glyph).toHaveCSS("color", primary);
      }
      if ("media_url" in fixture && fixture.signal === -1) {
        // DESIGN's Bury holds over a photo in both themes (#182).
        const image = cell.locator(":scope > img");
        await expect(image).toHaveCSS("filter", "saturate(0)");
        await expect(image).toHaveCSS("opacity", "0.62");
      }
      for (const action of actions) {
        const button = cell.locator(`button[data-action="${action}"]`);
        await button.hover();
        const pressed = (await button.getAttribute("aria-pressed")) === "true";
        const disabled = await button.isDisabled();
        const background = disabled
          ? rest
          : pressed
            ? action === "boost"
              ? "rgb(214, 242, 75)"
              : selected
            : hover;
        const foreground = disabled
          ? secondary
          : pressed && action === "boost"
            ? "rgb(18, 22, 10)"
            : primary;
        await expect(button).toHaveCSS("background-color", background);
        await expect(button).toHaveCSS("color", foreground);
        await expect(button.locator(".icon")).toHaveCSS("color", foreground);
        if (disabled) await expect(button).toHaveCSS("opacity", "0.4");
      }
    }
    await page.screenshot({ path: `/tmp/sema-feedback-theme-${theme}.png` });
  });

  // Split from the cells' test so neither nears its timeout under load.
  test(`Signal chips and the reader's actions follow the ${theme} theme`, async ({
    page,
  }) => {
    await open(page);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const [id, action, onCell] of [
        ["boosted", "boost", pageTheme],
        ["buried", "bury", media],
      ] as const) {
        const [background, foreground] =
          action === "boost"
            ? ["rgb(214, 242, 75)", "rgb(18, 22, 10)"]
            : [onCell.selected, onCell.primary];
        const cell = page.locator(`[data-item-id="${id}"]`);
        if (width === 390) {
          const chip = cell.locator(".signal-mobile-chip");
          await expect(chip).toBeVisible();
          await expect(chip).toHaveCSS("background-color", background);
          await expect(chip.locator(".icon")).toHaveCSS("color", foreground);
        }
        // The reader is page surface, whichever cell opened it.
        const [readerBackground, readerForeground] =
          action === "boost"
            ? [background, foreground]
            : [pageTheme.selected, pageTheme.primary];
        await cell.locator(".cell-main").click();
        const button = page.locator(
          `.reader [data-action="${action}"]:visible`,
        );
        await expect(button).toHaveCSS("background-color", readerBackground);
        await expect(button.locator(".icon")).toHaveCSS(
          "color",
          readerForeground,
        );
        await button.hover();
        await expect(button).toHaveCSS("background-color", readerBackground);
        await expect(button.locator(".icon")).toHaveCSS(
          "color",
          readerForeground,
        );
        await page.keyboard.press("Escape");
      }
    }
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`time-left markers replace ages and stay on hover in ${theme}`, async ({
    page,
  }) => {
    // L, whose corner keeps the full marker at any width: a narrow desktop
    // M cell uses the compact one (#95).
    const near = {
      ...item("near", "feed", "Near deadline", 0.7, "L"),
      media_url: undefined,
      published_ts: "2026-09-04T18:00:00Z",
    };
    const lead = {
      ...near,
      item_id: "lead",
      title: "Story deadline",
      size: "L",
    };
    await stubFrontPage(
      page,
      [
        {
          story_id: "deadline",
          source_count: 2,
          order_key: 0.99,
          size: "L",
          items: [lead, { ...near, item_id: "related" }],
        },
      ],
      [near, { ...near, item_id: "kept", hearted: true }],
      [],
    );
    await page.clock.install({ time: new Date("2026-09-10T23:00:00Z") });
    await page.addInitScript(
      (value) => localStorage.setItem("sema:theme", value),
      theme,
    );
    await page.goto("/");
    const cell = page.locator('[data-item-id="near"]');
    await expect(cell.locator(".expiry-pill")).toHaveText("19h left");
    await expect(cell.locator(".expiry-pill")).toBeVisible();
    await expect(cell.locator(".expiry-pill")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await expect(
      page.locator('[data-story-id="deadline"] .expiry-pill'),
    ).toHaveAttribute("aria-hidden", "true");
    await expect(cell.locator(".cell-corner .cell-age")).toHaveCount(0);
    await cell.hover();
    await expect(cell.locator(".expiry-pill")).toHaveCSS("opacity", "1");
    await expect(
      page.locator('[data-story-id="deadline"] .expiry-pill'),
    ).toHaveText("19h left");
    await expect(
      page.locator('[data-item-id="kept"] .expiry-pill'),
    ).toHaveCount(0);
    await expect(
      cell.getByRole("button", { name: /Open Near deadline.*19 hours left/ }),
    ).toBeVisible();
    await page.clock.fastForward(14 * 60 * 60 * 1000);
    await expect(cell.locator(".expiry-pill")).toHaveText("5h left");
    await page.clock.fastForward(6 * 60 * 60 * 1000);
    await expect(cell.locator(".expiry-pill")).toHaveText("goes now");
    await expect(cell.locator(".expiry-pill")).toHaveClass(/imminent/);
  });
}

test("withheld stories do not drain pages and the reader pauses grid pagination", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const entries = (start: number) =>
    Array.from({ length: 30 }, (_, index) => ({
      ...item(
        `page-${start + index}`,
        "feed",
        `Article ${start + index}`,
        0.9 - (start + index) / 1000,
        "M",
      ),
      read: false,
    }));
  const stories = [
    {
      story_id: "lead",
      source_count: 2,
      order_key: 1,
      size: "L",
      items: [
        { ...item("lead", "feed", "Reader lead", 1, "L"), read: true },
        { ...item("related", "other", "Related", 1, "S"), read: true },
      ],
    },
    {
      story_id: "low",
      source_count: 2,
      order_key: 0.01,
      size: "L",
      items: [
        item("low", "feed", "Waiting story", 0.01, "L"),
        item("low-related", "other", "Waiting coverage", 0.01, "S"),
      ],
    },
  ];
  await stubFrontPage(page, stories, entries(0), [], [], {
    nextCursor: "page-1",
  });
  let pages = 0;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/items?**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has("cursor")) return route.fallback();
    const number = ++pages;
    if (number === 1) await gate;
    return route.fulfill({
      json: { items: entries(number * 30), next_cursor: `page-${number + 1}` },
    });
  });
  await page.goto("/");
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  await expect(
    page.getByRole("radio", { name: "All", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  const grid = page.locator(".grid-scroll");
  await expect(page.locator('[data-story-id="lead"]')).toBeVisible();
  await grid.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => pages).toBe(1);
  await grid.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  release();
  await expect(page.locator(".page-loader")).toHaveCount(0);
  // biome-ignore lint/plugin: predates the no-sleep check; proves a request was not sent.
  await page.waitForTimeout(300);
  expect(pages).toBe(1);
  await page.locator('[data-story-id="lead"] .story-lead').click();
  await expect(page.locator(".reader h1")).toHaveText("Reader lead");
  await page.setViewportSize({ width: 860, height: 1200 });
  await grid.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  // biome-ignore lint/plugin: predates the no-sleep check; proves a request was not sent.
  await page.waitForTimeout(300);
  expect(pages).toBe(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCount(0);
  await grid.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => pages).toBeGreaterThan(1);
});

for (const width of [390, 1280]) {
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    test(`Space reveals already loaded images at ${width}px (${reducedMotion})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion });
      await page.addInitScript(() => {
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = async function () {
          await decode.call(this);
          this.setAttribute("data-decoded-source", this.currentSrc);
        };
      });
      await stubFrontPage(
        page,
        [],
        Array.from({ length: 60 }, (_, index) => ({
          ...item(`lookahead-${index}`, "images", `Image ${index}`, 0.5, "L"),
          media_url: `/sema-mark.svg?image=${index}`,
        })),
        [],
      );
      await page.goto("/");
      const grid = page.locator(".grid-scroll");
      await page.locator(".cell-main").first().focus();
      const target = await nextPageTop(grid);
      expect(target).toBeGreaterThan(0);
      // Wait for the actual offscreen image elements to finish their existing
      // load/decode path, then snapshot readiness BEFORE pressing Space.
      const readyImages = () =>
        grid.locator(".grid-row img").evaluateAll((nodes) =>
          nodes
            .filter(
              (node): node is HTMLImageElement =>
                node instanceof HTMLImageElement,
            )
            .filter(
              (image) =>
                image.complete &&
                image.naturalWidth > 0 &&
                image.getAttribute("data-decoded-source") === image.currentSrc,
            )
            .map((image) => image.currentSrc),
        );
      await expect
        .poll(async () => {
          const ready = await readyImages();
          const nextImages = await grid.evaluate((element, top) => {
            const bounds = element.getBoundingClientRect();
            return Array.from(
              element.querySelectorAll<HTMLImageElement>(".grid-row img"),
            )
              .filter((image) => {
                const rect = image.getBoundingClientRect();
                const y = rect.top - bounds.top + element.scrollTop;
                return y < top + element.clientHeight && y + rect.height > top;
              })
              .map((image) => image.currentSrc);
          }, target);
          return (
            nextImages.length > 0 &&
            nextImages.every((src) => ready.includes(src))
          );
        })
        .toBe(true);
      const readyBefore = await readyImages();
      const visibleBefore = await grid.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return Array.from(
          element.querySelectorAll<HTMLImageElement>(".grid-row img"),
        )
          .filter((image) => image.getBoundingClientRect().top < bounds.bottom)
          .map((image) => image.currentSrc);
      });
      await page.keyboard.press("Space");
      await expect
        .poll(() => grid.evaluate((element) => element.scrollTop))
        .toBe(target);
      const newlyVisible = await grid.evaluate((element, previous) => {
        const bounds = element.getBoundingClientRect();
        return Array.from(
          element.querySelectorAll<HTMLImageElement>(".grid-row img"),
        )
          .filter((image) => {
            const rect = image.getBoundingClientRect();
            return (
              rect.top < bounds.bottom &&
              rect.bottom > bounds.top &&
              !previous.includes(image.currentSrc)
            );
          })
          .map((image) => ({
            src: image.currentSrc,
            complete: image.complete,
            width: image.naturalWidth,
          }));
      }, visibleBefore);
      expect(newlyVisible.length).toBeGreaterThan(0);
      for (const image of newlyVisible) {
        expect(readyBefore).toContain(image.src);
        expect(image.complete).toBe(true);
        expect(image.width).toBeGreaterThan(0);
      }
    });
  }
}

test.describe("cell states", () => {
  // Signal markers and actions fade; measure them where they settle.
  test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));
  const long = "with a title long enough to wrap across more than one line";
  const noPhoto = {
    media_url: undefined,
    media_w: undefined,
    media_h: undefined,
  };
  const story = (
    id: string,
    order: number,
    lead: Record<string, unknown> = {},
  ) => ({
    story_id: id,
    source_count: 2,
    order_key: order,
    size: "L",
    items: [
      {
        ...item(`${id}-lead`, "lead", `Story ${id} ${long}`, order, "L"),
        ...lead,
      },
      item(`${id}-member`, "member", `Member of ${id}`, 0.5, "M"),
    ],
  });

  for (const width of [320, 1440]) {
    test(`hold the why-line only while a Signal shows at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 2400 });
      await stubFrontPage(
        page,
        [
          story("story-plain", 0.99),
          story("story-boosted", 0.98, { signal: 1 }),
        ],
        [
          item("photo-plain", "a", `Photo ${long}`, 0.97, "L"),
          {
            ...item("photo-boosted", "a", `Boosted ${long}`, 0.96, "L"),
            signal: 1,
          },
          { ...item("text-plain", "a", `Text ${long}`, 0.95, "L"), ...noPhoto },
          {
            ...item("text-boosted", "a", `Boosted text ${long}`, 0.94, "L"),
            ...noPhoto,
            signal: 1,
          },
        ],
        [],
      );
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(6);
      await page.evaluate(() => document.fonts.ready);
      await expect
        .poll(() =>
          page.locator(".grid-row > .grid-cell").evaluateAll((cells) => {
            const problems: string[] = [];
            for (const cell of cells as HTMLElement[]) {
              const id = cell.dataset.storyId ?? cell.dataset.itemId ?? "";
              const copy = cell.querySelector(".story-lead, .cell-copy");
              const meta = cell.querySelector(".story-meta, .cell-meta");
              if (!copy || !meta) {
                problems.push(`${id}: missing copy`);
                continue;
              }
              const c = copy.getBoundingClientRect();
              const m = meta.getBoundingClientRect();
              const why = [...cell.querySelectorAll(".why-hint")]
                .map((hint) => hint.getBoundingClientRect())
                .find((r) => r.height > 0);
              if (id.includes("boosted")) {
                if (!why) problems.push(`${id}: no why-line`);
                else if (why.top < m.bottom - 1 || why.bottom > c.bottom + 1)
                  problems.push(`${id}: why-line is not under the feed line`);
              } else {
                if (why) problems.push(`${id}: why-line without a Signal`);
                if (c.bottom - m.bottom > 16)
                  problems.push(
                    `${id}: ${Math.round(c.bottom - m.bottom)}px under the feed line`,
                  );
              }
            }
            return problems;
          }),
        )
        .toEqual([]);
    });
  }

  // A Signal line takes its full form where it fits and its short one where
  // it doesn't, never an ellipsis: phone two-up cells read "More like this
  // fr…" and a desktop Story "More like this Story's Lead from tomo…" (#181).
  // The phone edge is checked just below and at it.
  for (const width of [
    320,
    390,
    phoneViewportMaxWidth - 1,
    phoneViewportMaxWidth,
    1280,
  ]) {
    test(`fit every Signal line whole at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 3000 });
      const photo = {
        media_url: "/sema-mark.svg",
        media_w: 320,
        media_h: 180,
      };
      const signals = [
        ["boosted", 1],
        ["buried", -1],
      ] as const;
      const items = (["L", "M"] as const).flatMap((size, s) =>
        signals.flatMap(([state, signal], v) =>
          [
            ["photo", photo],
            ["text", noPhoto],
          ].map(([kind, media], k) => ({
            ...item(
              `${kind}-${size}-${state}`,
              "a",
              `${kind} ${size} ${state}`,
              0.9 - (s * 4 + v * 2 + k) / 100,
              size,
            ),
            ...(media as object),
            signal,
          })),
        ),
      );
      const stories = (["L", "M"] as const).flatMap((size, s) =>
        signals.map(([state, signal], v) => ({
          ...story(`story-${size}-${state}`, 0.99 - (s * 2 + v) / 100, {
            signal,
          }),
          size,
        })),
      );
      await stubFrontPage(page, stories, items, []);
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
        items.length + stories.length,
      );
      await page.evaluate(() => document.fonts.ready);
      const forms = {
        "1": ["More like this from tomorrow", "More like this"],
        "-1": ["Fewer like this · undo", "Fewer · undo"],
        "1 story": [
          "More like this Story's Lead from tomorrow",
          "More like this",
        ],
        "-1 story": ["Fewer like this Story's Lead · undo", "Fewer · undo"],
      };
      await expect
        .poll(() =>
          page.locator(".grid-row > .grid-cell").evaluateAll((cells, forms) => {
            const problems: string[] = [];
            for (const cell of cells as HTMLElement[]) {
              const id = cell.dataset.storyId ?? cell.dataset.itemId;
              const line = cell.querySelector<HTMLElement>(".signal-why");
              if (!line || line.getBoundingClientRect().width < 1) {
                problems.push(`${id}: no Signal line`);
                continue;
              }
              const width = Math.round(cell.getBoundingClientRect().width);
              for (const part of [
                line.parentElement,
                line,
                ...line.querySelectorAll(".signal-why-text"),
              ] as HTMLElement[])
                if (part.scrollWidth > part.clientWidth)
                  problems.push(
                    `${id}: ${part.className} is cut, ${part.clientWidth}px of ${part.scrollWidth}px in a ${width}px cell`,
                  );
              const key = `${cell.dataset.signal}${cell.dataset.storyId ? " story" : ""}`;
              const text = line.innerText.trim().split(/\s+/).join(" ");
              const expected = forms[key as keyof typeof forms];
              if (!expected?.includes(text))
                problems.push(
                  `${id}: reads "${text}", not ${JSON.stringify(expected)}, in a ${width}px cell`,
                );
            }
            return problems;
          }, forms),
        )
        .toEqual([]);
    });
  }

  // The Reason (GLOSSARY) used to float over the top band, covering the
  // corner, Keep, More and the title (#181). It takes the feed line's place
  // instead, under hover and the Cursor, on M and L cells only, whole or not
  // at all.
  const reasonCells = (() => {
    const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
    const harbour = { title: "Harbour" };
    return [
      {
        ...item("reason-photo-L", "a", `photo L ${long}`, 0.99, "L"),
        why: { ...harbour, image: true },
      },
      {
        ...item("reason-photo-M", "a", `photo M ${long}`, 0.98, "M"),
        ...photo,
        why: harbour,
      },
      {
        ...item("reason-text-M", "a", `text M ${long}`, 0.97, "M"),
        ...noPhoto,
        why: { feed_title: "Feed a" },
      },
      {
        ...item("plain-text-M-boosted", "a", `boosted ${long}`, 0.96, "M"),
        ...noPhoto,
        signal: 1,
        why: harbour,
      },
      {
        ...item("plain-text-L-uncut", "a", `uncut ${long}`, 0.95, "L"),
        ...noPhoto,
        why: { title: `A Reason ${"far ".repeat(80)}too long for any line` },
      },
      ...[1, 2, 3, 4].map((n) => ({
        ...item(
          `plain-photo-S-${n}`,
          "a",
          `photo S ${long}`,
          0.9 - n / 100,
          "S",
        ),
        ...photo,
        why: harbour,
      })),
    ];
  })();
  const reasonText: Record<string, string> = {
    "reason-photo-L": "Looks like a photo you Boosted: Harbour",
    "reason-photo-M": "Because you Boosted: Harbour",
    "reason-text-M": "You often Boost Feed a",
  };
  // What a cell's feed line shows: its Reason, or its feed name.
  const feedLineShows = (cell: Locator) =>
    cell.evaluate((cell) => {
      const shown = (el: Element | null) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return (
          r.width >= 1 &&
          style.visibility !== "hidden" &&
          style.display !== "none" &&
          Number(style.opacity) > 0.05
        );
      };
      const reason = cell.querySelector<HTMLElement>(".cell-reason");
      if (shown(reason)) return reason?.innerText ?? "";
      return shown(cell.querySelector(".cell-meta > .cell-feed"))
        ? "feed name"
        : "nothing";
    });
  // At 1280px, where a text M cell's Reason covered its time-left marker,
  // Keep, More and its title. The band test carries a Reason at every width.
  test("show the Reason in place of the feed line under hover and the Cursor", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 2400 });
    await stubFrontPage(page, [], reasonCells, []);
    await page.goto("/");
    const cells = page.locator(".grid-row > .grid-cell");
    await expect(cells).toHaveCount(reasonCells.length);
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(1, 1);
    const ids = reasonCells.map((c) => c.item_id);
    const cell = (id: string) =>
      page.locator(`.grid-row > [data-item-id="${id}"]`);
    for (const id of ids)
      await expect.poll(() => feedLineShows(cell(id))).toBe("feed name");
    await page.addStyleTag({
      content: "*, *::before, *::after { transition: none !important; }",
    });
    const grid = page.locator(".grid-scroll");
    for (const id of ids) {
      const title = await cell(id).locator(".cell-copy h2").boundingBox();
      if (!title) throw new Error(`${id} has no title`);
      await page.mouse.move(title.x + title.width / 2, title.y + 2);
      await expect
        .poll(() => feedLineShows(cell(id)))
        .toBe(reasonText[id] ?? "feed name");
      await expect
        .poll(() => grid.evaluate(topBandProblems, { id, state: "hover" }))
        .toEqual([]);
    }
    await startKeyboardCursor(page);
    for (const id of ids) {
      await putKeyboardCursorOn(cell(id));
      await expect
        .poll(() => feedLineShows(cell(id)))
        .toBe(reasonText[id] ?? "feed name");
      await expect
        .poll(() => grid.evaluate(topBandProblems, { id, state: "cursor" }))
        .toEqual([]);
    }
  });

  // The Reason took the feed line's pointer events with its place, so a
  // mouse, which must hover the cell to reach the feed name, could never
  // Scope by Feed from an Item with a Reason: the click opened the Item
  // (#181, #97). Pointing at the feed name brings the feed line back.
  test("bring the feed name back under the pointer, where a click Scopes by Feed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 2400 });
    await stubFrontPage(page, [], reasonCells, []);
    await page.goto("/");
    await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
      reasonCells.length,
    );
    await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({
      content: "*, *::before, *::after { transition: none !important; }",
    });
    const grid = page.locator(".grid-scroll");
    const id = "reason-text-M";
    const cell = page.locator(`.grid-row > [data-item-id="${id}"]`);
    const title = await cell.locator(".cell-copy h2").boundingBox();
    if (!title) throw new Error(`${id} has no title`);
    await page.mouse.move(title.x + title.width / 2, title.y + 2);
    await expect.poll(() => feedLineShows(cell)).toBe("You often Boost Feed a");
    // Onto the bottom line, where the feed name sits under the Reason.
    const feed = await cell.locator(".cell-feed-filter").boundingBox();
    if (!feed) throw new Error(`${id} has no feed name`);
    await page.mouse.move(feed.x + feed.width / 2, feed.y + feed.height / 2);
    await expect.poll(() => feedLineShows(cell)).toBe("feed name");
    await expect
      .poll(() => grid.evaluate(topBandProblems, { id, state: "hover" }))
      .toEqual([]);
    const scoped = page.waitForRequest(
      (request) =>
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === "/api/me" &&
        request.postDataJSON()?.feed_pref === "a",
    );
    await page.mouse.down();
    await page.mouse.up();
    await scoped;
    await expect(openReader(page)).toHaveCount(0);
  });

  test.describe("under touch", () => {
    test.use({ hasTouch: true });
    // A touch shows no Reason on the cell: the long-press sheet opens on it.
    test("open the long-press sheet on the Reason", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 1600 });
      await stubFrontPage(page, [], reasonCells, []);
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
        reasonCells.length,
      );
      const sheet = page.getByRole("dialog", { name: /^Actions for / });
      for (const [id, first] of [
        ["reason-photo-M", "Because you Boosted: Harbour"],
        ["plain-photo-S-1", "Because you Boosted: Harbour"],
        ["plain-text-M-boosted", "boosted"],
      ] as const) {
        const box = await page
          .locator(`.grid-row > [data-item-id="${id}"] .cell-copy h2`)
          .boundingBox();
        if (!box) throw new Error(`${id} has no title`);
        const session = await page.context().newCDPSession(page);
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: box.x + 8, y: box.y + 4 }],
        });
        await expect(sheet).toBeVisible();
        await session.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await session.detach();
        // The sheet's first line: the Reason, or the title where Sema gave
        // none, as a Signal speaks for its Item.
        await expect(sheet.locator("header > :first-child")).toContainText(
          first,
        );
        await expect(sheet.locator(".sheet-reason")).toHaveCount(
          id === "plain-text-M-boosted" ? 0 : 1,
        );
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
      }
    });
  });

  // About six days old: the corner shows a time-left marker.
  const expiring = { published_ts: "2026-08-30T00:00:00Z" };
  // Two hours left: under six, where the full marker reads "2h left".
  const imminent = { published_ts: "2026-08-29T20:00:00Z" };
  const marked = [
    { size: "L", state: "boosted", extra: { signal: 1 } },
    { size: "M", state: "buried", extra: { signal: -1 } },
    { size: "M", state: "kept", extra: { hearted: true } },
    { size: "M", state: "kept-boosted", extra: { hearted: true, signal: 1 } },
    { size: "M", state: "expiring", extra: expiring },
    // Neutral S cells fill a row, so the marked ones end in a short last
    // row whose cells keep their narrow natural width on desktop.
    { size: "S", state: "plain-1", extra: {} },
    { size: "S", state: "plain-2", extra: {} },
    { size: "S", state: "plain-3", extra: {} },
    { size: "S", state: "plain-4", extra: {} },
    { size: "S", state: "plain-5", extra: {} },
    { size: "S", state: "plain-6", extra: {} },
    { size: "S", state: "boosted", extra: { signal: 1 } },
    { size: "S", state: "kept", extra: { hearted: true } },
    { size: "S", state: "expiring", extra: expiring },
  ] as const;
  const textCells = marked.map(({ size, state, extra }, index) => ({
    ...item(
      `text-${size}-${state}`,
      "a",
      `Text ${size} ${state} ${long}`,
      0.9 - index / 100,
      size,
    ),
    ...noPhoto,
    ...extra,
  }));
  // A text M Story always holds its Source count in the band.
  const textStory = {
    story_id: "text-story",
    source_count: 2,
    order_key: 0.95,
    size: "M",
    items: [
      {
        ...item("text-story-lead", "a", `Text Story ${long}`, 0.95, "M"),
        ...noPhoto,
      },
      { ...item("text-story-member", "b", "Member", 0.5, "S"), ...noPhoto },
    ],
  };

  // Hover shows the actions over the start of a text-only title, so they sit
  // on a tray of the cell's own surface instead of over loose words (#55).
  for (const theme of ["light", "dark"] as const) {
    test(`put a text-only cell's hovered actions on a tray of its surface in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 2400 });
      await page.addInitScript(
        (theme) => localStorage.setItem("sema:theme", theme),
        theme,
      );
      const cells = [
        { size: "M", state: "plain", extra: {} },
        { size: "M", state: "buried", extra: { signal: -1 } },
        { size: "M", state: "boosted", extra: { signal: 1 } },
        { size: "S", state: "plain", extra: {} },
        { size: "M", state: "expiring", extra: expiring },
      ].map(({ size, state, extra }, index) => ({
        ...item(
          `text-${size}-${state}`,
          "a",
          `Text ${size} ${state} ${long}`,
          0.9 - index / 100,
          size as "S" | "M",
        ),
        ...noPhoto,
        ...extra,
      }));
      const stories = [textStory, story("text-l-story", 0.99, { ...noPhoto })];
      await stubFrontPage(page, stories, cells, []);
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
        cells.length + stories.length,
      );
      await page.evaluate(() => document.fonts.ready);
      const targets = [
        ...cells.map(({ item_id }) => `[data-item-id="${item_id}"]`),
        ...stories.map(({ story_id }) => `[data-story-id="${story_id}"]`),
      ];
      for (const target of targets) {
        const cell = page.locator(`.grid-row > .grid-cell${target}`);
        await cell.hover();
        await expect(cell.locator(".cell-actions button").first()).toHaveCSS(
          "opacity",
          "1",
        );
        await animationsFinished(cell, { subtree: true });
        await expect
          .poll(() =>
            cell.evaluate((cell) => {
              const tray = cell.querySelector<HTMLElement>(".cell-actions");
              if (!tray) return ["no action row"];
              const problems: string[] = [];
              const t = tray.getBoundingClientRect();
              const buttons = [...tray.querySelectorAll("button")].map((b) =>
                b.getBoundingClientRect(),
              );
              for (const b of buttons)
                if (
                  b.left < t.left ||
                  b.right > t.right ||
                  b.top < t.top ||
                  b.bottom > t.bottom
                )
                  problems.push("a button sits outside the tray");
              // The buttons keep their inset, so the tray meets the cell's edge.
              const c = cell.getBoundingClientRect();
              if (Math.abs(t.top - c.top) > 3 || Math.abs(t.left - c.left) > 3)
                problems.push(
                  `tray starts ${Math.round(t.left - c.left)},${Math.round(t.top - c.top)} into the cell`,
                );
              // Whatever is on top in each gap between buttons is the tray.
              // The row ignores the pointer, so let hit-testing see it.
              tray.style.pointerEvents = "auto";
              for (const [a, b] of buttons
                .slice(1)
                .map((b, i) => [buttons[i], b])) {
                const hit = document.elementFromPoint(
                  (a.right + b.left) / 2,
                  (a.top + a.bottom) / 2,
                );
                if (hit !== tray)
                  problems.push(
                    `a gap shows ${hit?.tagName.toLowerCase()}.${hit?.className}`,
                  );
              }
              tray.style.pointerEvents = "";
              const surface = (el: Element) =>
                getComputedStyle(el).backgroundColor;
              // The cell's surface, or the Lead shell's that paints it.
              const own = surface(cell);
              if (surface(tray) !== own)
                problems.push(`tray ${surface(tray)} on cell ${own}`);
              if (/rgba\(.*, 0\)|transparent/.test(surface(tray)))
                problems.push("tray is transparent");
              if (
                cell.matches('[data-signal="1"]') &&
                !getComputedStyle(tray).backgroundImage.includes("gradient")
              )
                problems.push("tray drops the Boost wash");
              return problems;
            }),
          )
          .toEqual([]);
      }
    });
  }

  for (const theme of ["light", "dark"] as const) {
    for (const width of [320, 1440]) {
      test(`keep text-only titles clear of Signal, Kept and time-left markers at ${width}px in ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 2400 });
        await page.addInitScript(
          (theme) => localStorage.setItem("sema:theme", theme),
          theme,
        );
        await stubFrontPage(page, [textStory], textCells, []);
        await page.goto("/");
        await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
          textCells.length + 1,
        );
        await page.evaluate(() => document.fonts.ready);
        await expect
          .poll(() => page.locator(".grid-scroll").evaluate(topBandProblems))
          .toEqual([]);
        // Hovered actions stay in the band of a marked cell.
        for (const cell of width < phoneGridMaxWidth
          ? []
          : textCells.filter(({ item_id }) => !item_id.includes("plain"))) {
          await page.locator(`[data-item-id="${cell.item_id}"]`).hover();
          await expect
            .poll(() =>
              page
                .locator(".grid-scroll")
                .evaluate(topBandProblems)
                .then((problems) =>
                  problems.filter((p) => p.startsWith(`${cell.item_id}:`)),
                ),
            )
            .toEqual([]);
        }
        // The time-left marker replaces the age on the bottom line.
        for (const size of ["M", "S"]) {
          const cell = page.locator(`[data-item-id="text-${size}-expiring"]`);
          await expect(cell.locator(".expiry-pill")).toBeVisible();
          await expect(cell.locator(".cell-meta .refined-age")).toBeHidden();
        }
        const boosted = page.locator('[data-item-id="text-L-boosted"]');
        await expect(boosted.locator(".cell-meta .refined-age")).toBeVisible();
        await expect(boosted.locator(".cell-corner .cell-age")).toBeHidden();
      });

      // A phone two-up cell is 144px at 320px, too narrow for a Signal label
      // beside the age and the Peek control, so the top-left marker alone
      // shows the Signal (#55).
      test(`keep a signalled image cell's corner to its age and unread dot at ${width}px in ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 2400 });
        await page.addInitScript(
          (theme) => localStorage.setItem("sema:theme", theme),
          theme,
        );
        const photo = {
          media_url: "/sema-mark.svg",
          media_w: 320,
          media_h: 180,
        };
        const signalled = [
          { size: "M", state: "boosted", extra: { signal: 1 } },
          { size: "M", state: "buried", extra: { signal: -1 } },
          {
            size: "M",
            state: "kept-boosted",
            extra: { hearted: true, signal: 1 },
          },
          {
            size: "M",
            state: "expiring-boosted",
            extra: { ...expiring, signal: 1 },
          },
          { size: "S", state: "plain-1", extra: {} },
          { size: "S", state: "plain-2", extra: {} },
          { size: "S", state: "plain-3", extra: {} },
          { size: "S", state: "plain-4", extra: {} },
          { size: "S", state: "plain-5", extra: {} },
          { size: "S", state: "plain-6", extra: {} },
          { size: "S", state: "boosted", extra: { signal: 1 } },
          { size: "S", state: "buried", extra: { signal: -1 } },
          {
            size: "S",
            state: "expiring-buried",
            extra: { ...expiring, signal: -1 },
          },
        ] as const;
        const cells = signalled.map(({ size, state, extra }, index) => ({
          ...item(
            `photo-${size}-${state}`,
            "a",
            `Photo ${size} ${state} ${long}`,
            0.9 - index / 100,
            size,
          ),
          ...photo,
          ...extra,
        }));
        await stubFrontPage(page, [], cells, []);
        await page.goto("/");
        await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
          cells.length,
        );
        await page.evaluate(() => document.fonts.ready);
        await expect
          .poll(() => page.locator(".grid-scroll").evaluate(topBandProblems))
          .toEqual([]);
        for (const { item_id, signal } of cells) {
          if (!signal) continue;
          // The marker is aria-hidden, so the Open label speaks the Signal;
          // that also shows the Signal has rendered before the corner check.
          await expect(
            page.locator(`[data-item-id="${item_id}"] .cell-main`),
          ).toHaveAccessibleName(signal === 1 ? /, boosted\b/ : /, buried\b/);
          await expect(
            page.locator(`[data-item-id="${item_id}"] .cell-corner`),
          ).not.toContainText(/boosted|buried/);
        }
        // A Signal leaves the corner as a neutral cell's: the age (or the
        // time-left marker) and, where the context shows one, the unread dot.
        await expect
          .poll(() =>
            page.locator(".grid-scroll").evaluate((grid) => {
              const dot = (id: string) => {
                const el = grid.querySelector<HTMLElement>(
                  `[data-item-id="${id}"] .cell-corner .unread-dot`,
                );
                return !!el && el.checkVisibility({ visibilityProperty: true });
              };
              const neutral = dot("photo-S-plain-1");
              return [
                ...grid.querySelectorAll<HTMLElement>(
                  '.grid-cell:is([data-signal="1"], [data-signal="-1"])',
                ),
              ]
                .map((cell) => cell.dataset.itemId ?? "")
                .filter((id) => !id.includes("expiring") && dot(id) !== neutral)
                .map(
                  (id) => `${id}: unread dot ${neutral ? "hidden" : "shown"}`,
                );
            }),
          )
          .toEqual([]);
      });

      test(`keep a Story's Source count clear of its Lead's actions at ${width}px in ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 2400 });
        await page.addInitScript(
          (theme) => localStorage.setItem("sema:theme", theme),
          theme,
        );
        const stories = [
          story("story-boosted", 0.99, { signal: 1 }),
          story("story-buried", 0.98, { signal: -1 }),
          story("story-kept", 0.97, { hearted: true }),
          story("story-kept-boosted", 0.96, { hearted: true, signal: 1 }),
          story("story-text", 0.95, { ...noPhoto, signal: 1 }),
        ];
        await stubFrontPage(page, stories, [], []);
        await page.goto("/");
        await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
          stories.length,
        );
        await page.evaluate(() => document.fonts.ready);
        await expect
          .poll(() => page.locator(".grid-scroll").evaluate(topBandProblems))
          .toEqual([]);
        // A Story's Signal is its Lead's, spoken in the Lead's Open label.
        for (const { story_id, items } of stories) {
          const signal = items[0].signal;
          const lead = page.locator(
            `.grid-row > .grid-cell[data-story-id="${story_id}"] .story-lead, .grid-row > .grid-cell[data-story-id="${story_id}"] .cell-main`,
          );
          await expect(lead).toHaveAccessibleName(
            signal === 1
              ? /, boosted\b/
              : signal === -1
                ? /, buried\b/
                : /^(?!.*, (boosted|buried)\b)/,
          );
        }
        if (width < phoneGridMaxWidth) return;
        for (const { story_id } of stories) {
          await page
            .locator(`.grid-row > .grid-cell[data-story-id="${story_id}"]`)
            .hover();
          await expect
            .poll(() =>
              page
                .locator(".grid-scroll")
                .evaluate(topBandProblems)
                .then((problems) =>
                  problems.filter((p) => p.startsWith(`${story_id}:`)),
                ),
            )
            .toEqual([]);
        }
      });
    }
  }

  // Every cell type in every top-band state, so new chrome is measured
  // against all of them rather than the states its own test thought of: #48
  // and #54 each shipped a collision in a state no test held (#55).
  const bandStates = {
    // A neutral Front Page Item carries a Reason, which hover and the Cursor
    // show in place of its feed line on M and L cells (#181).
    plain: { why: { title: "Harbour lights at dusk" } },
    boosted: { signal: 1 },
    buried: { signal: -1 },
    kept: { hearted: true, signal: 1 },
    expiring: expiring,
    "expiring-boosted": { ...expiring, signal: 1 },
    "expiring-buried": { ...expiring, signal: -1 },
    "expiring-kept": { ...expiring, hearted: true, signal: 1 },
    // Under six hours the compact marker stays as short as above it, beside
    // a Signal marker (#95).
    "imminent-boosted": { ...imminent, signal: 1 },
    "imminent-buried": { ...imminent, signal: -1 },
  } as const;
  const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
  // Its Play sits on the photo, so it is checked against the copy too (#95).
  const video = { ...photo, media_type: "video", video_id: "dQw4w9WgXcQ" };
  const videoStates = new Set(["plain", "boosted", "kept", "imminent-boosted"]);
  const bandMatrix = {
    items: Object.entries(bandStates).flatMap(([state, extra], index) =>
      (["L", "M", "S"] as const).flatMap((size, s) =>
        [
          ["photo", photo],
          ["text", noPhoto],
          ...(videoStates.has(state) ? [["video", video]] : []),
        ].map(([kind, media], k) => ({
          ...item(
            `${kind}-${size}-${state}`,
            "a",
            `${kind} ${size} ${state} ${long}`,
            0.9 - (index * 6 + s * 2 + k) / 100,
            size,
          ),
          ...(media as object),
          ...extra,
        })),
      ),
    ),
    stories: Object.entries(bandStates)
      .filter(([state]) => !state.startsWith("expiring-"))
      .flatMap(([state, extra], index) =>
        (["L", "M"] as const).flatMap((size, s) =>
          [
            ["photo", {}],
            ["text", noPhoto],
          ].map(([kind, media], k) => ({
            ...story(`story-${kind}-${size}-${state}`, 0.99 - index / 100, {
              ...(media as object),
              ...extra,
            }),
            size,
            order_key: 0.99 - (index * 4 + s * 2 + k) / 100,
          })),
        ),
      ),
    // A Story's Lead has no Play, so the Stories grid carries video Items.
    storyVideos: (["L", "M", "S"] as const).map((size, s) => ({
      ...item(
        `video-${size}-beside-stories`,
        "a",
        `video ${size} ${long}`,
        0.5 - s / 100,
        size,
      ),
      ...video,
    })),
    // Kept twelve days ago, so the corner reads "kept 12d".
    archive: (["L", "M", "S"] as const).flatMap((size, s) =>
      [
        ["photo", photo],
        ["text", noPhoto],
        ["video", video],
      ].flatMap(([kind, media], k) =>
        [1, 2].map((copy) => ({
          ...item(
            `archive-${kind}-${size}-${copy}`,
            "a",
            `archive ${kind} ${size} ${long}`,
            0.9 - (s * 6 + k * 2 + copy) / 100,
            size,
          ),
          ...(media as object),
          hearted: true,
          hearted_ts: "2026-08-24T18:00:00Z",
          archived: true,
          read: true,
          has_body: true,
        })),
      ),
    ),
  };
  // A live Kept Item is always Boosted, so on a phone one Kept chip in the
  // Signal slot speaks both rather than two markers stacking into the title
  // (#84).
  test("show a phone Kept cell's Signal as one Kept chip", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 4000 });
    const kept = { hearted: true, signal: 1 };
    const items = [
      { ...item("photo-L-kept", "a", `Kept ${long}`, 0.9, "L"), ...kept },
      {
        ...item("photo-L-boosted", "a", `Boosted ${long}`, 0.89, "L"),
        signal: 1,
      },
      {
        ...item("photo-M-kept", "a", `Kept ${long}`, 0.88, "M"),
        ...photo,
        ...kept,
      },
      { ...item("text-M-kept", "a", `Kept ${long}`, 0.87, "M"), ...kept },
      {
        ...item("photo-S-kept", "a", `Kept ${long}`, 0.86, "S"),
        ...photo,
        ...kept,
      },
      { ...item("text-S-kept", "a", `Kept ${long}`, 0.85, "S"), ...kept },
    ];
    const stories = [
      story("story-photo-L-kept", 0.99, kept),
      story("story-text-L-kept", 0.98, { ...noPhoto, ...kept }),
      { ...story("story-photo-M-kept", 0.97, kept), size: "M" },
      {
        ...story("story-text-M-kept", 0.96, { ...noPhoto, ...kept }),
        size: "M",
      },
    ];
    await stubFrontPage(page, stories, items, []);
    await page.goto("/");
    await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
      stories.length + items.length,
    );
    for (const id of [
      ...items.map((i) => i.item_id),
      ...stories.map((s) => s.story_id),
    ]) {
      const cell = page.locator(
        `.grid-row > .grid-cell:is([data-item-id="${id}"], [data-story-id="${id}"])`,
      );
      const chip = cell.locator(".signal-mobile-chip");
      await expect(chip).toBeVisible();
      if (id.endsWith("-boosted")) {
        await expect(chip).toHaveAttribute("data-action", "boost");
        continue;
      }
      await expect(chip).toHaveAttribute("data-action", "keep");
      await expect(chip.locator(".icon")).toBeVisible();
      await expect(cell.locator(".kept-marker")).toBeHidden();
    }
  });

  // An M Story's band would hold one more control than an M Item's, which
  // a phone two-up or narrow desktop cell has no room for, so its Source
  // count ends the feed line instead; L Stories keep it at the top left (#84,
  // #87).
  for (const width of [320, 660, 960, 1440]) {
    test(`put an M Story's Source count on its feed line at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 3000 });
      const longFeed = {
        feed_title: "A feed whose name is far too long for a two-up cell",
        signal: 1,
      };
      const stories = [
        story("story-photo-L", 0.99, longFeed),
        { ...story("story-photo-M", 0.98, longFeed), size: "M" },
        {
          ...story("story-text-M", 0.97, { ...noPhoto, ...longFeed }),
          size: "M",
        },
      ];
      await stubFrontPage(page, stories, [], []);
      await page.goto("/");
      await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(3);
      await page.evaluate(() => document.fonts.ready);
      for (const { story_id, size } of stories) {
        const cell = page.locator(
          `.grid-row > .grid-cell[data-story-id="${story_id}"]`,
        );
        const count = cell.getByRole("img", { name: "2 sources" });
        await expect(count).toHaveCount(1);
        await expect(count).toBeVisible();
        const onFeedLine = size === "M";
        await expect(
          cell.locator(".story-badges .story-source-count"),
        ).toBeVisible({ visible: !onFeedLine });
        if (!onFeedLine) continue;
        await expect(count).toHaveText("2");
        await expect
          .poll(() =>
            cell.evaluate((c) => {
              const meta = c.querySelector(".cell-meta");
              const feed = meta?.querySelector(".cell-feed");
              const count = meta?.querySelector('[role="img"]');
              if (!meta || !feed || !count) return "missing feed line parts";
              const m = meta.getBoundingClientRect();
              const f = feed.getBoundingClientRect();
              const n = count.getBoundingClientRect();
              const box = c.getBoundingClientRect();
              const problems: string[] = [];
              if (n.left < f.right - 1) problems.push("count before feed name");
              if (n.top < m.top - 1 || n.bottom > m.bottom + 1)
                problems.push("count off the feed line");
              if (n.right > box.right - 1) problems.push("count runs out");
              if (count.scrollWidth > count.clientWidth)
                problems.push("count clipped");
              if (feed.scrollWidth <= feed.clientWidth)
                problems.push("feed name not shortened");
              const type = (el: Element) => {
                const style = getComputedStyle(el);
                return `${style.fontSize} ${style.fontFamily}`;
              };
              if (type(count) !== type(feed))
                problems.push(`count in ${type(count)}, not ${type(feed)}`);
              return problems.join(", ");
            }),
          )
          .toBe("");
      }
    });
  }

  // A phone M Story is a two-up cell, so its corner follows an M Item's (#84).
  test("give a phone M Story an M Item's compact time-left marker", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 3000 });
    const stories = [{ ...story("story-M", 0.99, expiring), size: "M" }];
    const items = [
      { ...item("item-M", "a", `M ${long}`, 0.98, "M"), ...photo, ...expiring },
      { ...item("item-L", "a", `L ${long}`, 0.97, "L"), ...expiring },
    ];
    await stubFrontPage(page, stories, items, []);
    await page.goto("/");
    await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(3);
    const corner = (selector: string) =>
      page.locator(`.grid-row > .grid-cell${selector} .cell-corner`);
    const storyCorner = corner('[data-story-id="story-M"]');
    const itemPill = corner('[data-item-id="item-M"]').locator(".expiry-pill");
    const fullPill = corner('[data-item-id="item-L"]').locator(".expiry-pill");
    // Six hours are left at the stubbed clock.
    await expect(fullPill).toHaveText("6h left");
    await expect(itemPill).toHaveText("6h");
    await expect(storyCorner.locator(".expiry-pill")).toHaveText("6h");
    await expect(storyCorner.locator(".unread-dot")).toHaveCount(0);
  });

  // A phone grid is one narrower than 724px, and its CSS follows the grid
  // rather than the viewport, so the rows' gutters switch with the layout
  // (#85). The grid's width is the viewport less any scrollbar.
  for (const [gridWidth, phone, gutter] of [
    [723, true, 12],
    [724, false, 16],
  ] as const) {
    test(`sets rows ${gutter}px from each side of a ${gridWidth}px grid`, async ({
      page,
    }) => {
      await stubFrontPage(
        page,
        [],
        [item("edge-m", "m", "A medium Item", 0.9, "M")],
        [],
      );
      await page.setViewportSize({ width: 900, height: 900 });
      await page.goto("/");
      const grid = page.locator(".grid-scroll");
      const scrollbar = await gridScrollbar(page);
      await resizeGrid(page, gridWidth + scrollbar, 900);
      await expect(grid).toHaveAttribute(
        "data-layout-width",
        String(gridWidth),
      );
      await expect(grid).toHaveClass(
        phone ? /mobile-refined-grid/ : /^(?!.*mobile-refined-grid)/,
      );
      await expect
        .poll(() =>
          page
            .locator(".grid-row")
            .first()
            .evaluate((row) => {
              const scroller = row.closest(".grid-scroll") as HTMLElement;
              const box = row.getBoundingClientRect();
              const edge = scroller.getBoundingClientRect();
              return [
                box.left - edge.left,
                edge.left + scroller.clientWidth - box.right,
              ];
            }),
        )
        .toEqual([gutter, gutter]);
    });
  }

  // A photo whose band can't hold the full action row moves its feedback
  // into More, but the pressed Boost or Bury stays in the row as the cell's
  // top-left marker (#96); a Kept cell keeps its pressed Keep beside it, with
  // no Kept marker of its own (#93). On a 724px grid an L and three M share a
  // row, leaving each M's band short of the full row (#179).
  test("keep a narrow desktop image cell's pressed Signal as its marker", async ({
    page,
  }) => {
    await page.setViewportSize({ width: phoneGridMaxWidth, height: 2400 });
    const narrow = [
      { size: "L", state: "plain", extra: {} },
      { size: "M", state: "boosted", extra: { signal: 1 } },
      { size: "M", state: "buried", extra: { signal: -1 } },
      { size: "M", state: "kept", extra: { hearted: true, signal: 1 } },
      { size: "S", state: "plain-1", extra: {} },
      { size: "S", state: "plain-2", extra: {} },
      { size: "S", state: "plain-3", extra: {} },
      { size: "S", state: "plain-4", extra: {} },
      { size: "S", state: "boosted", extra: { signal: 1 } },
      { size: "S", state: "buried", extra: { signal: -1 } },
    ] as const;
    const cells = narrow.map(({ size, state, extra }, index) => ({
      ...item(
        `photo-${size}-${state}`,
        "a",
        `Photo ${size} ${state} ${long}`,
        0.9 - index / 100,
        size,
      ),
      ...photo,
      ...extra,
    }));
    await stubFrontPage(page, [], cells, []);
    await page.goto("/");
    await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
      cells.length,
    );
    // The grid is the viewport less any scrollbar.
    const scrollbar = await gridScrollbar(page);
    await resizeGrid(page, phoneGridMaxWidth + scrollbar, 2400);
    await expect(page.locator(".grid-scroll")).toHaveAttribute(
      "data-layout-width",
      String(phoneGridMaxWidth),
    );
    await page.evaluate(() => document.fonts.ready);
    // At rest: the pointer is over the header, not a cell.
    await page.mouse.move(1, 1);
    // An S cell's band here can't hold its full row either, Boost, Bury and
    // More (#179), so its pressed Signal is its compact row's marker too.
    const signalled = cells.filter(({ signal }) => signal !== 0);
    // Every signalled cell at once, so a failure names each one it misses.
    await expect
      .poll(() =>
        page.locator(".grid-scroll").evaluate(
          (grid, markers) =>
            Object.entries(markers).flatMap(([id, pressed]) => {
              const action = pressed[0];
              const cell = grid.querySelector<HTMLElement>(
                `.grid-row > [data-item-id="${id}"]`,
              );
              const photo = cell?.querySelector(":scope > img");
              if (!cell || !photo) return [`${id}: no photo`];
              const problems: string[] = [];
              const row = [
                ...cell.querySelectorAll<HTMLElement>(".signal-actions button"),
              ].map((b) => b.dataset.action);
              // The pressed Signal first, then a pressed Keep, then More; the
              // rest are in More.
              if (row.join(" ") !== `${pressed.join(" ")} more`)
                problems.push(`${id}: row is [${row.join(", ")}]`);
              for (const each of pressed) {
                const shown = cell.querySelector(
                  `.signal-actions [data-action="${each}"][aria-pressed="true"]`,
                );
                if (!shown) problems.push(`${id}: no pressed ${each}`);
                else if (getComputedStyle(shown).opacity !== "1")
                  problems.push(`${id}: ${each} hidden at rest`);
              }
              const marker = cell.querySelector(
                `.signal-actions [data-action="${action}"][aria-pressed="true"]`,
              );
              if (!marker) return problems;
              // One Keep: no Kept marker stacks beside the pressed Keep.
              const kept = cell.querySelector(".kept-marker");
              if (kept && getComputedStyle(kept).display !== "none")
                problems.push(`${id}: a second Kept marker shows`);
              // At the top left, where a wider cell's marker sits, or where
              // the corner leaves its line no room, on the line under it.
              const b = marker.getBoundingClientRect();
              const c = cell.getBoundingClientRect();
              const corner = cell
                .querySelector(".cell-corner")
                ?.getBoundingClientRect();
              if (
                b.left - c.left > 12 ||
                (b.top - c.top > 12 && (!corner || b.top < corner.bottom))
              )
                problems.push(`${id}: ${action} is not at the top left`);
              const more = cell.querySelector(".signal-actions .more");
              if (more && getComputedStyle(more).opacity !== "0")
                problems.push(`${id}: More shows at rest`);
              return problems;
            }),
          Object.fromEntries(
            signalled.map(({ item_id, signal, hearted }) => [
              item_id,
              [signal === 1 ? "boost" : "bury", ...(hearted ? ["keep"] : [])],
            ]),
          ),
        ),
      )
      .toEqual([]);
    await expect
      .poll(() => page.locator(".grid-scroll").evaluate(topBandProblems))
      .toEqual([]);
    for (const { item_id } of signalled) {
      await page.locator(`[data-item-id="${item_id}"]`).hover();
      await expect(
        page.locator(`[data-item-id="${item_id}"] .signal-actions .more`),
      ).toHaveCSS("opacity", "1");
      await expect
        .poll(() =>
          page
            .locator(".grid-scroll")
            .evaluate(topBandProblems)
            .then((problems) =>
              problems.filter((p) => p.startsWith(`${item_id}:`)),
            ),
        )
        .toEqual([]);
    }
  });

  // A time-left marker no longer pushes the action row a fixed 36px down: the
  // row follows its measured band, so the Boost markers in one row line up
  // whether or not the cell is near expiry (#179).
  test("line up a 1280px row's Boost markers beside time-left markers", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 2400 });
    const cells = [
      { ...item("photo-L", "a", `Photo L ${long}`, 0.9, "L"), signal: 1 },
      ...[
        ["fresh", {}],
        ["expiring", expiring],
        ["imminent", imminent],
      ].map(([state, extra], index) => ({
        ...item(
          `photo-M-${state}`,
          "a",
          `Photo M ${long}`,
          0.8 - index / 100,
          "M",
        ),
        ...photo,
        ...(extra as object),
        signal: 1,
      })),
    ];
    await stubFrontPage(page, [], cells, []);
    await page.goto("/");
    await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
      cells.length,
    );
    await expect(page.locator(".expiry-pill")).toHaveCount(2);
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(1, 1);
    // One entry: every cell at one top (one row), each Boost at one offset.
    await expect
      .poll(() =>
        page.locator(".grid-row > .grid-cell").evaluateAll((all) => [
          ...new Set(
            all.map((cell) => {
              const marker = cell
                .querySelector('.signal-actions .boost[aria-pressed="true"]')
                ?.getBoundingClientRect();
              const box = cell.getBoundingClientRect();
              return `cell at ${Math.round(box.top)}, Boost ${marker ? `${Math.round(marker.top - box.top)}px down` : "missing"}`;
            }),
          ),
        ]),
      )
      .toEqual([expect.stringMatching(/^cell at \d+, Boost \d+px down$/)]);
  });

  // A Lead Image that fails to load leaves the dark media surface under the
  // title scrim, not the browser's broken-image glyph, and the row the
  // layout already set keeps its height (#96).
  for (const width of [320, 1440]) {
    test(`fall back to the media surface when a Lead Image fails at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 2400 });
      // Light, where only the fallback can make the media surface dark.
      await page.addInitScript(() =>
        localStorage.setItem("sema:theme", "light"),
      );
      const lead = { media_url: "/lead-image.svg", media_w: 320, media_h: 180 };
      const items = [
        { ...item("item-L", "a", `Photo L ${long}`, 0.9, "L"), ...lead },
        { ...item("item-M", "a", `Photo M ${long}`, 0.89, "M"), ...lead },
        // Bury lays its own surface on the cell.
        {
          ...item("item-M-buried", "a", `Buried M ${long}`, 0.88, "M"),
          ...lead,
          signal: -1,
        },
        { ...item("item-S", "a", `Photo S ${long}`, 0.86, "S"), ...photo },
      ];
      const stories = [
        story("story-L", 0.99, lead),
        { ...story("story-M", 0.98, lead), size: "M" },
      ];
      const failing = [
        '[data-item-id="item-L"]',
        '[data-item-id="item-M"]',
        '[data-item-id="item-M-buried"]',
        '[data-story-id="story-L"]',
        '[data-story-id="story-M"]',
      ];
      let loads = true;
      await page.route("**/lead-image.svg", (route) =>
        loads
          ? route.fulfill({
              contentType: "image/svg+xml",
              body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#888"/></svg>',
            })
          : route.fulfill({ status: 404 }),
      );
      await stubFrontPage(page, stories, items, []);
      // Each cell's height with its Lead Image loaded is the one to keep.
      const heights = async () => {
        await page.goto("/");
        await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
          items.length + stories.length,
        );
        await page.evaluate(() => document.fonts.ready);
        // The L Story's row grows once its Lead's copy is measured.
        await expect(page.locator('[data-story-id="story-L"]')).toHaveAttribute(
          "data-lead-measured",
          "",
        );
        // Wait for every Lead Image to load or fail before measuring.
        await expect
          .poll(() =>
            page
              .locator(
                failing.map((s) => `.grid-row > .grid-cell${s}`).join(", "),
              )
              .evaluateAll((cells) =>
                cells.map((cell) => {
                  const img = cell.querySelector<HTMLImageElement>(
                    ":scope > img, .story-media > img",
                  );
                  return !!img?.getAttribute("src") && img.complete;
                }),
              ),
          )
          .toEqual(failing.map(() => true));
        return page
          .locator(".grid-row > .grid-cell")
          .evaluateAll((cells) =>
            Object.fromEntries(
              cells.map((cell) => [
                (cell as HTMLElement).dataset.storyId ??
                  (cell as HTMLElement).dataset.itemId,
                Math.round(cell.getBoundingClientRect().height),
              ]),
            ),
          );
      };
      const loaded = await heights();
      loads = false;
      const failed = await heights();
      const grid = page.locator(".grid-scroll");
      // The trigger: every failing Lead Image has errored.
      await expect
        .poll(() =>
          grid.evaluate(
            (grid, failing) =>
              failing.map((selector) => {
                const img = grid
                  .querySelector(`.grid-row > .grid-cell${selector}`)
                  ?.querySelector<HTMLImageElement>(
                    ":scope > img, .story-media > img",
                  );
                return !!img && img.complete && img.naturalWidth === 0;
              }),
            failing,
          ),
        )
        .toEqual(failing.map(() => true));
      // Every cell keeps the height it had with its Lead Image.
      expect(failed).toEqual(loaded);
      // No failed img shows, and the surface it leaves is dark.
      const fallbackProblems = (grid: Element) => {
        const problems: string[] = [];
        const luminance = (color: string) => {
          const [r, g, b] = (color.match(/[\d.]+/g) ?? []).map(Number);
          return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        };
        for (const img of grid.querySelectorAll<HTMLImageElement>(
          ".grid-cell img[src]",
        )) {
          if (!img.complete || img.naturalWidth > 0) continue;
          const cell = img.closest<HTMLElement>(".grid-cell");
          const id = cell?.dataset.storyId ?? cell?.dataset.itemId;
          if (
            img.checkVisibility({
              visibilityProperty: true,
              opacityProperty: true,
            })
          )
            problems.push(`${id}: shows a broken img`);
          const surface = img.parentElement;
          if (!surface) continue;
          const background = getComputedStyle(surface).backgroundColor;
          if (luminance(background) > 0.2)
            problems.push(`${id}: ${background} behind the failed img`);
        }
        return problems;
      };
      await expect.poll(() => grid.evaluate(fallbackProblems)).toEqual([]);
      // Hover lays its own surface on a cell.
      for (const selector of failing) {
        await page.locator(`.grid-row > .grid-cell${selector}`).hover();
        await expect
          .poll(() =>
            grid.evaluate(
              (grid, selector) =>
                grid
                  .querySelector(`.grid-row > .grid-cell${selector}`)
                  ?.matches(":hover") ?? false,
              selector,
            ),
          )
          .toBe(true);
        await expect.poll(() => grid.evaluate(fallbackProblems)).toEqual([]);
      }
    });
  }

  // The chrome and the grid share one phone edge (#86). With overlay
  // scrollbars, as on a phone or tablet, the grid is as wide as the viewport,
  // so the grid's layout, the phone type scale and the reader's bars switch
  // together: all phone just below the edge, all desktop at it.
  test.describe("on a touch device", () => {
    test.use({ hasTouch: true, isMobile: true });
    for (const width of [phoneViewportMaxWidth - 1, phoneViewportMaxWidth]) {
      const phone = width < phoneViewportMaxWidth;
      test(`switches the chrome and the grid together at a ${width}px viewport`, async ({
        page,
      }) => {
        await stubFrontPage(
          page,
          [],
          [item("edge-m", "m", "A medium Item", 0.9, "M")],
          [],
        );
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/");
        const grid = page.locator(".grid-scroll");
        await expect(grid).toHaveAttribute("data-layout-width", String(width));
        await expect(grid).toHaveClass(
          phone ? /mobile-refined-grid/ : /^(?!.*mobile-refined-grid)/,
        );
        await expect
          .poll(() =>
            page.evaluate(() =>
              getComputedStyle(document.documentElement)
                .getPropertyValue("--type-sm")
                .trim(),
            ),
          )
          .toBe(phone ? "1rem" : "0.9375rem");

        await page.locator('[data-item-id="edge-m"] .cell-main').click();
        await expect(openReader(page).locator(".app-header")).toHaveCSS(
          "height",
          phone ? "44px" : "56px",
        );
        const bottomBar = page.locator(".reader-bottom-actions");
        if (phone) await expect(bottomBar).toBeVisible();
        else await expect(bottomBar).toBeHidden();
      });
    }
  });

  // The band changes at the phone edge, so it is checked just below and at
  // it, measured on the viewport and on the grid (a scrollbar narrows the
  // grid, so the two differ on desktop), as well as at the narrowest phone
  // and two desktop widths: a fixed list missed the narrow desktop grid (#87).
  const bandWidths: ({ viewport: number } | { grid: number })[] = [
    { viewport: 320 },
    { viewport: phoneViewportMaxWidth - 1 },
    { viewport: phoneViewportMaxWidth },
    { grid: phoneGridMaxWidth - 1 },
    { grid: phoneGridMaxWidth },
    { viewport: 960 },
    { viewport: 1440 },
  ];
  // Hover and the keyboard Cursor show the actions and can change the corner,
  // so each cell is measured in both as well as at rest: #95's rank label
  // covered the actions only there. Themes change colours, not the band's
  // geometry, so those passes run in one theme.
  const bandPasses = [
    { pass: "at rest", theme: "light" },
    { pass: "at rest", theme: "dark" },
    { pass: "under hover", theme: "dark" },
    { pass: "under the Cursor", theme: "dark" },
  ] as const;
  // A hover or Cursor pass reads each cell in turn, about a quarter second
  // each, so a kind's cells are split across tests to keep each well inside
  // its timeout.
  const bandParts = { items: 5, stories: 2, archive: 1 } as const;
  for (const { pass, theme } of bandPasses) {
    for (const width of bandWidths) {
      const at =
        "grid" in width
          ? `on a ${width.grid}px grid`
          : `at ${width.viewport}px`;
      for (const kind of ["items", "stories", "archive"] as const) {
        const parts = pass === "at rest" ? 1 : bandParts[kind];
        for (let part = 0; part < parts; part++) {
          const of = parts > 1 ? ` (part ${part + 1} of ${parts})` : "";
          test(`keep every top-band state of ${kind} clear of copy ${pass} ${at} in ${theme}${of}`, async ({
            page,
          }) => {
            const viewport = "grid" in width ? width.grid : width.viewport;
            await page.setViewportSize({ width: viewport, height: 9000 });
            await page.addInitScript(
              (theme) => localStorage.setItem("sema:theme", theme),
              theme,
            );
            const stories = kind === "stories" ? bandMatrix.stories : [];
            const items =
              kind === "items"
                ? bandMatrix.items
                : kind === "stories"
                  ? bandMatrix.storyVideos
                  : [item("live", "a", "Live", 0.9, "L")];
            const cells =
              kind === "archive"
                ? bandMatrix.archive.length
                : stories.length + items.length;
            await stubFrontPage(page, stories, items, []);
            if (kind === "archive")
              await page.route("**/api/archive?*", (route) =>
                route.fulfill({
                  json: { items: bandMatrix.archive, next_cursor: "" },
                }),
              );
            await page.goto("/");
            const grid = page.locator(".grid-scroll");
            if (kind === "archive") {
              await expect(page.locator('[data-item-id="live"]')).toBeVisible();
              await page.keyboard.press("Shift+A");
              await expect(
                page.locator(
                  `[data-item-id="${bandMatrix.archive[0].item_id}"]`,
                ),
              ).toBeVisible();
            }
            if ("grid" in width) {
              // The grid is the viewport less any scrollbar.
              const scrollbar = await gridScrollbar(page);
              await resizeGrid(page, width.grid + scrollbar, 9000);
              await expect(grid).toHaveAttribute(
                "data-layout-width",
                String(width.grid),
              );
            }
            await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
              cells,
            );
            await page.evaluate(() => document.fonts.ready);
            await expect
              .poll(() =>
                grid
                  .evaluate(topBandProblems)
                  .then((problems) => problems.sort()),
              )
              .toEqual([]);
            if (pass === "at rest") return;
            // The band's transitions are opacity fades, so with them off each
            // read is the settled state rather than a fade's first frame,
            // where a control under 5% opacity doesn't count as shown.
            await page.addStyleTag({
              content:
                "*, *::before, *::after { transition: none !important; }",
            });
            // The rows hold still from here, so each cell's title, which
            // hover moves to, is read once.
            const targets = await grid.evaluate((g) =>
              [
                ...g.querySelectorAll<HTMLElement>(".grid-row > .grid-cell"),
              ].map((cell) => {
                const t = cell
                  .querySelector(".story-lead h2, .cell-copy h2")
                  ?.getBoundingClientRect();
                return {
                  id: cell.dataset.storyId ?? cell.dataset.itemId ?? "",
                  title: t && { x: t.left + t.width / 2, y: t.top + 2 },
                };
              }),
            );
            expect(targets).toHaveLength(cells);
            const state = pass === "under hover" ? "hover" : "cursor";
            if (state === "cursor") await startKeyboardCursor(page);
            for (const { id, title } of targets.filter(
              (_, index) => index % parts === part,
            )) {
              if (state === "hover") {
                if (!title) throw new Error(`${id} has no title`);
                await page.mouse.move(title.x, title.y);
              } else
                await putKeyboardCursorOn(
                  page.locator(
                    `.grid-row > .grid-cell:is([data-story-id="${id}"], [data-item-id="${id}"]:not([data-story-id]))`,
                  ),
                );
              await expect
                .poll(() => grid.evaluate(topBandProblems, { id, state }))
                .toEqual([]);
            }
          });
        }
      }
    }
  }

  // Narrow desktop cells that a 260px photo rule and a time-left text rule
  // both missed, at 724–739px: the compact row follows the measured band on
  // every cell type (#179). The Front Page runs in All, whose unread dot
  // widens the corner; the Archive's M photo has lost its Lead Image.
  const portrait = { ...photo, media_w: 180, media_h: 320 };
  const narrowBand = {
    items: [
      item("narrow-photo-L", "a", `photo L ${long}`, 0.9, "L"),
      {
        ...item("narrow-photo-M-buried", "a", `buried ${long}`, 0.89, "M"),
        ...portrait,
        signal: -1,
      },
      {
        ...item("narrow-photo-M-kept", "a", `kept ${long}`, 0.88, "M"),
        ...photo,
        hearted: true,
        signal: 1,
      },
      {
        ...item("narrow-photo-M-plain", "a", `photo ${long}`, 0.87, "M"),
        ...portrait,
        why: { feed_title: "Feed a" },
      },
      ...[1, 2, 3, 4].map((n) => ({
        ...item(
          `narrow-photo-S-${n}`,
          "a",
          `photo S ${long}`,
          0.8 - n / 100,
          "S",
        ),
        ...photo,
      })),
      // Text cells last. A justified row holds Kept S text cells, with and
      // without Boost, about 116px wide at 724 and 739px, whose band holds
      // the full row but not the Kept marker that follows it (#179); then a
      // partial last row leaves each cell at its natural width, an M about
      // 114px at 724px and a Kept S 110px at 960px.
      ...(
        [
          ["text-M-1", "M", {}],
          ["text-M-3", "M", {}],
          ["text-S-kept-1-plain", "S", { hearted: true }],
          ["text-S-kept-1-boosted", "S", { hearted: true, signal: 1 }],
          ["text-S-2", "S", {}],
          ["text-M-4", "M", {}],
          ["text-M-2", "M", {}],
          ["text-S", "S", {}],
          ["text-S-kept-2-plain", "S", { hearted: true }],
          ["text-S-kept-2-boosted", "S", { hearted: true, signal: 1 }],
        ] as const
      ).map(([id, size, extra], n) => ({
        ...item(`narrow-${id}`, "a", `text ${long}`, 0.69 - n / 100, size),
        ...noPhoto,
        ...(size === "M" ? { why: { feed_title: "Feed a" } } : {}),
        ...extra,
      })),
    ],
    archive: (["photo", "failed", "text"] as const).flatMap((kind, k) =>
      (["M", "M", "S"] as const).map((size, s) => ({
        ...item(
          `narrow-archive-${kind}-${size}-${s}`,
          "a",
          `archive ${kind} ${long}`,
          0.9 - (k * 3 + s) / 100,
          size,
        ),
        ...(kind === "text"
          ? noPhoto
          : kind === "failed"
            ? { ...photo, media_url: "/missing-lead.svg" }
            : photo),
        hearted: true,
        hearted_ts: "2026-08-24T18:00:00Z",
        archived: true,
        read: true,
        has_body: true,
      })),
    ),
  };
  for (const grid of [
    phoneGridMaxWidth - 1,
    phoneGridMaxWidth,
    739,
    960,
    1280,
  ]) {
    for (const kind of ["items", "archive"] as const) {
      test(`keep narrow desktop ${kind} bands clear of copy on a ${grid}px grid`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: grid, height: 4000 });
        await page.addInitScript(() =>
          localStorage.setItem("sema:theme", "dark"),
        );
        await page.route("**/missing-lead.svg", (route) =>
          route.fulfill({ status: 404 }),
        );
        await stubFrontPage(
          page,
          [],
          kind === "items"
            ? narrowBand.items
            : [item("live", "a", "Live", 0.9, "L")],
          [],
        );
        if (kind === "archive")
          await page.route("**/api/archive?*", (route) =>
            route.fulfill({
              json: { items: narrowBand.archive, next_cursor: "" },
            }),
          );
        await page.goto("/");
        const cells = page.locator(".grid-row > .grid-cell");
        if (kind === "archive") {
          await expect(page.locator('[data-item-id="live"]')).toBeVisible();
          await page.keyboard.press("Shift+A");
          await expect(cells).toHaveCount(narrowBand.archive.length);
          await expect(page.locator(".grid-cell.media-failed")).toHaveCount(3);
        } else {
          await expect(cells.first()).toBeVisible();
          // Below the compact header's edge, Unread is in the filter sheet.
          if (grid < compactHeaderMaxWidth) {
            await page.locator(".filter-button").click();
            await page
              .getByRole("switch", { name: "Unread only", exact: true })
              .uncheck();
            await page.getByRole("button", { name: "Close filter" }).click();
          } else {
            await page
              .getByRole("switch", { name: "Unread", exact: true })
              .uncheck();
          }
          await expect(page.locator(".all-items-cell").first()).toBeVisible();
          await expect(cells).toHaveCount(narrowBand.items.length);
        }
        const scrollbar = await gridScrollbar(page);
        await resizeGrid(page, grid + scrollbar, 4000);
        const scroller = page.locator(".grid-scroll");
        await expect(scroller).toHaveAttribute(
          "data-layout-width",
          String(grid),
        );
        await page.evaluate(() => document.fonts.ready);
        await page.mouse.move(1, 1);
        await expect
          .poll(() =>
            scroller
              .evaluate(topBandProblems)
              .then((problems) => problems.sort()),
          )
          .toEqual([]);
        await page.addStyleTag({
          content: "*, *::before, *::after { transition: none !important; }",
        });
        const ids = await cells.evaluateAll((all) =>
          all.map((c) => (c as HTMLElement).dataset.itemId ?? ""),
        );
        for (const id of ids) {
          const cell = page.locator(`.grid-row > [data-item-id="${id}"]`);
          const title = await cell.locator(".cell-copy h2").evaluate((h) => {
            const t = h.getBoundingClientRect();
            return { x: t.left + t.width / 2, y: t.top + 2 };
          });
          await page.mouse.move(title.x, title.y);
          await expect
            .poll(() =>
              scroller.evaluate(topBandProblems, { id, state: "hover" }),
            )
            .toEqual([]);
        }
        await startKeyboardCursor(page);
        for (const id of ids) {
          await putKeyboardCursorOn(
            page.locator(`.grid-row > [data-item-id="${id}"]`),
          );
          await expect
            .poll(() =>
              scroller.evaluate(topBandProblems, { id, state: "cursor" }),
            )
            .toEqual([]);
        }
      });
    }
  }

  // Every Archive cell shows one Kept form at rest, the corner's marker
  // followed by its kept age: a desktop L, M or text cell showed its pressed
  // Keep at top-left instead, beside S cells and failed photos that kept the
  // corner's, and a text cell's bottom line gave the published age (#180).
  // Keep, as Unkeep, shows only in the hover and Cursor row.
  const keptForms = [
    ...bandMatrix.archive,
    ...(["L", "M", "S"] as const).flatMap((size, s) =>
      [1, 2].map((copy) => ({
        ...item(
          `archive-failed-${size}-${copy}`,
          "a",
          `archive failed ${size} ${long}`,
          0.5 - (s * 2 + copy) / 100,
          size,
        ),
        ...photo,
        media_url: "/missing-lead.svg",
        hearted: true,
        hearted_ts: "2026-08-24T18:00:00Z",
        archived: true,
        read: true,
        has_body: true,
      })),
    ),
  ];
  // A hover or Cursor pass reads each cell in turn, so its cells are split
  // across two tests to keep each well inside its timeout.
  const keptPasses = [
    { pass: "at rest", part: 0, parts: 1 },
    ...(["under hover", "under the Cursor"] as const).flatMap((pass) =>
      [0, 1].map((part) => ({ pass, part, parts: 2 })),
    ),
  ] as const;
  for (const theme of ["light", "dark"] as const) {
    for (const width of [320, 390, phoneViewportMaxWidth, 1280, 1440]) {
      for (const { pass, part, parts } of keptPasses) {
        const of = parts > 1 ? ` (part ${part + 1} of ${parts})` : "";
        test(`give every Archive cell one Kept form in the corner ${pass} at ${width}px in ${theme}${of}`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height: 9000 });
          await page.addInitScript(
            (theme) => localStorage.setItem("sema:theme", theme),
            theme,
          );
          await page.route("**/missing-lead.svg", (route) =>
            route.fulfill({ status: 404 }),
          );
          await stubFrontPage(
            page,
            [],
            [item("live", "a", "Live", 0.9, "L")],
            [],
          );
          await page.route("**/api/archive?*", (route) =>
            route.fulfill({ json: { items: keptForms, next_cursor: "" } }),
          );
          await page.goto("/");
          await expect(page.locator('[data-item-id="live"]')).toBeVisible();
          await page.keyboard.press("Shift+A");
          const cells = page.locator(".grid-row > .grid-cell");
          await expect(cells).toHaveCount(keptForms.length);
          await expect(page.locator(".grid-cell.media-failed")).toHaveCount(6);
          await page.evaluate(() => document.fonts.ready);
          await page.mouse.move(1, 1);
          const grid = page.locator(".grid-scroll");
          if (pass === "at rest") {
            await expect
              .poll(() =>
                grid
                  .evaluate(keptFormProblems)
                  .then((problems) => problems.sort()),
              )
              .toEqual([]);
            await expect
              .poll(() =>
                grid
                  .evaluate(topBandProblems)
                  .then((problems) => problems.sort()),
              )
              .toEqual([]);
            return;
          }
          // With the fades off, each read is the settled state.
          await page.addStyleTag({
            content: "*, *::before, *::after { transition: none !important; }",
          });
          const state = pass === "under hover" ? "hover" : "cursor";
          if (state === "cursor") await startKeyboardCursor(page);
          const ids = keptForms
            .map((kept) => kept.item_id)
            .filter((_, index) => index % parts === part);
          for (const id of ids) {
            const cell = page.locator(`.grid-row > [data-item-id="${id}"]`);
            if (state === "hover") {
              const title = await cell
                .locator(".cell-copy h2")
                .evaluate((h) => {
                  const t = h.getBoundingClientRect();
                  return { x: t.left + t.width / 2, y: t.top + 2 };
                });
              await page.mouse.move(title.x, title.y);
            } else await putKeyboardCursorOn(cell);
            await expect
              .poll(async () => [
                ...(await grid.evaluate(keptFormProblems, { id, state })),
                ...(await grid.evaluate(topBandProblems, { id, state })),
              ])
              .toEqual([]);
          }
        });
      }
    }
  }

  // A feed line's parts are styled by selector lists that name each part, so
  // a new part can miss one: #84's Source count came out 14px on text cells
  // and kept its colour on Buried ones (light Bury meta matches the plain
  // feed line, so only dark shows that one).
  for (const theme of ["light", "dark"] as const) {
    for (const width of [320, 1440]) {
      for (const kind of ["items", "stories"] as const) {
        test(`set every part of a ${kind} feed line in the feed name's type at ${width}px in ${theme}`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height: 9000 });
          await page.addInitScript(
            (theme) => localStorage.setItem("sema:theme", theme),
            theme,
          );
          const stories = kind === "stories" ? bandMatrix.stories : [];
          const items = kind === "items" ? bandMatrix.items : [];
          await stubFrontPage(page, stories, items, []);
          await page.goto("/");
          await expect(page.locator(".grid-row > .grid-cell")).toHaveCount(
            stories.length + items.length,
          );
          await page.evaluate(() => document.fonts.ready);
          await expect
            .poll(() => page.locator(".grid-scroll").evaluate(feedLineProblems))
            .toEqual([]);
        });
      }
    }
  }

  for (const width of [320, 1440]) {
    test(`give Archive cells the Front Page anatomy at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1600 });
      const kept = {
        hearted: true,
        archived: true,
        read: true,
        has_body: true,
      };
      await stubFrontPage(page, [], [item("live", "a", "Live", 0.9, "L")], []);
      await page.route("**/api/archive?*", (route) =>
        route.fulfill({
          json: {
            items: [
              {
                ...item("kept-photo", "a", `Kept photo ${long}`, 0.9, "L"),
                ...kept,
              },
              {
                ...item("kept-text", "a", `Kept text ${long}`, 0.8, "M"),
                ...noPhoto,
                ...kept,
              },
              // Sema stored no article for these.
              {
                ...item(
                  "bodiless-photo",
                  "a",
                  `Bodiless photo ${long}`,
                  0.7,
                  "L",
                ),
                ...kept,
                has_body: false,
              },
              {
                ...item(
                  "bodiless-text",
                  "a",
                  `Bodiless text ${long}`,
                  0.6,
                  "M",
                ),
                ...noPhoto,
                ...kept,
                has_body: false,
              },
            ],
            next_cursor: "",
          },
        }),
      );
      await page.goto("/");
      await expect(page.locator('[data-item-id="live"]')).toBeVisible();
      await page.keyboard.press("Shift+A");
      await expect(page.locator('[data-item-id="kept-photo"]')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const grid = page.locator(".grid-scroll");
      await expect
        .poll(() => grid.evaluate(singleImageCellProblems))
        .toEqual([]);
      await expect.poll(() => grid.evaluate(topBandProblems)).toEqual([]);
      // The line under the title names the feed, whatever Sema stored (#55):
      // the feed name alone over a photo, and no tag beside it on a text cell.
      const metaText = (id: string) =>
        page
          .locator(`[data-item-id="${id}"] .cell-meta`)
          .evaluate((meta) => (meta as HTMLElement).innerText.trim());
      await expect.poll(() => metaText("bodiless-photo")).toBe("Feed a");
      await expect.poll(() => metaText("bodiless-text")).toContain("Feed a");
      await expect(
        page.locator('[data-item-id="bodiless-text"] .cell-meta'),
      ).not.toContainText("text only");
    });
  }
});

// Lists where something in a cell's top band (corner labels, Signal and Kept
// markers, visible actions, the Source count, a video's Play) covers the
// cell's copy or another band item, and where copy runs out of its cell.
function feedLineProblems(grid: Element): string[] {
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  };
  const look = (el: Element) => {
    const style = getComputedStyle(el);
    return `${style.fontSize} ${style.fontFamily} ${style.color}`;
  };
  const problems: string[] = [];
  for (const cell of grid.querySelectorAll<HTMLElement>(
    ".grid-row > .grid-cell",
  )) {
    const id = cell.dataset.storyId ?? cell.dataset.itemId;
    for (const line of cell.querySelectorAll(".cell-meta, .story-meta")) {
      const feed = line.querySelector(":scope > .cell-feed");
      if (!feed || !shown(line)) continue;
      for (const part of line.children) {
        if (part === feed || part.matches(".unread-dot, .source-badge"))
          continue;
        if (shown(part) && look(part) !== look(feed))
          problems.push(
            `${id}: ${part.tagName.toLowerCase()}.${String(part.className).split(" ")[0]} in ${look(part)}, not ${look(feed)}`,
          );
      }
    }
  }
  return problems;
}

// With `only`, it checks that one cell, the Item or Story with that ID, and
// first that the cell is in the named state: hovered, or under the keyboard
// Cursor with the pointer elsewhere.
// Lists where an Archive cell departs from its one Kept form: at rest, the
// corner's Kept marker alone, with no pressed Keep; in every state, the marker
// followed by its kept age in the corner's flow, wherever the age shows, and a
// text cell's bottom line giving the kept age (#180), without "kept" only
// where the word would cut the feed name (#181).
function keptFormProblems(grid: Element, arg?: unknown): string[] {
  const only = arg as { id: string; state: "hover" | "cursor" } | undefined;
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    for (let e: Element | null = el; e; e = e.parentElement) {
      const style = getComputedStyle(e);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number(style.opacity) < 0.05
      )
        return false;
    }
    return true;
  };
  const problems: string[] = [];
  for (const cell of grid.querySelectorAll<HTMLElement>(
    ".grid-row > .grid-cell.archive-cell",
  )) {
    const id = cell.dataset.itemId ?? "";
    if (only && id !== only.id) continue;
    const report = (problem: string) => problems.push(`${id}: ${problem}`);
    const forms = [
      ...cell.querySelectorAll(
        '.kept-marker, .heart[aria-pressed="true"], .signal-mobile-chip[data-action="keep"]',
      ),
    ].filter(shown);
    const marker = cell.querySelector(".cell-corner > .kept-marker");
    if (!marker || !shown(marker)) report("hides its corner Kept marker");
    if (!only) {
      if (forms.length !== 1) report(`shows ${forms.length} Kept forms`);
      for (const form of forms)
        if (form !== marker) report(`shows ${form.className} at rest`);
    }
    const age = cell.querySelector(".cell-corner .cell-age");
    if (marker && age && shown(marker) && shown(age)) {
      const m = marker.getBoundingClientRect();
      const a = age.getBoundingClientRect();
      if (m.right > a.left + 0.5 || m.bottom <= a.top || m.top >= a.bottom)
        report("breaks the corner's flow");
      if (!/^(kept )?12d$/.test(age.textContent ?? ""))
        report(`reads "${age.textContent}" in the corner`);
    }
    if (cell.matches(".text-cell")) {
      const bottom = cell.querySelector(".cell-meta .refined-age");
      const text =
        (bottom as HTMLElement | null)?.innerText.replace(/^·\s*/, "") ?? "";
      const line = bottom?.parentElement;
      if (!bottom || !line || !shown(bottom))
        report("hides its bottom-line age");
      else if (text === "12d" && line.getAttribute("data-kept") === "age") {
        // The fitted form, only where "kept" would cut the feed name.
        line.setAttribute("data-kept", "word");
        const feed = line.querySelector(":scope > .cell-feed");
        const cut = !!feed && feed.scrollWidth > feed.clientWidth;
        line.setAttribute("data-kept", "age");
        if (!cut) report('drops "kept" from its bottom line with room for it');
      } else if (text !== "kept 12d")
        report(`reads "${text}" on its bottom line`);
    }
  }
  return problems;
}

function topBandProblems(
  grid: Element,
  // Playwright passes `undefined` as `void`, which no optional type accepts.
  arg?: unknown,
): string[] {
  const only = arg as { id: string; state: "hover" | "cursor" } | undefined;
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    for (let e: Element | null = el; e; e = e.parentElement) {
      const style = getComputedStyle(e);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number(style.opacity) < 0.05
      )
        return false;
    }
    return true;
  };
  // Rects that only share an antialiased edge don't count.
  const overlap = (a: DOMRect, b: DOMRect) => window.rectsOverlap(a, b, 1);
  // Two band controls on one line meet even with no gap between them: the
  // row's last button keeps a gap from the corner (#179).
  const meet = (a: DOMRect, b: DOMRect) =>
    a.left <= b.right &&
    b.left <= a.right &&
    a.top < b.bottom - 1 &&
    b.top < a.bottom - 1;
  // How far, so a failure tells a brushed line box from a covered title.
  const by = (a: DOMRect, b: DOMRect) =>
    `by ${Math.round(Math.min(a.right, b.right) - Math.max(a.left, b.left))}×${Math.round(Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))}px`;
  const name = (el: Element) =>
    `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}`;
  const problems: string[] = [];
  let found = false;
  for (const cell of grid.querySelectorAll<HTMLElement>(
    ".grid-row > .grid-cell",
  )) {
    const id = cell.dataset.storyId ?? cell.dataset.itemId;
    if (only && id !== only.id) continue;
    found = true;
    if (only?.state === "hover" && !cell.matches(":hover")) {
      problems.push(`${id}: not hovered`);
      continue;
    }
    if (
      only?.state === "cursor" &&
      !(
        cell.matches(".focused:not(:hover)") &&
        grid.matches(".keyboard-focus") &&
        cell.querySelector(":focus-visible")
      )
    ) {
      problems.push(`${id}: not under the keyboard Cursor`);
      continue;
    }
    const box = cell.getBoundingClientRect();
    // The cell's width, so a failure tells a nudge from a band too full for
    // its cell (#87).
    const report = (problem: string) =>
      problems.push(`${id}: ${problem} in a ${Math.round(box.width)}px cell`);
    const band = [
      ...cell.querySelectorAll(
        ".cell-corner :is(.unread-dot, .cell-age, .cell-rank, .expiry-pill), .cell-actions button, .signal-mobile-chip, .kept-marker, .story-source-count, .peek-pill > span, .video-play",
      ),
    ].filter(shown);
    // The corner keeps its time-left marker under hover and the Cursor, as it
    // keeps the age: a band too narrow for the full row moves the actions
    // into More instead (#93).
    const pill = cell.querySelector(".cell-corner .expiry-pill");
    if (pill && !shown(pill)) report("hides its time-left marker");
    // A Boost or Bury, and a Keep, show in every state: a narrow desktop
    // photo keeps both pressed beside More (#93, #96). On a phone the Kept
    // chip speaks a Kept cell's Boost.
    const signal = Number(cell.dataset.signal);
    if (
      signal &&
      !band.some((b) =>
        b.matches(
          signal === 1
            ? '.boost[aria-pressed="true"], .signal-mobile-chip:is([data-action="boost"], [data-action="keep"])'
            : '.bury[aria-pressed="true"], .signal-mobile-chip[data-action="bury"]',
        ),
      )
    )
      report(`hides its ${signal === 1 ? "Boost" : "Bury"}`);
    const keep =
      '.heart[aria-pressed="true"], .kept-marker, .signal-mobile-chip[data-action="keep"]';
    if (cell.querySelector(keep) && !band.some((b) => b.matches(keep)))
      report("hides its Keep");
    const copy = [
      ...cell.querySelectorAll(
        ":is(.cell-copy, .story-lead) :is(h2, p), .cell-meta, .story-meta, .why-hint, .cell-reason",
      ),
    ].filter(shown);
    // The Reason takes the feed line's place on an M or L cell, whole or not
    // at all (#181).
    const reason = cell.querySelector(".cell-reason");
    if (reason && shown(reason)) {
      if (cell.matches(".size-s")) report("shows a Reason on an S cell");
      if (reason.scrollWidth > reason.clientWidth)
        report(
          `cuts its Reason, ${reason.clientWidth}px of ${reason.scrollWidth}px`,
        );
      const feed = cell.querySelector(".cell-meta > .cell-feed");
      if (feed && shown(feed)) report("shows its Reason over its feed name");
    }
    // A desktop text-only cell's shown actions sit on a tray of the cell's
    // own surface, which covers the title's start by design (#55).
    const onTray = (b: Element) => {
      const row = b.closest(".cell-actions");
      return (
        !!row &&
        !/rgba\(.*, 0\)|transparent/.test(getComputedStyle(row).backgroundColor)
      );
    };
    for (const b of band)
      for (const c of copy)
        if (
          overlap(b.getBoundingClientRect(), c.getBoundingClientRect()) &&
          !(c.matches("h2") && onTray(b))
        )
          report(
            `${name(b)} covers ${name(c)} ${by(b.getBoundingClientRect(), c.getBoundingClientRect())}`,
          );
    band.forEach((a, index) => {
      for (const b of band.slice(index + 1))
        if (
          !a.contains(b) &&
          !b.contains(a) &&
          meet(a.getBoundingClientRect(), b.getBoundingClientRect())
        )
          report(
            `${name(a)} meets ${name(b)} ${by(a.getBoundingClientRect(), b.getBoundingClientRect())}`,
          );
    });
    // Past the row's first button, each control keeps the row's gap before
    // the band's end, the corner or the cell's far inset, which mirrors the
    // row's own: the Kept marker that follows an S text cell's full row
    // too (`bandFit`, #179).
    const row = cell.querySelector(".signal-actions");
    const lead = row?.firstElementChild?.getBoundingClientRect();
    if (row && lead && lead.width >= 1) {
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      const far = box.right - (lead.left - box.left);
      const ends = band.filter((b) =>
        b.matches(".cell-corner *, .peek-pill > span, .video-play"),
      );
      for (const b of band) {
        const trails =
          (b.parentElement === row && b !== row.firstElementChild) ||
          (b.parentElement === cell && b.matches(".kept-marker"));
        if (!trails) continue;
        const r = b.getBoundingClientRect();
        if (r.right + gap > far + 0.5)
          report(
            `${name(b)} keeps ${Math.round(far - r.right)}px, not ${gap}px, before the cell's inset`,
          );
        for (const e of ends) {
          const c = e.getBoundingClientRect();
          if (c.left < r.left || c.top >= r.bottom - 1 || r.top >= c.bottom - 1)
            continue;
          if (r.right + gap > c.left + 0.5)
            report(
              `${name(b)} keeps ${Math.round(c.left - r.right)}px, not ${gap}px, before ${name(e)}`,
            );
        }
      }
    }
    for (const b of band) {
      const r = b.getBoundingClientRect();
      const out = Math.max(box.left - r.left, r.right - box.right);
      if (out > 1)
        report(`${name(b)} runs out of the cell by ${Math.round(out)}px`);
    }
    for (const c of copy) {
      const r = c.getBoundingClientRect();
      const out = Math.max(r.bottom - box.bottom, box.top - r.top);
      if (out > 1)
        report(`${name(c)} runs out of the cell by ${Math.round(out)}px`);
    }
  }
  if (only && !found) problems.push(`${only.id}: no such cell`);
  return problems;
}
