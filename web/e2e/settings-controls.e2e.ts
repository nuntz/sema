import type { Destination, Feed } from "../src/types";
import { animationsFinished } from "./animations";
import { textContrast } from "./contrast";
import { expect, type Page, test } from "./test";

// Settings uses one control system, announces its state and meets contrast in
// both themes (#162).

test.use({ timezoneId: "UTC" });

const now = new Date("2026-09-13T12:00:00Z");

const feed = (index: number, overrides: Partial<Feed> = {}): Feed => ({
  feed_id: `feed-${index}`,
  title: `Journal ${index}`,
  url: `https://journal-${index}.example/feed`,
  site_url: `https://journal-${index}.example/`,
  connector: "rss",
  tags: ["design"],
  muted: false,
  hide_shorts: false,
  always_generate: false,
  fetch_interval_h: 24,
  cadence_pin_h: 24,
  effective_cadence_h: 24,
  last_fetch_at: now.toISOString(),
  error_count: 0,
  next_fetch_at: "",
  prior: 0,
  prior_signals: 0,
  status: "ok",
  item_count: 40,
  extraction_sample: 0,
  ...overrides,
});

const fixtures: Feed[] = [
  feed(0),
  feed(1, { title: "Muted Journal", muted: true, status: "muted" }),
  feed(2, { status: "broken", error_count: 12, last_error: "HTTP 404" }),
];

const destination: Destination = {
  url: "https://hooks.example/sema",
  label: "Send",
  enabled: true,
  secret_set: true,
  last_delivery_at: now.toISOString(),
  last_status: "204",
};

async function openSettings(
  page: Page,
  options: { failImport?: boolean; destination?: Destination | null } = {},
) {
  const state = { imports: 0 };
  let feeds = fixtures.map((item) => ({ ...item }));
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path === "/api/me")
      return route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: now.toISOString(),
            order_pref: "interest",
            heart_count: 0,
          },
          heart_count: 0,
          signal_count: 0,
          model: { explicit_count: 0, implicit_count: 0 },
        },
      });
    if (path === "/api/feeds/counts") return route.fulfill({ json: {} });
    if (path === "/api/feeds" && request.method() === "GET")
      return route.fulfill({ json: { feeds } });
    if (path === "/api/feeds/import") {
      state.imports++;
      return options.failImport
        ? route.fulfill({
            status: 400,
            json: { error: "That file isn't OPML" },
          })
        : route.fulfill({ json: { imported: 2 } });
    }
    if (path.startsWith("/api/feeds/") && request.method() === "PATCH") {
      const id = path.split("/")[3];
      const patch = request.postDataJSON();
      feeds = feeds.map((item) =>
        item.feed_id === id
          ? {
              ...item,
              ...patch,
              cadence_pin_h: patch.fetch_interval_h,
              effective_cadence_h: patch.fetch_interval_h ?? 24,
            }
          : item,
      );
      return route.fulfill({
        json: feeds.find((item) => item.feed_id === id),
      });
    }
    if (path === "/api/destination" && request.method() === "GET")
      return route.fulfill({
        json:
          options.destination === undefined ? destination : options.destination,
      });
    if (path === "/api/items")
      return route.fulfill({ json: { items: [], next_cursor: null } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Nothing in the Live Window" }),
  ).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await expect(page.locator(".feed-manage-row")).toHaveCount(fixtures.length);
  return state;
}

const lime = "rgb(214, 242, 75)";
const markerInk = "rgb(18, 22, 10)";
const deepMarker = "rgb(95, 122, 12)";
const alarm = { dark: "rgb(255, 95, 109)", light: "rgb(187, 44, 57)" };

for (const theme of ["dark", "light"] as const)
  test(`Cadence's segments say which is pressed, the pressed one in lime (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await openSettings(page);
    await page.getByRole("button", { name: /^Journal 0,/ }).click();
    const cadence = page.getByRole("group", { name: "CADENCE" });
    const segment = (name: string) =>
      cadence.getByRole("button", { name, exact: true });
    await expect(segment("24h")).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Auto", "1h", "3h", "6h"])
      await expect(segment(name)).toHaveAttribute("aria-pressed", "false");
    await expect(segment("24h")).toHaveCSS("background-color", lime);
    await expect(segment("24h")).toHaveCSS("color", markerInk);
    await expect(segment("3h")).not.toHaveCSS("background-color", lime);
    await segment("3h").click();
    await expect(segment("3h")).toHaveAttribute("aria-pressed", "true");
    await expect(segment("24h")).toHaveAttribute("aria-pressed", "false");
  });

test("the OPML file input is no Tab stop; Import opens the chooser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openSettings(page);
  const search = page.getByRole("searchbox", { name: "Search feeds" });
  await search.focus();
  const walk: string[] = [];
  for (let step = 0; step < 40; step++) {
    await page.keyboard.press("Tab");
    walk.push(
      await page.evaluate(() => {
        const element = document.activeElement;
        if (!element) return "";
        return `${element.tagName.toLowerCase()}${element instanceof HTMLInputElement ? `[${element.type}]` : ""} ${element.textContent?.trim() ?? ""}`;
      }),
    );
  }
  expect(walk.some((stop) => stop.startsWith("button Import"))).toBe(true);
  expect(walk.filter((stop) => stop.startsWith("input[file]"))).toEqual([]);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await chooser;
});

for (const theme of ["dark", "light"] as const)
  test(`an OPML error and a Destination error print in Alarm (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    const state = await openSettings(page, {
      failImport: true,
      destination: null,
    });
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await (await chooser).setFiles({
      name: "feeds.opml",
      mimeType: "text/xml",
      buffer: Buffer.from("not opml"),
    });
    const opml = page.locator(".opml-report .form-message");
    await expect(opml).toHaveText("That file isn't OPML");
    expect(state.imports).toBe(1);
    await expect(opml).toHaveCSS("color", alarm[theme]);

    const send = page.getByRole("region", { name: "Send to settings" });
    await send.getByRole("textbox").first().fill("http://hooks.example");
    await send.getByRole("button", { name: "Save", exact: true }).click();
    // The URL's own error, tied to its field (#160).
    const message = send.locator("#destination-url-error");
    await expect(message).toHaveText(
      "Use an https:// URL without a username or password.",
    );
    await expect(message).toHaveCSS("color", alarm[theme]);
  });

