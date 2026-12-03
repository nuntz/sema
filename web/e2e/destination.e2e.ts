import type { Destination, SendResult } from "../src/types";
import { compactHeaderMaxWidth, phoneViewportMaxWidth } from "../src/viewport";
import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";

// Send to… (#160): the Destination form can be set up, tested and verified
// from the page alone, its errors sit on their fields, and Remove asks first.

const savedHint = "Saved · enter a new one to replace it";
const urlError = "Use an https:// URL without a username or password.";

type PingReply = { status?: number; json: SendResult | { error: string } };

/** The App's Settings over a stubbed Destination, with every request to it
 * logged in order. `pings` answers each Send test in turn. */
async function openDestination(
  page: Page,
  options: { stored?: Partial<Destination> | null; pings?: PingReply[] } = {},
) {
  await openGrid(page, "image", false, "M", {
    sendLabel:
      options.stored === null ? undefined : (options.stored?.label ?? "Send"),
  });
  let stored: Destination | null =
    options.stored === null
      ? null
      : {
          url: "https://hooks.example/sema",
          label: "Send",
          enabled: true,
          secret_set: true,
          ...options.stored,
        };
  const pings = [...(options.pings ?? [])];
  const state = {
    requests: [] as string[],
    puts: [] as Record<string, unknown>[],
  };
  await page.route("**/api/destination**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    state.requests.push(`${request.method()} ${path}`);
    if (path === "/api/destination/ping") {
      const reply = pings.shift() ?? {
        json: { outcome: "sent", status: 204 },
      };
      if (stored && "outcome" in reply.json)
        stored = {
          ...stored,
          last_status: String(reply.json.status ?? reply.json.reason),
          last_delivery_at: new Date().toISOString(),
        };
      return route.fulfill({ status: reply.status ?? 200, json: reply.json });
    }
    if (request.method() === "PUT") {
      const body = request.postDataJSON();
      state.puts.push(body);
      stored = {
        ...stored,
        url: body.url,
        label: body.label,
        enabled: body.enabled,
        secret_set: true,
      };
      return route.fulfill({ json: stored });
    }
    if (request.method() === "DELETE") {
      stored = null;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: stored });
  });
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  const section = page.getByRole("region", { name: "Send to settings" });
  await expect(section).toBeVisible();
  // The form seeds itself from the stored Destination once it arrives.
  await expect(section.getByLabel("URL")).toHaveValue(stored?.url ?? "");
  return { section, state };
}

const field = (page: Page, name: "URL" | "Secret") =>
  page
    .getByRole("region", { name: "Send to settings" })
    .getByLabel(name, { exact: true });

/** Asserts `name`'s field carries `message` as its error, and has focus. */
async function expectFieldError(
  page: Page,
  name: "URL" | "Secret",
  message: string,
) {
  const input = field(page, name);
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAccessibleDescription(message);
  const id = await input.getAttribute("aria-describedby");
  const error = page.locator(`[id="${id}"]`);
  await expect(error).toHaveText(message);
  await expect(error).toHaveClass(/\berror\b/);
  await expect(input).toBeFocused();
}

async function expectNoFieldError(page: Page, name: "URL" | "Secret") {
  const input = field(page, name);
  await expect(input).not.toHaveAttribute("aria-invalid", "true");
  await expect(input).not.toHaveAttribute("aria-describedby");
}

