import { animationTimeline, startedAnimations } from "./animations";
import { textContrast } from "./contrast";
import { stubGoogle } from "./google-stub";
import { openReader } from "./reader";
import { activateStandalone, rootTint, simulateStatusBar } from "./standalone";
import { expect, type Page, type Route, test } from "./test";

// The sign-in screen (AuthGate, web/src/auth/google.tsx) against a stub of
// Google's script and a mocked /api (#173).

const profile = {
  profile: {
    email: "reader@example.com",
    created_at: "2026-09-01T00:00:00Z",
    order_pref: "interest",
    tag_pref: "",
    feed_pref: "",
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
};

/** Answers `/api`: `session` answers the POST /api/session exchange (by
 * default with the profile), DELETE /api/session succeeds, and the grid's
 * loads are held, so a signed-in page stays on "Loading the Front Page…". */
async function stubSessionAPI(
  page: Page,
  session: (route: Route) => Promise<void> = (route) =>
    route.fulfill({ json: profile }),
) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/session" && request.method() === "POST")
      return session(route);
    if (url.pathname === "/api/session" && request.method() === "DELETE")
      return route.fulfill({ status: 204 });
    if (url.pathname === "/api/me") return route.fulfill({ json: profile });
    // Held: the grid's loads never answer.
  });
}

const slot = (page: Page) => page.locator(".google-button");

test("sign-in is one landmark with one heading and one Tab stop, named while Google loads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubSessionAPI(page);
  const google = await stubGoogle(page, { hold: true });
  // A held script holds the load event too.
  await page.goto("/", { waitUntil: "domcontentloaded" });

  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Sema"]);
  const busy = page.getByRole("group", { name: "Loading Google Sign-In" });
  await expect(busy).toHaveAttribute("aria-busy", "true");
  await expect(slot(page)).toHaveText("");

  google.release();
  await expect(page.locator(".gsi-stub-button")).toBeVisible();
  await expect(slot(page)).toHaveAttribute("aria-busy", "false");
  await expect(busy).toHaveCount(0);
  expect(await google.calls()).toEqual([
    {
      name: "initialize",
      client_id: "e2e.apps.googleusercontent.com",
      auto_select: true,
    },
    {
      name: "renderButton",
      options: expect.objectContaining({
        theme: "filled_black",
        size: "large",
        width: 260,
      }),
    },
    { name: "prompt" },
  ]);

  await page.keyboard.press("Tab");
  await expect(page.locator(".gsi-stub-button")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.querySelector("main")?.contains(document.activeElement),
      ),
    )
    .toBe(false);
});

