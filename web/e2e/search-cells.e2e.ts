import { phoneViewportMaxWidth } from "../src/viewport";
import { textContrast } from "./contrast";
import {
  answerPhoto,
  expectPhotosFailed,
  expectPhotosLoaded,
  expectSameGeometry,
  photoURL,
} from "./failed-photo";
import { presses } from "./focus";
import { stubGridAPI } from "./grid-header";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";
import { longPress } from "./touch";

// Result and Similar cells follow the grid-cell contract apart from their
// size (#147 D3), and say why they are there in words rather than ≈NN, a
// score that is the higher of two scales that can't be compared (D4, D5;
// #150).

const feeds = [
  {
    feed_id: "review",
    title: "Review",
    url: "https://example.com/feed",
    connector: "rss",
    tags: [],
  },
];

const long =
  "with a title long enough to wrap onto a second and a third line of the cell";

const item = (id: string, title: string, extra: object = {}) => ({
  item_id: id,
  feed_id: "review",
  feed_title: "Review",
  connector: "rss",
  url: `https://example.com/${id}`,
  title,
  summary: `Summary of ${title}`,
  summary_source: "feed",
  published_ts: "2026-09-07T21:00:00Z",
  fetched_ts: "2026-09-07T21:00:00Z",
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
  ...extra,
});

const photo = { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 };
const video = { ...photo, media_type: "video", video_id: "dQw4w9WgXcQ" };
const keptReddit = {
  connector: "reddit",
  feed_title: "r/photography",
  post_type: "link",
  external_url: "https://example.org/story",
  // Kept, so Boosted: an Archive result still shows no Signal.
  signal: 1,
  hearted: true,
  hearted_ts: "2026-09-01T00:00:00Z",
  ...photo,
};
const states = {
  plain: {},
  read: { read: true },
  boosted: { signal: 1 },
  buried: { signal: -1 },
  kept: { hearted: true, signal: 1, hearted_ts: "2026-09-02T00:00:00Z" },
} as const;
const kinds = { image: photo, text: {}, video } as const;

/** Every kind in every state, `prefix`ed, with `extra` by its index. */
const matrix = (
  prefix: string,
  extra: (index: number) => object,
  of: Record<string, object> = kinds,
) =>
  Object.entries(of).flatMap(([kind, media], k) =>
    Object.entries(states).map(([state, patch], s) =>
      item(`${prefix}-${kind}-${state}`, `${kind} ${state} ${long}`, {
        ...media,
        ...patch,
        ...extra(k * 5 + s),
      }),
    ),
  );

const query = "topic";
const excerpt =
  "…a summary that holds the Topic word, long enough to run onto a second line of the cell, and the topic again…";
const sources = ["text", "image", "both"] as const;
const near = (index: number) => ({ match_source: sources[index % 3] });

type Fixture = ReturnType<typeof item>;
/** What Search and Similar answer with. */
interface Answers {
  search: {
    matches: { window: Fixture[]; archive: Fixture[] };
    related: { window: Fixture[]; archive: Fixture[] };
    semantic_available: boolean;
  };
  similar: Fixture[];
  /** Another answer for a later query, by the request's URL. */
  searchAgain?(url: URL): Answers["search"] | undefined;
  /** The grid's Items under Search, one of them unless given. */
  grid?: Fixture[];
}

const searchResponse = {
  matches: {
    window: [
      ...matrix("match", (index) => (index % 2 ? { excerpt } : {})),
      // A right-to-left feed name printed "5 · مجلة الجبال h".
      item("match-rtl", "A right-to-left feed name", {
        feed_title: "مجلة الجبال",
      }),
    ],
    // A lone Kept Reddit result, whose title clipped at the top at 724px
    // under the 212px cap on a one-Item section.
    archive: [item("kept-reddit", `Kept Reddit ${long}`, keptReddit)],
  },
  related: { window: matrix("near", near), archive: [] },
  semantic_available: true,
};

const similarItems = [
  ...matrix("similar", near),
  item("similar-reddit", `Kept Reddit ${long}`, {
    ...keptReddit,
    match_source: "image",
  }),
];

const standard: Answers = { search: searchResponse, similar: similarItems };
const answered = ({ search: { matches, related } }: Answers) =>
  [matches, related].flatMap(({ window, archive }) => [...window, ...archive])
    .length;

const results = (page: Page) => page.locator(".search-results");
const similar = (page: Page) => page.getByRole("dialog", { name: /^Similar/ });
const resultCell = (page: Page, id: string) =>
  results(page).locator(`[data-search-id="${id}"]`);
const similarCell = (page: Page, id: string) =>
  similar(page).locator(`[data-similar-id="${id}"]`);

/** Opens Search on `query` and waits for every result. Signal and Keep writes
 * are recorded in the returned list. */