for (const theme of ["dark", "light"] as const)
  test(`a successful import's message stays neutral (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await openSettings(page);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await (await chooser).setFiles({
      name: "feeds.opml",
      mimeType: "text/xml",
      buffer: Buffer.from("<opml/>"),
    });
    const opml = page.locator(".opml-report .form-message");
    await expect(opml).toHaveText("2 feeds imported.");
    const shown = await opml.evaluate((el) => getComputedStyle(el).color);
    expect([lime, deepMarker, alarm.dark, alarm.light]).not.toContain(shown);
  });

for (const width of [390, 1280])
  for (const theme of ["dark", "light"] as const)
    test(`Settings' quiet text, muted rows and close icons meet contrast at ${width}px (${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await openSettings(page);
      const text = {
        "the row subline": page.locator(".feed-row-copy small").first(),
        "a muted row's title": page
          .locator(".feed-manage-row.muted .feed-row-copy strong")
          .first(),
        "Last Send": page.locator(".destination-status"),
        "Ranking & storage": page.getByText("Ranking & storage"),
      };
      await expect(text["Last Send"]).toContainText("Last Send");
      for (const [name, locator] of Object.entries(text))
        expect(await textContrast(locator), name).toBeGreaterThanOrEqual(4.5);

      await page.getByRole("button", { name: /^Journal 0,/ }).click();
      const drawer = page.getByRole("dialog");
      await animationsFinished(page.locator("html"), { subtree: true });
      for (const label of ["NAME", "TAGS", "CADENCE"])
        expect(
          await textContrast(drawer.getByText(label, { exact: true })),
          label,
        ).toBeGreaterThanOrEqual(4.5);
      expect(
        await textContrast(drawer.getByText("last fetched", { exact: false })),
        "the drawer's fetch line",
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        await textContrast(
          drawer.getByRole("button", { name: "Close feed details" }),
        ),
        "the drawer's close icon",
      ).toBeGreaterThanOrEqual(3);
      await drawer.getByRole("button", { name: "Close feed details" }).click();
      await expect(drawer).toHaveCount(0);

      await page.getByRole("button", { name: "Add feed", exact: true }).click();
      const add = page.getByRole("dialog", { name: "Add feed" });
      await animationsFinished(page.locator("html"), { subtree: true });
      expect(
        await textContrast(add.getByRole("button", { name: "Close add feed" })),
        "Add feed's close icon",
      ).toBeGreaterThanOrEqual(3);
    });

for (const theme of ["dark", "light"] as const)
  test(`Settings' toggles, Save and links follow the control system (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await openSettings(page);
    await page.getByRole("button", { name: /^Journal 0,/ }).click();
    const drawer = page.getByRole("dialog");
    const track = (locator: ReturnType<Page["locator"]>) =>
      locator.evaluate((input) => {
        const box = input.nextElementSibling;
        if (!(box instanceof HTMLElement)) return null;
        const style = getComputedStyle(box);
        return {
          input: getComputedStyle(input).opacity,
          width: box.offsetWidth,
          height: box.offsetHeight,
          radius: style.borderRadius,
          background: style.backgroundColor,
        };
      });
    const visitSite = drawer.getByRole("link", { name: "Visit site" });
    await expect(visitSite).toBeVisible();
    expect([lime, deepMarker]).not.toContain(
      await visitSite.evaluate((el) => getComputedStyle(el).color),
    );
    const drawn = await track(
      drawer.getByRole("checkbox", { name: /Mute feed/ }),
    );
    expect(drawn?.input).toBe("0");
    await drawer.getByRole("button", { name: "Close feed details" }).click();
    await expect(drawer).toHaveCount(0);

    const shortcuts = page.getByRole("checkbox", {
      name: "Letter and symbol shortcuts",
    });
    const showSend = page.getByRole("checkbox", {
      name: "Show the Send action",
    });
    for (const toggle of [shortcuts, showSend]) {
      await expect(toggle).toBeChecked();
      expect(await track(toggle)).toEqual({
        ...drawn,
        background: expect.any(String),
      });
    }
    await shortcuts.focus();
    await page.keyboard.press("Space");
    await expect(shortcuts).not.toBeChecked();

    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toHaveCSS("background-color", lime);
    await expect(save).toHaveCSS("color", markerInk);
    const viewKeys = page.getByRole("button", {
      name: "View keyboard shortcuts",
    });
    await expect(viewKeys).toBeVisible();
    expect([lime, deepMarker]).not.toContain(
      await viewKeys.evaluate((el) => getComputedStyle(el).color),
    );
  });
