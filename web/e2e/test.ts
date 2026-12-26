import { writeFile } from "node:fs/promises";
import { type BrowserContext, test as base, type Page } from "@playwright/test";

export * from "@playwright/test";

// SEMA_E2E_STRESS=resize delays every ResizeObserver callback, in order, so a
// test that reads layout before the app has reacted to a resize fails on
// demand rather than on one CI run in thirty (#57). CI runs it as
// e2e-stress-resize.
// SEMA_E2E_STRESS=animation plays every animation at a tenth of its speed, so
// a test that measures before one finishes fails on demand (#62); wait with
// animationsFinished (./animations). It slows the document timeline, and with
// it requestAnimationFrame timestamps, which bun run lint keeps app code from
// reading (biome-plugins/no-frame-timestamp.grit, #63). CI runs it as
// e2e-stress-animation.
const stress = process.env.SEMA_E2E_STRESS;
if (stress && stress !== "resize" && stress !== "animation")
  throw new Error(
    `Unknown SEMA_E2E_STRESS "${stress}"; use "resize" or "animation".`,
  );

// SEMA_E2E_CONSOLE=1 prints every page's console output beside the test's, so
// a console.log added to app code while diagnosing shows up without wiring
// page.on("console") into the spec (#58).
const forwardConsole = process.env.SEMA_E2E_CONSOLE === "1";

// A failed test gets a "requests" attachment listing every request its pages
// made, in order, each with its time since the test started, the page that
// asked (referer) and its frame, so the uploaded results of a CI-only failure
// show which page made a request (#67). Vite's own module and style requests
// are left out. A failed request is logged with its error too.
function logRequests(context: BrowserContext): string[] {
  const log: string[] = [];
  const start = Date.now();
  context.on("requestfailed", (request) => {
    log.push(
      `+${Date.now() - start}ms FAILED ${request.failure()?.errorText ?? "unknown"} ${request.url()}`,
    );
  });
  context.on("request", (request) => {
    const type = request.resourceType();
    const url = new URL(request.url());
    if (
      (type === "script" || type === "stylesheet") &&
      url.hostname === "127.0.0.1"
    )
      return;
    let frame: string;
    try {
      frame = request.frame().url();
    } catch {
      frame = "none (service worker)";
    }
    log.push(
      `+${Date.now() - start}ms ${request.method()} ${type} ${url.href} referer=${request.headers().referer ?? "none"} frame=${frame}`,
    );
  });
  return log;
}

function delayResizeObservers(ms: number) {
  const Native = window.ResizeObserver;
  window.ResizeObserver = class extends Native {
    constructor(callback: ResizeObserverCallback) {
      super((entries, observer) =>
        setTimeout(() => callback(entries, observer), ms),
      );
    }
  };
}

// Chromium only (playwright.config.ts runs Desktop Chrome); the rate holds
// across navigations. A page may close before its session opens.
async function slowAnimations(page: Page) {
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Animation.enable");
    await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
  } catch (error) {
    if (!page.isClosed()) throw error;
  }
}

// A test that passes after using more than this share of its timeout fails,
// so a test creeping toward its timeout fails in every run, with its
// duration, rather than as a timeout on a busy machine (#65). In two CI runs
// of every leg, no test used more than 25% of its timeout, so a test fails
// here only once it runs twice as long as the slowest does today. It reads
// testInfo.duration, the span the timeout covers: fixture setup, beforeEach
// hooks and the test, not afterEach hooks or teardown.
const maxTimeoutShare = 0.5;

function formatSeconds(ms: number) {
  return `${(ms / 1000).toFixed(1)}s`;
}

// A goto is aborted (net::ERR_ABORTED) when the page it leaves starts a
// history traversal of its own mid-load. Closing an Overlay pops its entry
// (src/ui/overlay-history.ts), and a resize that hides one closes it, but the
// page handles the resize only after setViewportSize returns: a spec that
// resized and then navigated raced that pop (#116). Every page counts the
// traversals it starts and has yet to land; goto waits for them, and retries
// once when the page started one during an aborted load. Any other abort
// fails the step as before.
function countTraversals() {
  let started = 0;
  let pending = 0;
  const back = history.back.bind(history);
  const go = history.go.bind(history);
  history.back = () => {
    started++;
    pending++;
    back();
  };
  history.go = (delta?: number) => {
    if (delta) {
      started++;
      pending++;
    }
    go(delta);
  };
  addEventListener("popstate", () => {
    if (pending > 0) pending--;
  });
  Object.defineProperty(window, "__semaTraversals", {
    get: () => ({ started, pending }),
  });
}