test("Generate, Copy, then Save: the PUT carries the secret, the field returns to its placeholder and the grid offers Send", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.clock.install();
  const { section, state } = await openDestination(page, { stored: null });

  // The page says how a Destination checks a Send, and where the rest is.
  const recipe = section.getByRole("link", { name: /how to check/i });
  await expect(recipe).toHaveAttribute(
    "href",
    "https://github.com/nuntz/sema/blob/master/docs/send.md",
  );
  await expect(section).toContainText(
    "so your Destination can check it came from you",
  );
  await expect(section).toContainText("HMAC-SHA256");

  await field(page, "URL").fill("https://hooks.example/sema");
  await section.getByLabel("Button label").fill("Reading list");
  await expect(section.getByRole("button", { name: "Copy" })).toHaveCount(0);
  await section.getByRole("button", { name: "Generate" }).click();
  const secret = field(page, "Secret");
  await expect(secret).toHaveAttribute("type", "text");
  await expect(secret).toHaveValue(/^[0-9a-f]{64}$/);
  const generated = await secret.inputValue();
  await expect(section).toContainText(
    "Copy it now. Once saved, Sema can’t show it again.",
  );

  // Frozen from here, so "Copied" lasts exactly as long as its timer says.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  const copy = section.getByRole("button", { name: /^Cop(y|ied)$/ });
  await copy.click();
  await expect(copy).toHaveText("Copied");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(generated);
  await page.clock.runFor(1_900);
  await expect(copy).toHaveText("Copied");
  await page.clock.runFor(200);
  await expect(copy).toHaveText("Copy");

  await section.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(() => state.puts)
    .toEqual([
      {
        url: "https://hooks.example/sema",
        label: "Reading list",
        enabled: true,
        secret: generated,
      },
    ]);
  await expect(secret).toHaveValue("");
  await expect(secret).toHaveAttribute("placeholder", savedHint);
  await expect(secret).toHaveAttribute("type", "password");
  await expect(section.getByRole("button", { name: "Copy" })).toHaveCount(0);
  await expect(section).not.toContainText("Copy it now");

  // Back on the grid, the Item's actions offer Send under its new label.
  await expect(section.getByRole("button", { name: "Save" })).toBeFocused();
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await expect(page.locator(".feeds-view")).toHaveCount(0);
  await page.locator('[data-item-id="peek"] .cell-main').focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page
      .getByRole("dialog", { name: "Actions for Image article" })
      .getByRole("button", { name: "Reading list", exact: true }),
  ).toBeVisible();
});

test("each validation error sits on its field, takes focus, and clears on input", async ({
  page,
}) => {
  const { section, state } = await openDestination(page, { stored: null });
  const save = section.getByRole("button", { name: "Save" });

  await save.click();
  await expectFieldError(page, "URL", urlError);
  await field(page, "URL").pressSequentially("https://hooks.example/sema");
  await expectNoFieldError(page, "URL");

  await save.click();
  await expectFieldError(page, "Secret", "Enter or generate a secret.");
  await field(page, "Secret").pressSequentially("short");
  await expectNoFieldError(page, "Secret");

  await save.click();
  await expectFieldError(page, "Secret", "Secrets need 32 to 256 characters.");
  // A generated secret is an edit of the field too.
  await section.getByRole("button", { name: "Generate" }).click();
  await expectNoFieldError(page, "Secret");

  // A credential in the URL is refused before anything is sent.
  await field(page, "URL").fill("https://user:pw@hooks.example/sema");
  await save.click();
  await expectFieldError(page, "URL", urlError);
  expect(state.requests).toEqual(["GET /api/destination"]);
  // The label's maxlength stops typing at 24, so it never needs a message.
  await expect(section.getByLabel("Button label")).toHaveAttribute(
    "maxlength",
    "24",
  );
});

test("Send test words each outcome plainly, success politely and failures assertively", async ({
  page,
}) => {
  const { section } = await openDestination(page, {
    pings: [
      { json: { outcome: "sent", status: 204 } },
      { json: { outcome: "failed", status: 500 } },
      { json: { outcome: "failed", reason: "timeout" } },
      { status: 429, json: { error: "too many sends" } },
    ],
  });
  const sendTest = section.getByRole("button", { name: "Send test" });
  const polite = section.getByRole("status");
  const assertive = section.locator('[aria-live="assertive"]');

  await sendTest.click();
  await expect(polite).toHaveText(
    "Your Destination accepted the test · HTTP 204.",
  );
  await expect(assertive).toHaveText("");
  await expect(section.locator(".destination-status")).toHaveText(
    "Last Send: accepted · just now",
  );

  await sendTest.click();
  await expect(assertive).toHaveText(
    "Your Destination answered HTTP 500, so the test didn’t land.",
  );
  await expect(assertive).toHaveClass(/\berror\b/);
  await expect(polite).toHaveText("");
  await expect(section.locator(".destination-status")).toHaveText(
    "Last Send: HTTP 500 · just now",
  );

  await sendTest.click();
  await expect(assertive).toHaveText(
    "Your Destination didn’t answer within 10 seconds.",
  );
  await expect(section.locator(".destination-status")).toHaveText(
    "Last Send: no answer · just now",
  );

  await sendTest.click();
  await expect(assertive).toHaveText(
    "That’s 60 Sends this hour. Try again later.",
  );
});

