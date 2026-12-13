import { expect, type Locator, type Page } from "@playwright/test";

/** Opens a cell's Item the way a reader does, by clicking its title, away from
 * the Play control centred on a video's photo. */
export async function clickCellTitle(cell: Locator) {
  const main = cell.locator(".cell-main");
  const [mainBox, titleBox] = await Promise.all([
    main.boundingBox(),
    cell.locator(".cell-copy h2").boundingBox(),
  ]);
  if (!mainBox || !titleBox) throw new Error("Missing cell bounds");
  await main.click({
    position: { x: titleBox.x - mainBox.x + 4, y: titleBox.y - mainBox.y + 4 },
  });
}

/** The full app over one mocked Item, focused on its cell. */
export async function openGrid(
  page: Page,
  kind = "image",
  tag = false,
  size = "M",
  options: {
    story?: boolean;
    /** A second Item: the same kind, or an article that is not a Video Item. */
    second?: boolean | "article";
    /** A third article after the second, so a step can tell one Next from two. */
    third?: boolean;
    /** The article body's markup, in place of a paragraph and two images. */
    body?: string;
    /** The Feed's name, in place of "Daily". */
    feedTitle?: string;
    /** The Send action's label, as the user named their Destination. */
    sendLabel?: string;
    read?: boolean;
    /** Every Item Kept, and so Unkept, with an Undo, from the live grid too. */
    kept?: boolean;
    external?: boolean;
    order?: string;
    /** The Item's Lead Image, in place of the fixture's first image. */
    lead?: {
      media_url: string;
      media_variants?: unknown[];
      /** The stored size, in place of 1600×1000. */
      media_w?: number;
      media_h?: number;
    };
  } = {},
) {
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  const item = {
    item_id: "peek",
    feed_id: "daily",
    feed_title: options.feedTitle ?? "Daily",
    url:
      kind === "youtube"
        ? "https://youtu.be/dQw4w9WgXcQ"
        : "https://example.com/peek",
    title: "Image article",
    summary: "An article with images",
    published_ts: new Date().toISOString(),
    fetched_ts: new Date().toISOString(),
    has_body: kind !== "video",
    body_url: "/archive/peek.html",
    media_url: kind === "body" ? undefined : "/media/e2e/lightbox-images/1.svg",
    media_type: kind === "video" ? "video" : "image",
    media_w: 1600,
    media_h: 1000,
    extract_quality: 0.8,
    score: 0.5,
    size,
    read: options.read ?? false,
    connector: options.external ? "reddit" : "rss",
    external_url: options.external ? "https://v.redd.it/example" : undefined,
    signal: 0,
    hearted: options.kept ?? false,
    archived: options.kept,
    ...options.lead,
  };
  const mutations: string[] = [];
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith("/api/")) {
      await route.continue();
      return;
    }
    if (route.request().method() !== "GET") {
      mutations.push(path);
      await route.fulfill({ status: 204 });
    } else if (path === "/api/me") {
      await route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            order_pref: options.order ?? "interest",
            tag_pref: tag ? "design" : "",
            heart_count: 0,
          },
          send_label: options.sendLabel,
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
    } else if (path === "/api/items" || path === "/api/archive")
      await route.fulfill({
        json: {
          items: [
            item,
            ...(options.second
              ? [
                  {
                    ...item,
                    item_id: "other",
                    title: "Other image",
                    media_url: "/media/e2e/lightbox-images/2.svg",
                    ...(options.second === "article"
                      ? {
                          url: "https://example.com/other",
                          title: "Other article",
                        }
                      : {}),
                  },
                ]
              : []),
            ...(options.third
              ? [
                  {
                    ...item,
                    item_id: "third",
                    url: "https://example.com/third",
                    title: "Third article",
                    media_url: "/media/e2e/lightbox-images/3.svg",
                  },
                ]
              : []),
          ],
          next_cursor: null,
        },
      });
    else if (path === "/api/stories")
      await route.fulfill({
        json: {
          stories: options.story
            ? [
                {
                  story_id: "peek-story",
                  source_count: 2,
                  order_key: 1,
                  size,
                  items: [
                    { ...item, story_id: "peek-story" },
                    {
                      ...item,
                      item_id: "headline",
                      feed_id: "other",
                      feed_title: "Wire",
                      title: "Another headline",
                      media_url: "/media/e2e/lightbox-images/2.svg",
                      story_id: "peek-story",
                    },
                  ],
                },
              ]
            : [],
        },
      });
    else if (path === "/api/feeds")
      // A remembered Tag no Feed carries lapses (#103), so the Tag has its Feed.
      await route.fulfill({
        json: {
          feeds: tag
            ? [
                {
                  feed_id: "daily",
                  title: "Daily",
                  url: "https://example.com/feed",
                  tags: ["design"],
                },
              ]
            : [],
        },
      });
    else await route.fulfill({ json: item });
  });
  await page.route("**/archive/peek.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body:
        options.body ??
        '<p>Article body</p><img src="/media/e2e/lightbox-images/2.svg" width="1600" height="1000" alt="Second"><img src="/media/e2e/lightbox-images/3.svg" width="1600" height="1000" alt="Third">',
    }),
  );
  await page.goto("/");
  if (options.read)
    await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  // Chrono order shows no Story, so its Lead is a plain cell there.
  const cell = page.locator(
    options.story && options.order !== "chrono"
      ? '[data-story-id="peek-story"]'
      : '[data-item-id="peek"]',
  );
  await expect(cell).toBeVisible();
  await cell.locator(".cell-main, .story-lead").first().focus();
  return { cell, mutations };
}
