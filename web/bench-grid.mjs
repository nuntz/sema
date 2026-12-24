// Run from web/ with node bench-grid.mjs [dist ...] after bun run build.
// Compare local production builds with the same loaded Front Page. Serve the
// whole session in one response so pagination and network timing stay out.
// Output is median milliseconds of synchronous work per key and per six-key
// cycle, excluding frame waits. Scroll is main-thread CPU time for a separate
// 24-step scroll. Run on an idle machine, outside make e2e.
import { join } from "node:path";
import { chromium } from "@playwright/test";

const origin = "https://sema.invalid";
function fixture(count) {
  const now = Date.now();
  function item(
    index,
    title = "New rail routes connect neighbourhoods across the city",
  ) {
    const time = new Date(now - index * 60000).toISOString();
    return {
      item_id: String(index),
      feed_id: String(index % 30),
      feed_title: `Feed ${index % 30}`,
      url: `https://example.com/${index}`,
      connector: "rss",
      title: `${title} — edition ${index}`,
      summary: "The latest plans and the timeline for construction.",
      summary_source: "feed",
      published_ts: time,
      fetched_ts: time,
      has_body: false,
      extract_quality: 0.8,
      score: 1 - index / count,
      size: index % 5 ? "M" : "S",
      read: false,
      signal: 0,
      hearted: false,
      ...(index % 3
        ? {}
        : { media_url: "/sema-mark.svg", media_w: 320, media_h: 180 }),
    };
  }
  const items = Array.from({ length: count }, (_, i) => item(i));
  const stories = Array.from({ length: Math.min(50, count / 10) }, (_, i) => {
    const story_id = `s${i}`;
    const order_key = 1 - (i * 10 + 6.5) / count;
    const size = i % 2 ? "M" : "L";
    const titles = [
      "Regional council approves new rail connection to the waterfront",
      "Regional council backs new rail connection to the waterfront",
      "Waterfront rail proposal wins support after months of public debate",
    ];
    return {
      story_id,
      order_key,
      size,
      source_count: titles.length,
      items: titles.map((title, j) => ({
        ...item(count + i * 3 + j),
        title: `${title} in district ${i}`,
        story_id,
        size,
        score: order_key,
      })),
    };
  });
  return {
    "/api/me": {
      profile: {
        email: "reader@example.com",
        order_pref: "interest",
        heart_count: 0,
      },
      heart_count: 0,
      signal_count: 0,
      model: {},
    },
    "/api/feeds": { feeds: [] },
    "/api/items": { items, next_cursor: null },
    "/api/stories": { stories },
  };
}

// Use the same scroll positions on both builds. The input events tell
// the grid to mark the rows it passes Read, as a user scroll does.
async function scrollCost(page, phone) {
  const client = await page.context().newCDPSession(page);
  await client.send("Performance.enable", { timeDomain: "threadTicks" });
  const taskTime = async () => {
    const { metrics } = await client.send("Performance.getMetrics");
    return metrics.find(({ name }) => name === "TaskDuration").value;
  };
  const start = await taskTime();
  await page.evaluate(async (phone) => {
    const grid = document.querySelector(".grid-scroll");
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(() => resolve()));
    let passed = false;
    for (let step = 1; step <= 24; step++) {
      grid.dispatchEvent(
        new Event(phone ? "touchmove" : "wheel", { bubbles: true }),
      );
      grid.scrollTop = step * 96;
      await frame();
      await frame();
      if (grid.querySelector(".grid-cell.read")) passed = true;
    }
    if (!passed || grid.scrollTop !== 24 * 96)
      throw new Error("Scroll did not pass unread rows");
  }, phone);
  return (((await taskTime()) - start) * 1000).toFixed(2);
}

async function measure(browser, dist, count, phone) {
  const page = await browser.newPage({
    viewport: phone
      ? { width: 390, height: 844 }
      : { width: 1280, height: 900 },
    hasTouch: phone,
    serviceWorkers: "block",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  const api = fixture(count);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (route.request().method() !== "GET")
      return route.fulfill({ status: 204 });
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({ json: api[url.pathname] ?? {} });
    return route.fulfill({
      path: join(dist, url.pathname === "/" ? "index.html" : url.pathname),
    });
  });
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.goto(origin);
  await page.locator('[data-item-id="0"].focused').waitFor({ timeout: 5000 });
  const results = await page.evaluate(async () => {
    await document.fonts.ready;
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const first = document.querySelector('[data-item-id="0"]');
    const focused = () => document.querySelector(".grid-cell.focused");
    // Include the browser's style and layout work. Leave frames for focus,
    // observers and paint between actions.
    async function press(key, check) {
      await frame();
      await frame();
      const start = performance.now();
      document.activeElement.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      first.getBoundingClientRect();
      const elapsed = performance.now() - start;
      if (!first.isConnected || !check())
        throw new Error(`Unexpected grid state after ${key}`);
      return elapsed;
    }
    const samples = [];
    for (let i = 0; i < 12; i++) {
      const run = {
        down: await press("ArrowDown", () => focused() && focused() !== first),
        up: await press("ArrowUp", () => focused() === first),
        read: await press("m", () => first.matches(".read")),
        unread: await press("m", () => !first.matches(".read")),
        markBelow: await press(
          "M",
          () =>
            first.matches(".read") &&
            document
              .querySelector(".finish-card__button-label")
              ?.textContent.includes("Clear grid"),
        ),
        undo: await press(
          "u",
          () =>
            !document.querySelector(".grid-cell.read") &&
            document
              .querySelector(".finish-card__button-label")
              ?.textContent.includes("Mark the rest"),
        ),
      };
      run.cycle = Object.values(run).reduce((sum, ms) => sum + ms, 0);
      if (i > 0) samples.push(run); // discard one warm-up cycle
    }
    return samples;
  });
  const scroll = await scrollCost(page, phone);
  await page.close();
  if (errors.length) throw errors[0];
  const row = { dist, count, viewport: phone ? "phone" : "desktop" };
  for (const key of Object.keys(results[0])) {
    const sorted = results.map((run) => run[key]).sort((a, b) => a - b);
    row[key] = sorted[Math.floor(sorted.length / 2)].toFixed(2);
  }
  return { ...row, scroll };
}

const builds = process.argv.slice(2);
if (!builds.length) builds.push("dist");
const browser = await chromium.launch();
const rows = [];
try {
  for (const count of [100, 1000]) {
    for (const phone of [false, true]) {
      for (const dist of builds)
        rows.push(await measure(browser, dist, count, phone));
    }
  }
  console.table(rows);
} finally {
  await browser.close();
}
