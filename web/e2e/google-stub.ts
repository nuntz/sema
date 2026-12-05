import type { Page } from "./test";

/** What the app asked of Google's script, in order. */
export type GoogleCall =
  | { name: "initialize"; client_id: string; auto_select?: boolean }
  | { name: "renderButton"; options: Record<string, unknown> }
  | { name: "prompt" }
  | { name: "disableAutoSelect" };

// Stands in for https://accounts.google.com/gsi/client: it records each call,
// keeps initialize's callback for signIn, and renderButton draws one
// focusable placeholder of the requested width in place of Google's iframe.
function googleScript() {
  type Stub = { calls: unknown[]; callback?: (response: unknown) => void };
  const target = window as unknown as { __gsi?: Stub; google?: unknown };
  target.__gsi ??= { calls: [] };
  const gsi = target.__gsi;
  target.google = {
    accounts: {
      id: {
        initialize(config: {
          client_id: string;
          auto_select?: boolean;
          callback: (response: unknown) => void;
        }) {
          gsi.calls.push({
            name: "initialize",
            client_id: config.client_id,
            auto_select: config.auto_select,
          });
          gsi.callback = config.callback;
        },
        renderButton(element: HTMLElement, options: { width: number }) {
          gsi.calls.push({ name: "renderButton", options });
          const button = document.createElement("div");
          button.className = "gsi-stub-button";
          button.setAttribute("role", "button");
          button.tabIndex = 0;
          button.textContent = "Sign in with Google";
          button.style.cssText = `width:${options.width}px;height:40px;background:#131314;color:#e3e3e3`;
          element.replaceChildren(button);
        },
        prompt() {
          gsi.calls.push({ name: "prompt" });
        },
        disableAutoSelect() {
          gsi.calls.push({ name: "disableAutoSelect" });
        },
      },
    },
  };
}

/** Serves the stub in place of Google's script. The first `failures` loads
 * fail as a blocked or offline script would; while `hold` is set, a load
 * waits for `release`. */
export async function stubGoogle(
  page: Page,
  { failures = 0, hold = false } = {},
) {
  let failing = failures;
  let release: () => void = () => undefined;
  let held = hold
    ? new Promise<void>((resolve) => {
        release = resolve;
      })
    : Promise.resolve();
  let loads = 0;
  await page.route("https://accounts.google.com/gsi/client", async (route) => {
    loads++;
    if (failing > 0) {
      failing--;
      return route.abort();
    }
    await held;
    return route.fulfill({
      contentType: "text/javascript",
      body: `(${googleScript.toString()})();`,
    });
  });
  return {
    loads: () => loads,
    /** Lets a held load, and every later one, through. */
    release: () => {
      held = Promise.resolve();
      release();
    },
    calls: () =>
      page.evaluate(
        () =>
          ((window as unknown as { __gsi?: { calls: unknown[] } }).__gsi
            ?.calls ?? []) as GoogleCall[],
      ),
    /** Hands the app a credential, as Google does once the user picks an
     * account (`btn`) or One Tap picks it for them (`auto`). */
    signIn: (selectBy: "btn" | "auto" = "btn") =>
      page.evaluate((selectBy) => {
        const gsi = (
          window as unknown as {
            __gsi?: { callback?: (response: unknown) => void };
          }
        ).__gsi;
        if (!gsi?.callback) throw new Error("initialize was never called");
        gsi.callback({ credential: "google-id-token", select_by: selectBy });
      }, selectBy),
  };
}