async function openSearch(page: Page, answers = standard) {
  const writes: string[] = [];
  const { grid = [item("grid-0", "Grid item")] } = answers;
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => ({ review: { all: 1, unread: 1 } }),
    items: () => grid,
    answer: async (request, url, route) => {
      if (url.pathname === "/api/search") {
        await route.fulfill({
          json: answers.searchAgain?.(url) ?? answers.search,
        });
        return true;
      }
      if (/^\/api\/items\/[^/]+\/similar$/.test(url.pathname)) {
        await route.fulfill({ json: { items: answers.similar } });
        return true;
      }
      if (request.method() !== "GET")
        writes.push(`${url.pathname} ${request.postData() ?? ""}`);
      // A Keep reads the Kept count from its answer, and is undone without.
      if (url.pathname.endsWith("/heart")) {
        await route.fulfill({ json: { heart_count: 1 } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/");
  await expect(
    grid.length
      ? page.locator('[data-item-id="grid-0"]')
      : page.getByRole("heading", { name: "Nothing in the Live Window" }),
  ).toBeVisible();
  await page.keyboard.press("/");
  await page.keyboard.type(query);
  await expect(results(page).locator("[data-search-id]")).toHaveCount(
    answered(answers),
  );
  await page.evaluate(() => document.fonts.ready);
  return writes;
}

/** Opens Similar for the first result by its key. */
async function openSimilar(page: Page, answers = standard) {
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("r");
  await expect(similar(page).locator("[data-similar-id]")).toHaveCount(
    answers.similar.length,
  );
  await page.evaluate(() => document.fonts.ready);
}

const setTheme = (page: Page, theme: "light" | "dark") =>
  page.addInitScript(
    (theme) => localStorage.setItem("sema:theme", theme),
    theme,
  );

test.describe("reasons", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("a Match whose words are in the summary shows the excerpt, its words marked", async ({
    page,
  }) => {
    await openSearch(page);
    const cell = resultCell(page, "match-image-read");
    await expect(cell.locator(".match-excerpt")).toHaveText(excerpt);
    await expect(cell.locator(".match-excerpt mark")).toHaveText([
      "Topic",
      "topic",
    ]);
    // A Match without one shows no summary line.
    await expect(
      resultCell(page, "match-image-plain").locator(".match-excerpt"),
    ).toHaveCount(0);
  });

  test("Near Match and Similar cells say why in words, and no cell shows ≈", async ({
    page,
  }) => {
    await openSearch(page);
    const reasons = {
      text: "meaning",
      image: "picture",
      both: "meaning · picture",
    } as const;
    for (const [id, source] of [
      ["near-image-plain", "text"],
      ["near-image-read", "image"],
      ["near-image-boosted", "both"],
    ] as const)
      await expect(resultCell(page, id).locator(".match-reason")).toHaveText(
        reasons[source],
      );
    // A Match is there for its words, which it shows.
    await expect(results(page).locator(".match-reason")).toHaveCount(15);
    await expect(results(page)).not.toContainText("≈");
    await openSimilar(page);
    for (const [id, source] of [
      ["similar-text-plain", "both"],
      ["similar-text-read", "text"],
      ["similar-text-boosted", "image"],
    ] as const)
      await expect(similarCell(page, id).locator(".match-reason")).toHaveText(
        reasons[source],
      );
    await expect(similar(page)).not.toContainText("≈");
  });
});

// Lists where a result or Similar cell's top band (Signal and Kept markers,
// the action row, the reason label, a video's Play) covers its copy, meets
// another band control or leaves the cell; where its copy leaves the cell;
// where it hides a Signal or Keep, its feed line's age or "✓ read", or a
// video's Play. With `only`, it checks that cell alone, and first that it is
// in the named state. `expiring` names the cells whose time-left marker stands
// in for the age, with the marker's words; any other cell shows its age.
function matchCellProblems(root: Element, arg?: unknown): string[] {
  const { only, expiring = {} } = (arg ?? {}) as {
    only?: { id: string; state: "hover" | "focus"; phone: boolean };
    expiring?: Record<string, string>;
  };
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
  const overlap = (a: DOMRect, b: DOMRect) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const by = (a: DOMRect, b: DOMRect) =>
    `by ${Math.round(Math.min(a.right, b.right) - Math.max(a.left, b.left))}×${Math.round(Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))}px`;
  const name = (el: Element) =>
    `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}`;
  const problems: string[] = [];
  let found = false;
  for (const cell of root.querySelectorAll<HTMLElement>(".match-cell")) {
    const id = cell.dataset.searchId ?? cell.dataset.similarId;
    if (only && id !== only.id) continue;
    found = true;
    if (only?.state === "hover" && !cell.matches(":hover")) {
      problems.push(`${id}: not hovered`);
      continue;
    }
    if (only?.state === "focus" && !cell.matches(":focus-within")) {
      problems.push(`${id}: not focused`);
      continue;
    }
    const box = cell.getBoundingClientRect();
    const report = (problem: string) =>
      problems.push(`${id}: ${problem} in a ${Math.round(box.width)}px cell`);
    const band = [
      ...cell.querySelectorAll(
        ".cell-actions button, .signal-mobile-chip, .kept-marker, .match-reason, .video-play",
      ),
    ].filter(shown);
    // Hover and focus show the whole row where it shows: a phone's results
    // have none, their actions being the long-press sheet's.
    const row = cell.querySelector(".cell-actions");
    if (only && row && getComputedStyle(row).display !== "none")
      for (const button of cell.querySelectorAll(".cell-actions button"))
        if (!shown(button))
          report(
            `hides ${button.getAttribute("aria-label")} under ${only.state}`,
          );
    // An Archive cell shows no Signal, only its Kept marks (#147 S2).
    if (cell.classList.contains("archive-cell"))
      for (const b of band.filter((b) =>
        b.matches(".boost, .bury, .signal-mobile-chip"),
      ))
        report(`shows ${name(b)} in the Archive`);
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
    if (
      cell.dataset.kept !== undefined &&
      !band.some((b) =>
        b.matches(
          '.heart[aria-pressed="true"], .kept-marker, .signal-mobile-chip[data-action="keep"]',
        ),
      )
    )
      report("hides its Keep");
    if (
      cell.classList.contains("video-cell") &&
      !band.some((b) => b.matches(".video-play"))
    )
      report("hides its Play");
    const copy = [
      ...cell.querySelectorAll(".cell-copy :is(h2, p), .cell-meta"),
    ].filter(shown);
    for (const b of band)
      for (const c of copy)
        if (overlap(b.getBoundingClientRect(), c.getBoundingClientRect()))
          report(
            `${name(b)} covers ${name(c)} ${by(b.getBoundingClientRect(), c.getBoundingClientRect())}`,
          );
    band.forEach((a, index) => {
      for (const b of band.slice(index + 1))
        if (overlap(a.getBoundingClientRect(), b.getBoundingClientRect()))
          report(
            `${name(a)} meets ${name(b)} ${by(a.getBoundingClientRect(), b.getBoundingClientRect())}`,
          );
    });
    for (const el of [...band, ...copy]) {
      const r = el.getBoundingClientRect();
      const out = Math.max(
        box.left - r.left,
        r.right - box.right,
        box.top - r.top,
        r.bottom - box.bottom,
      );
      if (out > 1)
        report(`${name(el)} runs out of the cell by ${Math.round(out)}px`);
    }
    // The feed line keeps the age whole, or the time-left marker of a cell
    // about to Expire in its place, and a Read cell's "✓ read".
    const whole = (part: Element, what: string) => {
      const r = part.getBoundingClientRect();
      if (part.scrollWidth > part.clientWidth + 1 || r.right > box.right - 1)
        report(`cuts ${what} on its feed line`);
    };
    const age = cell.querySelector(".cell-meta .match-age");
    const marker = cell.querySelector(".cell-meta .expiry-pill");
    const left = expiring[id ?? ""];
    if (left) {
      if (!marker || !shown(marker))
        report("drops the time-left marker from its feed line");
      else {
        if (marker.textContent !== left)
          report(`says "${marker.textContent}", not "${left}"`);
        whole(marker, "the time-left marker");
      }
      if (age && shown(age)) report("shows its age beside its time left");
    } else {
      if (!age || !shown(age)) report("drops the age from its feed line");
      else whole(age, "the age");
      if (marker) report("shows a time-left marker");
    }
    const read = cell.querySelector(".cell-meta .refined-read-label");
    if (cell.dataset.read !== undefined) {
      if (!read || !shown(read)) report("drops ✓ read from its feed line");
      else whole(read, "✓ read");
    }
  }
  if (only && !found) problems.push(`${only.id}: no such cell`);
  return problems;
}

// The band changes at the phone edge, so it is checked just below and at it,
// on the viewport and on the results' own width (a scrollbar narrows them),
// at the narrowest phone, and at two desktop widths, as the grid is (#87).
type BandWidth = { viewport: number } | { results: number };
const bandWidths: BandWidth[] = [
  { viewport: 320 },
  { viewport: phoneViewportMaxWidth - 1 },
  { viewport: phoneViewportMaxWidth },
  { results: phoneViewportMaxWidth - 1 },
  { results: phoneViewportMaxWidth },
  { viewport: 960 },
  { viewport: 1440 },
];
type Surface = "result" | "Similar";
/** Each surface at each band width that applies to it: Similar's width follows
 * the viewport alone. */
const surfaceWidths = (["result", "Similar"] as const).flatMap((surface) =>
  bandWidths
    .filter((width) => surface === "result" || "viewport" in width)
    .map((width) => ({
      surface,
      width,
      at:
        "results" in width
          ? `on ${width.results}px of results`
          : `at ${width.viewport}px`,
    })),
);

/** Opens `surface` at `width` in `theme` and returns its root, once every cell
 * of `answers` shows. */
async function openSurface(
  page: Page,
  {
    surface,
    width,
    theme,
    height = 900,
    answers = standard,
  }: {
    surface: Surface;
    width: BandWidth;
    theme: "light" | "dark";
    height?: number;
    answers?: Answers;
  },
) {
  await page.setViewportSize({
    width: "results" in width ? width.results : width.viewport,
    height,
  });
  await setTheme(page, theme);
  await openSearch(page, answers);
  if ("results" in width) {
    const scrollbar = await results(page).evaluate(
      (el: HTMLElement) => el.offsetWidth - el.clientWidth,
    );
    await page.setViewportSize({ width: width.results + scrollbar, height });
    await expect
      .poll(() => results(page).evaluate((el) => el.clientWidth))
      .toBe(width.results);
  }
  if (surface === "Similar") await openSimilar(page, answers);
  const root = surface === "Similar" ? similar(page) : results(page);
  await expect(root.locator(".match-cell")).toHaveCount(
    surface === "Similar" ? answers.similar.length : answered(answers),
  );
  return root;
}

// Every pass in both themes, as the matrix asks (#147 S5): a theme's rules
// can move a control, such as a border that only one theme draws.
// A hover or focus walk visits every cell, so each walks half of them, to
// stay well inside its timeout on a busy machine.
type BandPass = {
  pass: "at rest" | "under hover" | "under focus";
  theme: "light" | "dark";
  half?: 1 | 2;
};
const bandPasses: BandPass[] = (
  ["at rest", "under hover", "under focus"] as const
).flatMap((pass) =>
  (["light", "dark"] as const).flatMap((theme) =>
    pass === "at rest"
      ? [{ pass, theme }]
      : ([1, 2] as const).map((half): BandPass => ({ pass, theme, half })),
  ),
);

for (const { surface, width, at } of surfaceWidths)
  for (const { pass, theme, half } of bandPasses) {
    const walked = half ? `, ${half === 1 ? "first" : "second"} half,` : "";
    test(`${surface} cells keep the band clear of copy ${pass}${walked} ${at} in ${theme}`, async ({
      page,
    }) => {
      const viewport = "results" in width ? width.results : width.viewport;
      const root = await openSurface(page, { surface, width, theme });
      const cells = root.locator(".match-cell");
      await expect
        .poll(() => root.evaluate(matchCellProblems).then((p) => p.sort()))
        .toEqual([]);
      if (pass === "at rest") return;
      await page.addStyleTag({
        content: "*, *::before, *::after { transition: none !important; }",
      });
      const ids = await cells.evaluateAll((all) =>
        all.map(
          (cell) =>
            (cell as HTMLElement).dataset.searchId ??
            (cell as HTMLElement).dataset.similarId ??
            "",
        ),
      );
      const phone = viewport <= phoneViewportMaxWidth - 1;
      if (pass === "under focus") {
        await page.mouse.move(0, 0);
        // Search steps in from the input at its first result, and k puts
        // focus on Similar's first cell.
        await page.keyboard.press(surface === "result" ? "ArrowDown" : "k");
      }
      const middle = Math.ceil(ids.length / 2);
      const walk = half === 1 ? [0, middle] : [middle, ids.length];
      for (const [index, id] of ids.entries()) {
        if (index >= walk[1]) break;
        // Focus steps through the first half to reach the second.
        if (index < walk[0]) {
          if (pass === "under focus" && index > 0)
            await page.keyboard.press("j");
          continue;
        }
        const cell = root.locator(
          `[data-search-id="${id}"], [data-similar-id="${id}"]`,
        );
        if (pass === "under hover") {
          await cell.scrollIntoViewIfNeeded();
          const box = await cell.boundingBox();
          if (!box) throw new Error(`${id} isn't laid out`);
          await page.mouse.move(box.x + box.width / 2, box.y + box.height - 6);
        } else if (index > 0) await page.keyboard.press("j");
        await expect
          .poll(() =>
            root.evaluate(matchCellProblems, {
              only: {
                id,
                state: pass === "under hover" ? "hover" : "focus",
                phone,
              },
            }),
          )
          .toEqual([]);
      }
    });
  }

const missing = { media_url: photoURL };
const failingKinds = {
  image: { ...photo, ...missing },
  video: { ...video, ...missing },
};
const failing: Answers = {
  search: {
    matches: {
      window: matrix(
        "match",
        (index) => (index % 2 ? { excerpt } : {}),
        failingKinds,
      ),
      archive: [
        item("kept-reddit", `Kept Reddit ${long}`, {
          ...keptReddit,
          ...missing,
        }),
      ],
    },
    related: { window: matrix("near", near, failingKinds), archive: [] },
    semantic_available: true,
  },
  similar: matrix("similar", near, failingKinds),
};

// A failed photo showed the browser's broken-image glyph over the page's
// surface, white in the light theme (#186). Every state is here, since Read
// and Bury have treatments of their own for the photo and the cell.
for (const { surface, width, at } of surfaceWidths)
  for (const theme of ["light", "dark"] as const)
    test(`a ${surface} cell whose photo fails keeps its geometry over the media surface ${at} in ${theme}`, async ({
      page,
      context,
    }) => {
      // Tall enough that no photo waits to load.
      const opened = {
        surface,
        width,
        theme,
        height: 3000,
        answers: failing,
      };
      // The same cells with their photos, side by side with these, so the two
      // are compared once both have placed their Play.
      const other = await context.newPage();
      await answerPhoto(other, "photo");
      const loaded = (await openSurface(other, opened)).locator(".match-cell");
      await expectPhotosLoaded(loaded);
      await answerPhoto(page, "404");
      const root = await openSurface(page, opened);
      const failed = root.locator(".match-cell");
      await expectPhotosFailed(failed);
      await expect.poll(() => root.evaluate(matchCellProblems)).toEqual([]);
      await expectSameGeometry(failed, loaded);
    });

// The stub's clock starts at 2026-09-08T02:00Z.
const now = Date.parse("2026-09-08T02:00:00Z");
/** When an Item was published that Expires in `hours`. */
const expiresIn = (hours: number) =>
  new Date(now - (168 - hours) * 3_600_000).toISOString();
/** Hours left, and the compact marker's words for them. */
const timeLeft = [
  [46, "2d"],
  [19, "19h"],
  [3, "3h"],
  [-1, "now"],
] as const;
const longFeed = "Daily reports from a very long publication name";
/** Every kind in every state about to Expire, with a short feed name and
 * then a long one, and a Reddit Item, whose feed line stretches and clears its
 * discussion link. */
const expiringMatrix = (prefix: string, extra: (index: number) => object) => [
  item(`${prefix}-reddit`, `Reddit ${long}`, {
    ...keptReddit,
    ...extra(0),
    hearted: false,
    hearted_ts: undefined,
    published_ts: expiresIn(19),
  }),
  ...["Review", longFeed].flatMap((feed_title, f) =>
    matrix(`${prefix}-${f ? "long" : "short"}`, (index) => ({
      ...extra(index),
      feed_title,
      published_ts: expiresIn(timeLeft[index % 4][0]),
    })),
  ),
];
const expiring: Answers = {
  search: {
    matches: {
      window: expiringMatrix("match", (index) =>
        index % 2 ? { excerpt } : {},
      ),
      archive: [
        item("kept-reddit", `Kept Reddit ${long}`, {
          ...keptReddit,
          published_ts: expiresIn(3),
        }),
      ],
    },
    related: { window: expiringMatrix("near", near), archive: [] },
    semantic_available: true,
  },
  similar: expiringMatrix("similar", near),
};
const compactWords = new Map<string, string>(
  timeLeft.map(([hours, words]) => [expiresIn(hours), words]),
);
/** The marker each of those cells shows: every one but the Kept, which don't
 * Expire. */
const expiringLeft = Object.fromEntries(
  [
    ...expiring.search.matches.window,
    ...expiring.search.related.window,
    ...expiring.similar,
  ]
    .filter(({ hearted }) => !hearted)
    .map(({ item_id, published_ts }) => [
      item_id,
      compactWords.get(published_ts),
    ]),
);

for (const { surface, width, at } of surfaceWidths)
  for (const theme of ["light", "dark"] as const)
    test(`a ${surface} cell about to Expire shows its time left whole in place of its age ${at} in ${theme}`, async ({
      page,
    }) => {
      const root = await openSurface(page, {
        surface,
        width,
        theme,
        answers: expiring,
      });
      await expect
        .poll(() =>
          root.evaluate(matchCellProblems, { expiring: expiringLeft }),
        )
        .toEqual([]);
    });

test.describe("time left at 1280px", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  const marker = (cell: Locator) => cell.locator(".cell-meta .expiry-pill");
  const age = (cell: Locator) => cell.locator(".cell-meta .match-age");
  /** One result, and one Similar cell. */
  const alone = (extra: object): Answers => ({
    search: {
      matches: { window: [item("alone", `Alone ${long}`, extra)], archive: [] },
      related: { window: [], archive: [] },
      semantic_available: true,
    },
    similar: [item("alone-too", `Alone too ${long}`, extra)],
  });
  const height = (cell: Locator) =>
    cell.evaluate((el) => el.getBoundingClientRect().height);

  test("the Open label ends with the time left, except on a Kept or Archive cell", async ({
    page,
  }) => {
    await openSearch(page, expiring);
    const says = (cell: Locator, name: string) =>
      expect(cell.locator(".cell-main")).toHaveAttribute("aria-label", name);
    await says(
      resultCell(page, "match-short-image-plain"),
      `Open image plain ${long}, unread, 2 days left`,
    );
    await says(
      resultCell(page, "near-short-image-read"),
      `Open image read ${long}, read, 19 hours left`,
    );
    await says(
      resultCell(page, "match-short-image-boosted"),
      `Open image boosted ${long}, boosted, unread, about three hours left`,
    );
    await says(
      resultCell(page, "match-short-image-kept"),
      `Open image kept ${long}, boosted, kept, unread`,
    );
    // Published as long ago as an Item with three hours left.
    await says(resultCell(page, "kept-reddit"), `Open Kept Reddit ${long}`);
    await expect(age(resultCell(page, "kept-reddit"))).toHaveText("· kept 7d");

    await openSimilar(page, expiring);
    await says(
      similarCell(page, "similar-short-image-buried"),
      `Open image buried ${long}, buried, unread, goes now`,
    );
    await says(
      similarCell(page, "similar-short-image-kept"),
      `Open image kept ${long}, boosted, kept, unread`,
    );
  });

  for (const surface of ["result", "Similar"] as const)
    test(`Keep swaps a ${surface} cell's time left for its age in place, and Unkeep swaps it back`, async ({
      page,
    }) => {
      // Alone in its row, where no neighbour holds its height.
      const answers = alone({ published_ts: expiresIn(19) });
      await openSearch(page, answers);
      if (surface === "Similar") await openSimilar(page, answers);
      const cell =
        surface === "Similar"
          ? similarCell(page, "alone-too")
          : resultCell(page, "alone");
      const open = cell.locator(".cell-main");
      const keep = cell.getByRole("button", { name: "Keep", exact: true });
      await expect(marker(cell)).toHaveText("19h");
      const before = await height(cell);
      await cell.hover();
      await keep.click();
      await expect(marker(cell)).toHaveCount(0);
      await expect(age(cell)).toHaveText("· 6d");
      await expect(open).not.toHaveAttribute("aria-label", /left/);
      await expect.poll(() => height(cell)).toBe(before);
      await keep.click();
      await expect(marker(cell)).toHaveText("19h");
      await expect(age(cell)).toHaveCount(0);
      await expect(open).toHaveAttribute("aria-label", /, 19 hours left$/);
      await expect.poll(() => height(cell)).toBe(before);
    });

  // The app's clock ticks only while something on screen asks it to, and with
  // no grid under Search that is the cells alone.
  for (const grid of [undefined, []])
    test(`the time left appears and counts down while results stay open over ${grid ? "an empty" : "a filled"} grid`, async ({
      page,
    }) => {
      const answers = { ...alone({ published_ts: expiresIn(49) }), grid };
      await openSearch(page, answers);
      await openSimilar(page, answers);
      const cells = [resultCell(page, "alone"), similarCell(page, "alone-too")];
      for (const cell of cells) {
        await expect(age(cell)).toHaveText("· 4d");
        await expect(marker(cell)).toHaveCount(0);
      }
      await page.clock.fastForward(2 * 3_600_000);
      for (const cell of cells) {
        await expect(marker(cell)).toHaveText("2d");
        await expect(age(cell)).toHaveCount(0);
      }
      await page.clock.fastForward(24 * 3_600_000);
      for (const cell of cells) {
        await expect(marker(cell)).toHaveText("23h");
        await expect(cell.locator(".cell-main")).toHaveAttribute(
          "aria-label",
          /, 23 hours left$/,
        );
      }
    });
});

/** A cell control's colours, which over a photo must not follow the theme. */
const looks = (root: Locator, selector: string) =>
  root.locator(selector).evaluateAll((all) =>
    all.map((el) => {
      const style = getComputedStyle(el);
      return `${style.color} on ${style.backgroundColor}`;
    }),
  );

for (const width of [390, 1280])
  test(`cell controls take media tokens over photos and page tokens on text at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const read = async (theme: "light" | "dark") => {
      await setTheme(page, theme);
      await openSearch(page);
      const photoControls =
        ".match-cell:not(.text-cell) :is(.match-reason, .cell-actions button, .signal-mobile-chip, .video-play)";
      const search = await looks(results(page), photoControls);
      await openSimilar(page);
      const similarLooks = await looks(similar(page), photoControls);
      // Label text on a text cell, and the section count, read in both
      // themes: a result's chip on a light text cell was 3.60:1.
      const contrasts = [
        ...(await Promise.all(
          (
            await similar(page)
              .locator(".match-cell.text-cell .match-reason")
              .all()
          ).map(textContrast),
        )),
      ];
      await page.keyboard.press("Escape");
      contrasts.push(
        ...(await Promise.all(
          (
            await results(page)
              .locator(
                ".match-cell.text-cell .match-reason, .search-section > header small",
              )
              .all()
          ).map(textContrast),
        )),
      );
      return { photo: [...search, ...similarLooks], contrasts };
    };
    const dark = await read("dark");
    const light = await read("light");
    expect(light.photo.length).toBeGreaterThan(20);
    expect(light.photo).toEqual(dark.photo);
    for (const contrasts of [dark.contrasts, light.contrasts]) {
      expect(contrasts.length).toBeGreaterThan(5);
      expect(contrasts.filter((ratio) => ratio < 4.5)).toEqual([]);
    }
  });

test.describe("at 1280px", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("Boost, Bury and Keep say whether they're pressed, and Open speaks the state", async ({
    page,
  }) => {
    const writes = await openSearch(page);
    const open = (cell: Locator) => cell.locator(".cell-main");
    const pressed = (cell: Locator, name: string) =>
      cell.getByRole("button", { name, exact: true });
    for (const cell of [
      resultCell(page, "match-image-kept"),
      resultCell(page, "near-text-kept"),
    ]) {
      await expect(pressed(cell, "Boost")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(
        cell.getByRole("button", { name: "Keep", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    }
    await expect(
      pressed(resultCell(page, "match-text-buried"), "Bury"),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      pressed(resultCell(page, "match-text-plain"), "Boost"),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(open(resultCell(page, "match-image-boosted"))).toHaveAttribute(
      "aria-label",
      `Open image boosted ${long}, boosted, unread`,
    );
    await expect(open(resultCell(page, "match-image-read"))).toHaveAttribute(
      "aria-label",
      `Open image read ${long}, read`,
    );
    await expect(open(resultCell(page, "match-text-kept"))).toHaveAttribute(
      "aria-label",
      `Open text kept ${long}, boosted, kept, unread`,
    );
    await expect(open(resultCell(page, "match-video-buried"))).toHaveAttribute(
      "aria-label",
      `Open video buried ${long}, buried, unread`,
    );

    await openSimilar(page);
    const boosted = similarCell(page, "similar-image-boosted");
    await expect(open(boosted)).toHaveAttribute(
      "aria-label",
      `Open image boosted ${long}, boosted, unread`,
    );
    await expect(pressed(boosted, "Boost")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // A Boosted Similar Item's Boost reads pressed, so pressing it to undo
    // the Boost is no longer silent.
    await boosted.hover();
    await pressed(boosted, "Boost").click();
    await expect(pressed(boosted, "Boost")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect
      .poll(() =>
        writes.filter((write) => write.includes("similar-image-boosted")),
      )
      .toHaveLength(1);
    await expect(
      similarCell(page, "similar-text-kept").getByRole("button", {
        name: "Keep",
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  // A press used to remount the cell, as the Item it shows became a new
  // object, and focus fell to the page (#154).
  for (const [by, press] of Object.entries(presses))
    test(`Boost, Bury and Keep pressed by ${by} keep focus on the control`, async ({
      page,
    }) => {
      await openSearch(page);
      const cursor = results(page).locator(".match-cell.focused");
      const attribute = "data-search-id";
      for (const [name, id] of [
        ["Boost", "match-text-plain"],
        ["Bury", "match-image-plain"],
        ["Keep", "near-video-plain"],
      ]) {
        const cell = resultCell(page, id);
        const control = cell.getByRole("button", { name, exact: true });
        await expect(control).toHaveAttribute("aria-pressed", "false");
        // The pointer puts the Cursor on the cell, and the press leaves it.
        await cell.hover();
        await expect(cursor).toHaveAttribute(attribute, id);
        await press(cell, control);
        await expect(control).toHaveAttribute("aria-pressed", "true");
        await expect(control).toBeFocused();
        await expect(cursor).toHaveAttribute(attribute, id);
      }
    });

  test("a Kept Item's Bury is disabled, as on the grid, and an Archive result shows no Signal", async ({
    page,
  }) => {
    const writes = await openSearch(page);
    const keptBury = (cell: Locator) =>
      cell.getByRole("button", { name: "Kept Items can't be buried" });
    const kept = resultCell(page, "match-image-kept");
    await kept.hover();
    await expect(keptBury(kept)).toBeDisabled();
    await keptBury(kept).click({ force: true });

    // The Archive's Kept Item, Boosted as every Kept Item is, shows its
    // Keep alone, and its Open label speaks no Signal, and no "kept": every
    // Archive Item is Kept, as on the Archive's grid (#184).
    const archived = resultCell(page, "kept-reddit");
    await archived.hover();
    await expect(
      archived.getByRole("button", { name: "Keep", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(archived.locator(".cell-actions button")).toHaveCount(3);
    await expect(
      archived.locator(".cell-actions :is(.boost, .bury)"),
    ).toHaveCount(0);
    await expect(archived.locator(".cell-main")).toHaveAttribute(
      "aria-label",
      `Open Kept Reddit ${long}`,
    );

    await openSimilar(page);
    const similarKept = similarCell(page, "similar-text-kept");
    await similarKept.hover();
    await expect(keptBury(similarKept)).toBeDisabled();
    await keptBury(similarKept).click({ force: true });
    // A Boost after the disabled Bury presses still writes, so the Bury's
    // silence is its own.
    const plain = similarCell(page, "similar-text-plain");
    await plain.hover();
    await plain.getByRole("button", { name: "Boost", exact: true }).click();
    await expect
      .poll(() => writes.filter((write) => write.includes("/signal")))
      .toHaveLength(1);
    expect(writes.filter((write) => write.includes("/signal"))[0]).toContain(
      "similar-text-plain",
    );
  });

  test("a feed name keeps its own direction on the feed line", async ({
    page,
  }) => {
    await openSearch(page);
    const line = resultCell(page, "match-rtl").locator(".cell-meta");
    await expect(line.locator("bdi")).toHaveText("مجلة الجبال");
    await expect(line.locator(".match-age")).toContainText("5h");
    // The age follows the name, rather than the name's direction taking the
    // age inside it.
    await expect
      .poll(() =>
        line.evaluate((el) => {
          const name = el.querySelector("bdi")?.getBoundingClientRect();
          const age = el.querySelector(".match-age")?.getBoundingClientRect();
          return !!name && !!age && age.left >= name.right - 0.5;
        }),
      )
      .toBe(true);
  });

  test("a Video Item's Play is a control in its cell and opens the reader", async ({
    page,
  }) => {
    await openSearch(page);
    for (const id of ["match-video-plain", "near-video-read"]) {
      const play = resultCell(page, id).getByRole("button", {
        name: `Play video ${id.split("-").at(-1)} ${long}`,
      });
      await expect(play).toBeVisible();
      // Styled as the grid's Play, not an unstyled glyph.
      await expect
        .poll(() =>
          play.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return r.width >= 24 && r.height >= 24;
          }),
        )
        .toBe(true);
    }
    await resultCell(page, "match-video-plain").hover();
    await resultCell(page, "match-video-plain")
      .getByRole("button", { name: /^Play / })
      .click();
    await expect(openReader(page).locator("h1")).toHaveText(
      `video plain ${long}`,
    );
  });

  // A cell held open by its row grows its copy without growing itself, and
  // its Play once stayed where the shorter copy had put it (#186).
  test("a Video Item's Play follows its title as its excerpt comes", async ({
    page,
  }) => {
    const answer = (shown: object): Answers["search"] => ({
      matches: {
        window: [
          item("tall", `Tall ${long}`, { ...photo, excerpt }),
          item("video", `Video ${long}`, { ...video, ...shown }),
        ],
        archive: [],
      },
      related: { window: matrix("near", near), archive: [] },
      semantic_available: true,
    });
    await openSearch(page, {
      search: answer({}),
      searchAgain: (url) =>
        url.searchParams.get("q") === `${query}s`
          ? answer({ excerpt: "…topics…" })
          : undefined,
      similar: [],
    });
    const cell = resultCell(page, "video");
    // Midway from the actions' foot to the title, give or take the border it
    // is placed inside, or in the band.
    const playPlace = () =>
      cell.evaluate((el) => {
        const at = (selector: string) =>
          el.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
        const play = at(".video-play");
        if (el.querySelector('.video-play[data-place="band"]')) return "band";
        const off =
          (play.top + play.bottom) / 2 -
          (at(".cell-actions button").bottom + at("h2").top) / 2;
        return Math.abs(off) <= 1.5 ? "centred" : `${off}px off centre`;
      });
    await expect.poll(playPlace).toBe("centred");
    await page.keyboard.type("s");
    await expect(cell.locator(".match-excerpt")).toHaveText("…topics…");
    await expect.poll(playPlace).toBe("band");
  });

  for (const width of [phoneViewportMaxWidth, 1280])
    test(`a lone result is as wide as a column at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openSearch(page);
      const cellWidth = (id: string) =>
        resultCell(page, id).evaluate((el) =>
          Math.round(el.getBoundingClientRect().width),
        );
      const full = await cellWidth("match-image-plain");
      await expect.poll(() => cellWidth("kept-reddit")).toBe(full);
    });
});

// Under touch a long press opens the grid's action sheet, which follows the
// grid's rules: a Kept Item can't be Buried, and an Archive Item shows no
// Signal (#147 S1, S2).
test.describe("a long press at 390px", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("on a Kept result disables Bury, and on an Archive result offers no Signal", async ({
    page,
  }) => {
    await openSearch(page);
    const kept = resultCell(page, "match-text-kept");
    await kept.scrollIntoViewIfNeeded();
    let sheet = await longPress(page, kept, `text kept ${long}`);
    await expect(
      sheet.getByRole("button", { name: "Kept Items can't be buried" }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    const archived = resultCell(page, "kept-reddit");
    await archived.scrollIntoViewIfNeeded();
    await expect(archived.locator(".kept-marker")).toBeVisible();
    await expect(archived.locator(".signal-mobile-chip")).toHaveCount(0);
    sheet = await longPress(page, archived, `Kept Reddit ${long}`);
    await expect(sheet.getByRole("button")).toHaveText([
      "Similar",
      "Kept",
      "Copy link",
    ]);
  });
});