// Each failure, its answer to POST /api/session, its copy, and whether that
// copy fits one line of the 400px card at 1280.
const failures: [string, (route: Route) => Promise<void>, string, boolean][] = [
  [
    "a refusal",
    (route) => route.fulfill({ status: 401, json: {} }),
    "Google's sign-in was refused by Sema's server. Try again; if it repeats, this build's Google client ID doesn't match the server's.",
    false,
  ],
  [
    "a server failure",
    (route) => route.fulfill({ status: 500, json: {} }),
    "Sema's server failed (500). Try again in a minute.",
    true,
  ],
  [
    "an unreachable server",
    (route) => route.abort("internetdisconnected"),
    "Sema can't reach its server. Check the connection and try again.",
    false,
  ],
  [
    "an unreadable reply",
    (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
    "Sema's server sent a reply it couldn't read.",
    true,
  ],
];

for (const [failure, answer, copy, oneLine] of failures)
  test(`sign-in explains ${failure} in content type, without moving the card`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await stubSessionAPI(page, answer);
    const google = await stubGoogle(page);
    await page.goto("/");
    await expect(page.locator(".gsi-stub-button")).toBeVisible();
    // The name is all the card says: no pitch under it (SI8).
    await expect(page.locator(".signin-card p:not(:empty)")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    const heading = page.getByRole("heading", { level: 1 });
    // biome-ignore lint/plugin: read after document.fonts.ready, which settles the CSS-only card.
    const before = await heading.boundingBox();

    await google.signIn();
    const alert = page.getByRole("alert");
    await expect(alert).toHaveText(copy);
    await expect(page.locator(".gsi-stub-button")).toBeVisible();
    await expect
      .poll(() =>
        alert.evaluate((element) => getComputedStyle(element).fontFamily),
      )
      .toMatch(/^"Instrument Sans"/);
    // A one-line error fits the slot kept for it.
    if (oneLine) await expect.poll(() => heading.boundingBox()).toEqual(before);
  });

test("a script that can't load says so and offers Retry, the one action", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubSessionAPI(page);
  const google = await stubGoogle(page, { failures: 1 });
  await page.goto("/");

  await expect(page.getByRole("alert")).toHaveText(
    "Google Sign-In couldn't load. Check the connection or a content blocker, then retry.",
  );
  const retry = page.getByRole("button", { name: "Retry" });
  const look = await retry.evaluate((element) => {
    const style = getComputedStyle(element);
    const probe = document.createElement("i");
    probe.style.cssText =
      "background:var(--primary-button-bg);color:var(--primary-button-ink)";
    document.body.append(probe);
    const primary = getComputedStyle(probe);
    const expected = [primary.backgroundColor, primary.color];
    probe.remove();
    return {
      colors: [style.backgroundColor, style.color],
      expected,
      height: element.getBoundingClientRect().height,
      radius: style.borderRadius,
    };
  });
  expect(look.colors).toEqual(look.expected);
  expect(look.height).toBe(34);
  expect(look.radius).toBe("7px");
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();

  await retry.click();
  await expect(page.locator(".gsi-stub-button")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  expect(google.loads()).toBe(2);
});

const item = {
  item_id: "lapse",
  feed_id: "feed",
  feed_title: "Daily reports",
  title: "An article read as the session lapses",
  url: "https://example.com/lapse",
  summary: "A story to come back to.",
  summary_source: "feed",
  published_ts: new Date(Date.now() - 3600000).toISOString(),
  fetched_ts: new Date().toISOString(),
  has_body: false,
  extract_quality: 1,
  score: 0.8,
  size: "M",
  read: false,
  hearted: false,
  signal: 0,
};

/** Signs in and answers the grid's API with one Item until `lapse`; from then
 * on every request but DELETE /api/session gets a 401, the first two held
 * until both have arrived, so their 401s land together. */
async function stubLapsingSession(page: Page) {
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  let lapsed = false;
  let session: (route: Route) => Promise<void> = (route) =>
    route.fulfill({ json: profile });
  const held: Route[] = [];
  let deletes = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/session" && request.method() === "DELETE") {
      deletes++;
      return route.fulfill({ status: 204 });
    }
    if (url.pathname === "/api/session") return session(route);
    if (lapsed) {
      if (held.length < 2) {
        held.push(route);
        if (held.length < 2) return;
        for (const route of held) await route.fulfill({ status: 401 });
        return;
      }
      return route.fulfill({ status: 401 });
    }
    if (url.pathname === "/api/me") return route.fulfill({ json: profile });
    if (url.pathname === "/api/feeds")
      return route.fulfill({ json: { feeds: [] } });
    if (url.pathname === "/api/feeds/counts")
      return route.fulfill({
        json: { feeds: { feed: { all: 1, unread: 1 } } },
      });
    if (url.pathname === "/api/stories")
      return route.fulfill({ json: { stories: [] } });
    if (url.pathname === "/api/items")
      return route.fulfill({ json: { items: [item], next_cursor: null } });
    if (request.method() !== "GET") return route.fulfill({ status: 204 });
    return route.fulfill({ json: item });
  });
  return {
    lapse: () => {
      lapsed = true;
    },
    refuseSignIn: () => {
      session = (route) => route.fulfill({ status: 401, json: {} });
    },
    deletes: () => deletes,
  };
}

const reason = "Your session ended. Sign in again.";

/** Resolves once the page has drawn three more frames. */
const afterFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
      ),
  );

test("a session that lapses in the reader signs out once, says so, and leaves no stale Back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const api = await stubLapsingSession(page);
  const google = await stubGoogle(page);
  // Back from the app should land here, not on the reader's old entry.
  await page.goto("/sema-mark.svg");
  await page.goto("/");
  await page.locator('[data-item-id="lapse"] .cell-main').click();
  await expect(openReader(page)).toBeVisible();

  api.lapse();
  await page.keyboard.press("+");
  await page.keyboard.press("-");

  await expect(page.locator(".gsi-stub-button")).toHaveCount(1);
  const status = page.getByRole("status");
  await expect(status).toHaveText(reason);
  await expect
    .poll(async () => {
      const calls = await google.calls();
      return calls.filter((call) => call.name === "prompt").length;
    })
    .toBe(1);
  const calls = (await google.calls()).map((call) => call.name);
  expect(calls.filter((name) => name === "renderButton")).toHaveLength(1);
  expect(calls).not.toContain("disableAutoSelect");
  expect(api.deletes()).toBe(1);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as { __semaTraversals?: { pending: number } })
            .__semaTraversals?.pending,
      ),
    )
    .toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/sema-mark\.svg$/);
});

test("a refused auto-selected token turns auto-select off once, and its error replaces the lapse line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const api = await stubLapsingSession(page);
  const google = await stubGoogle(page);
  await page.goto("/");
  await expect(page.locator('[data-item-id="lapse"]')).toBeVisible();
  api.lapse();
  await page.locator('[data-item-id="lapse"] .cell-main').click();
  await expect(page.getByRole("status")).toHaveText(reason);

  const autoSelect = async () =>
    (await google.calls()).flatMap((call) =>
      call.name === "initialize" ? [call.auto_select] : [],
    );
  api.refuseSignIn();
  await google.signIn("auto");
  await expect(page.getByRole("alert")).toHaveText(/refused by Sema's server/);
  await expect(page.getByText(reason)).toHaveCount(0);
  await expect.poll(autoSelect).toEqual([true, true, false]);

  // A second refusal, handled, leaves auto-select off without turning it off
  // again.
  const refused = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/session") && response.status() === 401,
  );
  await google.signIn("auto");
  await refused;
  await afterFrames(page);
  await expect(page.getByRole("alert")).toHaveText(/refused by Sema's server/);
  expect(await autoSelect()).toEqual([true, true, false]);
});

