import {
  expect,
  type Locator,
  type Page,
  type Request,
  type Route,
} from "./test";

// Shared by the specs that drive the live grid's header through App: a stub of
// the grid's API, a laid-out box, and how much of the Scope's name shows.

/** A locator's bounding box, which the test needs laid out. */
export async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("not laid out");
  return found;
}

export interface Profile {
  order_pref?: string;
  tag_pref?: string;
  feed_pref?: string;
  heart_count?: number;
}

type Counts = Record<string, { all: number; unread: number }>;

export interface GridAPI {
  profile?: Profile;
  /** The Feed list, read on each request so a spec can change it. */
  feeds(): unknown[];
  /** The per-Feed counts, for the Window in the request's query. */
  counts(url: URL): Counts;
  /** The grid's Items for a request to `/api/items`. */
  items(url: URL): unknown[];
  /** The Kept Items for a request to `/api/archive`, when the spec uses it. */
  archive?(url: URL): unknown[];
  /** Answers a request before the stub's own routes; returns whether it did. */
  answer?(request: Request, url: URL, route: Route): Promise<boolean>;
}

/** Each Feed's `item_count` as both its unread and its all count. */
export function itemCounts(
  feeds: { feed_id: string; item_count: number }[],
): Counts {
  return Object.fromEntries(
    feeds.map((feed) => [
      feed.feed_id,
      { all: feed.item_count, unread: feed.item_count },
    ]),
  );
}

/** Signs in at 2026-09-08T02:00Z and answers the grid's API from `api`: the
 * profile, the Feed list and counts, no Stories, and `api`'s Items. Any other
 * write is accepted with a 204. */
export async function stubGridAPI(page: Page, api: GridAPI) {
  await page.clock.install({ time: new Date("2026-09-08T02:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (await api.answer?.(request, url, route)) return;
    if (request.method() !== "GET") return route.fulfill({ status: 204 });
    const heartCount = api.profile?.heart_count ?? 0;
    if (url.pathname === "/api/me")
      return route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: "2026-09-01T00:00:00Z",
            order_pref: api.profile?.order_pref ?? "interest",
            tag_pref: api.profile?.tag_pref ?? "",
            feed_pref: api.profile?.feed_pref ?? "",
            heart_count: heartCount,
          },
          heart_count: heartCount,
          signal_count: 0,
          model: {
            explicit_count: 0,
            liked_count: 0,
            disliked_count: 0,
            implicit_count: 0,
          },
        },
      });
    if (url.pathname === "/api/feeds")
      return route.fulfill({ json: { feeds: api.feeds() } });
    if (url.pathname === "/api/feeds/counts")
      return route.fulfill({ json: { feeds: api.counts(url) } });
    if (url.pathname === "/api/stories")
      return route.fulfill({ json: { stories: [] } });
    if (url.pathname === "/api/items")
      return route.fulfill({
        json: { items: api.items(url), next_cursor: null },
      });
    if (url.pathname === "/api/archive" && api.archive)
      return route.fulfill({
        json: { items: api.archive(url), next_cursor: "" },
      });
    return route.fulfill({ json: {} });
  });
}

/** How many characters of the header Scope chip's name show, ellipsis aside,
 * and which header elements, or the page, run past the `width` viewport. */
export function scopeNameFit(page: Page, width: number) {
  return page.evaluate(async (width) => {
    await document.fonts.ready;
    const name = document.querySelector<HTMLElement>(
      ".app-header .active-tag-chip .tag-chip-name",
    );
    const text = name?.firstChild;
    if (!name || !(text instanceof Text))
      throw new Error("missing the Scope's name");
    const nameCut = name.scrollWidth > name.clientWidth;
    const ellipsis = document.createElement("span");
    ellipsis.textContent = "…";
    ellipsis.style.cssText = `position:absolute;font:${getComputedStyle(name).font}`;
    document.body.append(ellipsis);
    const ellipsisWidth = ellipsis.getBoundingClientRect().width;
    ellipsis.remove();
    const limit =
      name.getBoundingClientRect().right - (nameCut ? ellipsisWidth : 0) + 0.5;
    const range = document.createRange();
    let nameShown = 0;
    while (nameShown < text.length) {
      range.setStart(text, nameShown);
      range.setEnd(text, nameShown + 1);
      if (range.getBoundingClientRect().right > limit) break;
      nameShown += 1;
    }
    const overflow = [
      ...document.querySelectorAll<HTMLElement>(".app-header *"),
    ]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          getComputedStyle(element).visibility !== "hidden" &&
          (box.left < -0.5 || box.right > width + 0.5)
        );
      })
      .map((element) => String(element.className) || element.tagName);
    if (document.documentElement.scrollWidth > width) overflow.push("page");
    return { nameShown, overflow };
  }, width);
}

/** Each control's drawn size, and its touch target: the run of whole pixels
 * through the control's centre, across and down, where a tap lands on it, so a
 * neighbour's target that covers part of it counts against it. The target is
 * "finger-sized" when both runs reach 44px and its corners land on it too. */
export async function touchTargets(controls: Record<string, Locator>) {
  const entries = await Promise.all(
    Object.entries(controls).map(async ([name, control]) => [
      name,
      await control.evaluate((element): TouchTarget => {
        const box = element.getBoundingClientRect();
        const x = Math.floor(box.left + box.width / 2);
        const y = Math.floor(box.top + box.height / 2);
        const lands = (px: number, py: number) => {
          const hit = document.elementFromPoint(px, py);
          return Boolean(hit && element.contains(hit));
        };
        const reach = (dx: number, dy: number) => {
          if (!lands(x, y)) return -1;
          let step = 0;
          while (step < 60 && lands(x + dx * (step + 1), y + dy * (step + 1)))
            step += 1;
          return step;
        };
        const [left, right, up, down] = [
          reach(-1, 0),
          reach(1, 0),
          reach(0, -1),
          reach(0, 1),
        ];
        const across = left + right + 1;
        const tall = up + down + 1;
        const corners = [
          [x - left, y - up],
          [x + right, y - up],
          [x - left, y + down],
          [x + right, y + down],
        ].every(([px, py]) => lands(px, py));
        return {
          width: box.width,
          height: box.height,
          target:
            across >= 44 && tall >= 44 && corners
              ? "finger-sized"
              : `${across}x${tall}${corners ? "" : ", corners missed"}`,
        };
      }),
    ]),
  );
  return Object.fromEntries(entries) as Record<string, TouchTarget>;
}

interface TouchTarget {
  width: number;
  height: number;
  /** "finger-sized", or the runs across and down that fall short. */
  target: string;
}

/** A 44px target around a control drawn `height` tall, and `width` wide when given. */
export const fingerSized = (height: unknown, width?: number) => ({
  width: width ?? expect.any(Number),
  height,
  target: "finger-sized",
});