test("Send test with unsaved edits saves them first, then tests the new URL, and an invalid form sends nothing", async ({
  page,
}) => {
  const { section, state } = await openDestination(page);
  const sendTest = section.getByRole("button", { name: "Send test" });

  await field(page, "URL").fill("http://hooks.example/new");
  await sendTest.click();
  await expectFieldError(page, "URL", urlError);
  expect(state.requests).toEqual(["GET /api/destination"]);

  await field(page, "URL").fill("https://hooks.example/new");
  await sendTest.click();
  await expect(section.getByRole("status")).toHaveText(
    "Your Destination accepted the test · HTTP 204.",
  );
  await expect
    .poll(() => state.requests)
    .toEqual([
      "GET /api/destination",
      "PUT /api/destination",
      "POST /api/destination/ping",
      "GET /api/destination",
    ]);
  expect(state.puts).toEqual([
    { url: "https://hooks.example/new", label: "Send", enabled: true },
  ]);

  // Saved now, so the next test goes straight out.
  await sendTest.click();
  await expect.poll(() => state.requests.length).toBe(6);
  expect(state.requests.slice(4)).toEqual([
    "POST /api/destination/ping",
    "GET /api/destination",
  ]);
});

test("Remove asks first, then removes the Destination and focuses the URL field", async ({
  page,
}) => {
  const { section, state } = await openDestination(page);
  const question = "Remove the Destination? Its secret can’t be recovered.";

  await section.getByRole("button", { name: "Remove" }).click();
  const confirm = section.getByRole("group", { name: question });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(state.requests).toEqual(["GET /api/destination"]);

  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Remove" })).toBeFocused();

  await page.keyboard.press("Enter");
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect.poll(() => state.requests).toContain("DELETE /api/destination");
  await expect(page.locator(".link-toast")).toHaveText("Destination removed");
  await expect(field(page, "URL")).toBeFocused();
  await expect(field(page, "URL")).toHaveValue("");
  await expect(section.getByRole("button", { name: "Remove" })).toHaveCount(0);
});

// Every width the view switches at, in both themes, with touch below the
// phone edge and a mouse from it, holding a 2000-character Destination URL.
const widths = [
  320,
  390,
  phoneViewportMaxWidth - 1,
  phoneViewportMaxWidth,
  compactHeaderMaxWidth - 1,
  compactHeaderMaxWidth,
  1280,
  1440,
];

for (const width of widths) {
  const touch = width < phoneViewportMaxWidth;
  for (const theme of ["dark", "light"] as const) {
    test.describe(`at ${width}px in ${theme} with ${touch ? "touch" : "a mouse"}`, () => {
      test.use({ hasTouch: touch });

      test("a 2000-character URL stays inside the form, and its targets fit the pointer", async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        const url = `https://hooks.example/${"a".repeat(2000 - 22)}`;
        expect(url).toHaveLength(2000);
        const { section } = await openDestination(page, { stored: { url } });
        await expect
          .poll(() =>
            page.evaluate(() => matchMedia("(pointer: coarse)").matches),
          )
          .toBe(touch);

        // Show every optional part: the revealed secret with Copy and its
        // hint, a field error, and the Remove question.
        await section.getByRole("button", { name: "Generate" }).click();
        await expect(
          section.getByRole("button", { name: "Copy" }),
        ).toBeVisible();
        await section.getByRole("button", { name: "Remove" }).click();
        await expect(section.getByRole("group")).toBeVisible();

        await expect
          .poll(() =>
            section.evaluate((element) => {
              const form = element.querySelector("form");
              if (!form) return "no form";
              const box = form.getBoundingClientRect();
              const outside = [
                ...element.querySelectorAll("form, form *, p, a"),
              ].filter((node) => {
                const rect = node.getBoundingClientRect();
                return (
                  rect.width > 0 &&
                  (rect.left < 0 ||
                    rect.right > innerWidth ||
                    (node.closest("form") &&
                      (rect.left < box.left - 0.5 ||
                        rect.right > box.right + 0.5)))
                );
              });
              return {
                outside: outside.map((node) => node.outerHTML.slice(0, 60)),
                page: document.documentElement.scrollWidth <= innerWidth,
                view: [...document.querySelectorAll(".feeds-view")].every(
                  (view) => view.scrollWidth <= view.clientWidth,
                ),
              };
            }),
          )
          .toEqual({ outside: [], page: true, view: true });

        // Touch takes 44px targets; a mouse keeps the 34px controls.
        await expect
          .poll(() =>
            section.evaluate(
              (element, touch) =>
                [
                  ...element.querySelectorAll(
                    `form input:not([type='checkbox']), form button${touch ? ", .destination-toggle" : ""}`,
                  ),
                ].map((node) =>
                  Math.round(node.getBoundingClientRect().height),
                ),
              touch,
            ),
          )
          .toEqual(Array(touch ? 9 : 8).fill(touch ? 44 : 34));
      });
    });
  }
}
