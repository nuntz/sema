import { expect, test } from "./test";

// Why the e2e server sends no-store: vite.config.ts, `server.headers` (#168).
test("the e2e server lets the browser cache nothing", async ({ page }) => {
  const responses: { path: string; cacheControl: string | undefined }[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.hostname === "127.0.0.1")
      responses.push({
        path: url.pathname,
        cacheControl: response.headers()["cache-control"],
      });
  });
  await page.goto("/e2e/header-fixture.html?view=reader");
  await page.locator("#reader-last-line").waitFor();
  // The page, its modules, prebundled dependencies and images each take their
  // own path through Vite.
  for (const part of [
    "/e2e/header-fixture.html",
    "/src/ui/Reader.tsx",
    "/node_modules/.vite/deps/solid-js.js",
    "/media/e2e/lightbox-images/1.svg",
  ])
    await expect.poll(() => responses.map(({ path }) => path)).toContain(part);
  expect(
    responses.filter(({ cacheControl }) => cacheControl !== "no-store"),
  ).toEqual([]);
});