test("a script that failed while signed in still offers Retry when the session lapses", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await stubLapsingSession(page);
  await stubGoogle(page, { failures: Infinity });
  await page.goto("/");
  await expect(page.locator('[data-item-id="lapse"]')).toBeVisible();
  api.lapse();
  await page.locator('[data-item-id="lapse"] .cell-main').click();

  await expect(page.getByRole("alert")).toHaveText(
    "Google Sign-In couldn't load. Check the connection or a content blocker, then retry.",
  );
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
});

test("the user's own Sign out turns auto-select off and shows no lapse line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const api = await stubLapsingSession(page);
  const google = await stubGoogle(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "sign out" }).click();

  await expect(page.locator(".gsi-stub-button")).toBeVisible();
  const calls = (await google.calls()).map((call) => call.name);
  expect(calls.indexOf("disableAutoSelect")).toBeGreaterThan(-1);
  expect(calls.indexOf("disableAutoSelect")).toBeLessThan(
    calls.indexOf("renderButton"),
  );
  // A lapse line would be set two frames after the sign-out.
  await afterFrames(page);
  await expect(page.getByText(reason)).toHaveCount(0);
  expect(api.deletes()).toBe(1);
});

const pageColor = { light: "#edebe6", dark: "#0b0c0e" };
const chromeColor = { light: "#14161a", dark: "#0b0c0e" };

for (const theme of ["light", "dark"] as const)
  test(`installed at 390 in ${theme}, the status bar is tinted from the page under it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(
      (theme) => localStorage.setItem("sema:theme", theme),
      theme,
    );
    await stubSessionAPI(page);
    const google = await stubGoogle(page);
    await page.goto("/");
    await expect(page.locator(".gsi-stub-button")).toBeVisible();
    await simulateStatusBar(page, 47);
    await activateStandalone(page);

    const pageBackground = await page
      .locator(".signin-shell")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await rootTint(page)).toEqual([pageBackground, pageBackground]);
    const themeColor = page.locator('meta[name="theme-color"]');
    await expect(themeColor).toHaveAttribute("content", pageColor[theme]);

    await google.signIn();
    await expect(page.locator(".signin-shell")).toHaveCount(0);
    await expect(themeColor).toHaveAttribute("content", chromeColor[theme]);
  });

test("at 200% text in landscape, sign-in scrolls to its error and back to its name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await stubSessionAPI(page, (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  const google = await stubGoogle(page);
  await page.goto("/");
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expect(page.locator(".gsi-stub-button")).toBeVisible();
  await google.signIn();
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();

  await page.mouse.move(422, 195);
  await page.mouse.wheel(0, 2000);
  await expect(alert).toBeInViewport({ ratio: 1 });
  await page.mouse.wheel(0, -2000);
  await expect(page.getByRole("heading", { level: 1 })).toBeInViewport({
    ratio: 1,
  });
});

for (const theme of ["light", "dark"] as const)
  test(`in ${theme}, sign-in is the flat page with a ColdStart title, and its error reads at 4.5:1`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(
      (theme) => localStorage.setItem("sema:theme", theme),
      theme,
    );
    await stubSessionAPI(page, (route) =>
      route.fulfill({ status: 500, json: {} }),
    );
    const google = await stubGoogle(page);
    await page.goto("/");
    await expect(page.locator(".gsi-stub-button")).toBeVisible();
    const look = await page.locator(".signin-shell").evaluate((shell) => {
      const title = getComputedStyle(shell.querySelector("h1") as Element);
      return {
        background: getComputedStyle(shell).backgroundImage,
        title: [title.fontFamily.split(",")[0], title.fontSize],
      };
    });
    // --type-2xl, as ColdStart's title is set.
    expect(look).toEqual({
      background: "none",
      title: ["Newsreader", "27px"],
    });

    await google.signIn();
    expect(await textContrast(page.getByRole("alert"))).toBeGreaterThanOrEqual(
      4.5,
    );
  });

test("nothing animates on arrival or on the hand-off to the Front Page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubSessionAPI(page);
  const google = await stubGoogle(page);
  // Held from the first frame, so anything started on arrival stays listed.
  const hold = await animationTimeline(page);
  await hold(true);
  await page.goto("/");
  await expect(page.locator(".gsi-stub-button")).toBeVisible();
  const html = page.locator("html");
  await expect.poll(() => startedAnimations(html)).toEqual([]);

  await google.signIn();
  await expect(page.getByText("Loading the Front Page")).toBeVisible();
  await expect.poll(() => startedAnimations(html)).toEqual([]);
});