function gotoAfterTraversals(page: Page) {
  const goto = page.goto.bind(page);
  const traversals = async () =>
    page.url() === "about:blank"
      ? { started: 0, pending: 0 }
      : page
          .evaluate(
            () =>
              (
                window as {
                  __semaTraversals?: { started: number; pending: number };
                }
              ).__semaTraversals ?? { started: 0, pending: 0 },
          )
          .catch(() => ({ started: 0, pending: 0 }));
  const landed = async () => {
    if (page.url() !== "about:blank")
      await page.waitForFunction(
        () =>
          !(window as { __semaTraversals?: { pending: number } })
            .__semaTraversals?.pending,
      );
    return (await traversals()).started;
  };
  page.goto = (async (url, options) => {
    const before = await landed();
    try {
      return await goto(url, options);
    } catch (error) {
      if (
        !String(error).includes("net::ERR_ABORTED") ||
        (await traversals()).started === before
      )
        throw error;
      await landed();
      return goto(url, options);
    }
  }) as Page["goto"];
}

// Specs import `test` from here, so every page, popups included, runs under
// the stress mode and console forwarding when they are set, waits out its own
// history traversals before a goto, attaches the request log when they fail,
// and fails past maxTimeoutShare.
export const test = base.extend<{ stressMode: undefined }>({
  stressMode: [
    async ({ context }, use, testInfo) => {
      await context.addInitScript(countTraversals);
      for (const page of context.pages()) gotoAfterTraversals(page);
      context.on("page", gotoAfterTraversals);
      if (stress === "resize")
        await context.addInitScript(delayResizeObservers, 100);
      if (stress === "animation") {
        // Waiting out animations at a tenth of their speed takes the test that
        // opens the reader six times to 22s in CI, three quarters of a 30s
        // timeout, and the next slowest to 14s (#63, #65). Tripled, no test
        // here uses more than a quarter of its timeout, as in the other legs,
        // and maxTimeoutShare still fails one that creeps past 45s. A test
        // that sets its own timeout replaces the tripled one.
        testInfo.setTimeout(testInfo.timeout * 3);
        await Promise.all(context.pages().map(slowAnimations));
        context.on("page", (page) => void slowAnimations(page));
      }
      if (forwardConsole)
        context.on("console", (message) =>
          console.log(
            `[page ${message.type()}] ${testInfo.titlePath.at(-1)}: ${message.text()}`,
          ),
        );
      const requests = logRequests(context);
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus) {
        // Written to the output directory, which CI uploads on failure; a
        // body attachment would reach only the reporters.
        const path = testInfo.outputPath("requests.txt");
        await writeFile(path, `${requests.join("\n")}\n`);
        await testInfo.attach("requests", { path, contentType: "text/plain" });
        // Chromium fails a request this way when it can't allocate shared
        // memory, which Playwright puts in /tmp. The header fixture used to
        // fill it (vite.config.ts, `server.headers`, #168); if this prints
        // again, find out what fills /tmp now.
        if (
          requests.some((line) => line.includes("ERR_INSUFFICIENT_RESOURCES"))
        )
          console.error(
            `${testInfo.titlePath.join(" › ")}: Chrome refused requests with net::ERR_INSUFFICIENT_RESOURCES, which means /tmp, where its shared memory lives, was full. Check df -h /tmp and free some before chasing the spec.`,
          );
      }
      if (
        testInfo.status === "passed" &&
        testInfo.timeout > 0 &&
        testInfo.duration > testInfo.timeout * maxTimeoutShare
      )
        throw new Error(
          `${testInfo.titlePath.join(" › ")} took ${formatSeconds(testInfo.duration)} of its ${formatSeconds(testInfo.timeout)} timeout${stress ? ` under SEMA_E2E_STRESS=${stress}` : ""}, more than ${100 * maxTimeoutShare}%; see CODING_STANDARDS.md → Flaky tests.`,
        );
    },
    { auto: true },
  ],
});
