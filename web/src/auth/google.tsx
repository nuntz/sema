import {
  createEffect,
  createSignal,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { clearSessionBootstrap, primeSessionBootstrap } from "../api/client";
import type { MeResponse } from "../types";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize(config: {
            client_id: string;
            callback: (response: {
              credential: string;
              /** "auto" when One Tap signed in without a click. */
              select_by?: string;
            }) => void;
            auto_select?: boolean;
          }): void;
          renderButton(
            element: HTMLElement,
            options: Record<string, unknown>,
          ): void;
          prompt(): void;
          disableAutoSelect(): void;
        };
      };
    };
  }
}

export const signedInKey = "sema.signed-in";

function hasSessionFlag(): boolean {
  try {
    return localStorage.getItem(signedInKey) === "1";
  } catch {
    return false;
  }
}

/** Sema's server turned a Google credential away (401). It accepts any Google
 * account, so the token failed validation, never the wrong account (#173). */
export class CredentialRejected extends Error {}

/** Exchanges a Google credential for a session. Each failure throws an Error
 * whose message says what happened and what to do (#173 SI2). */
export async function signInWithCredential(
  credential: string,
  storage?: Pick<Storage, "setItem">,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
    });
  } catch {
    throw new Error(
      "Sema can't reach its server. Check the connection and try again.",
    );
  }
  if (response.status === 401)
    throw new CredentialRejected(
      "Google's sign-in was refused by Sema's server. Try again; if it repeats, this build's Google client ID doesn't match the server's.",
    );
  if (!response.ok)
    throw new Error(
      `Sema's server failed (${response.status}). Try again in a minute.`,
    );
  let bootstrap: MeResponse;
  try {
    bootstrap = (await response.json()) as MeResponse;
  } catch {
    throw new Error("Sema's server sent a reply it couldn't read.");
  }
  try {
    (storage ?? localStorage).setItem(signedInKey, "1");
  } catch {
    // The cookie remains authoritative when persistent browser storage is unavailable.
  }
  primeSessionBootstrap(bootstrap);
}

export async function deleteSession(
  storage?: Pick<Storage, "removeItem">,
): Promise<void> {
  try {
    (storage ?? localStorage).removeItem(signedInKey);
  } catch {
    // The in-memory state below still returns the current page to sign-in.
  }
  clearSessionBootstrap();
  const response = await fetch("/api/session", { method: "DELETE" });
  if (!response.ok && response.status !== 401)
    throw new Error("Sema could not end the session.");
}

/** Why App signs out: the user asked, or a request found the session
 * lapsed; "lapsed-keep" when that request was a Keep, which was lost with it
 * (#207). Only "requested" turns One Tap's auto-select off. */
export type SignOutReason = "requested" | "lapsed" | "lapsed-keep";

type Lapse = "session" | "keep";

const lapsedCopy: Record<Lapse, string> = {
  session: "Your session ended. Sign in again.",
  keep: "Your session ended, so this Keep wasn’t saved. Sign in to keep reading.",
};

/** The lapse each sign-out tells of; a requested one tells of none. */
const lapseOf: Record<SignOutReason, Lapse | undefined> = {
  requested: undefined,
  lapsed: "session",
  "lapsed-keep": "keep",
};
const scriptFailedCopy =
  "Google Sign-In couldn't load. Check the connection or a content blocker, then retry.";

export function AuthGate(props: {
  children: (signOut: (reason: SignOutReason) => void) => JSX.Element;
  /** Called with each change of state, and the first: the installed app's
   * bar tint follows it. */
  onSignedInChange: (signedIn: boolean) => void;
}) {
  const clientID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const [signedIn, setSignedIn] = createSignal(hasSessionFlag());
  const [ready, setReady] = createSignal(false);
  const [error, setError] = createSignal("");
  // The lapse line shares the error's slot; an error replaces it.
  const [shownLapse, setShownLapse] = createSignal<Lapse>();
  const lapseLine = () => {
    const shown = shownLapse();
    return shown ? lapsedCopy[shown] : "";
  };
  createEffect(() => props.onSignedInChange(signedIn()));
  const [scriptFailed, setScriptFailed] = createSignal(false);
  let button: HTMLDivElement | undefined;
  let script: HTMLScriptElement | undefined;
  let scriptLoading = false;
  // Off for the rest of the page load once the server refuses a token One Tap
  // picked, so a lapse can't loop through it (#173).
  let autoSelect = true;
  // Google's script waits for a sign-out's DELETE, so One Tap can't sign in
  // while the old session is still being ended.
  let sessionEnded: Promise<unknown> = Promise.resolve();
  // Why the session last lapsed, for the line shown once the sign-in screen
  // is up; undefined after a requested sign-out.
  let pendingLapse: Lapse | undefined;

  const fail = (message: string) => {
    setShownLapse();
    setError(message);
  };

  const accept = async (credential: string, auto: boolean) => {
    setError("");
    try {
      await signInWithCredential(credential);
      setShownLapse();
      setSignedIn(true);
    } catch (caught) {
      fail(caught instanceof Error ? caught.message : "Google Sign-In failed.");
      if (auto && autoSelect && caught instanceof CredentialRejected) {
        autoSelect = false;
        configure();
      }
    }
  };

  const configure = () =>
    window.google?.accounts.id.initialize({
      client_id: clientID,
      callback: (response) =>
        void accept(response.credential, response.select_by === "auto"),
      auto_select: autoSelect,
    });

  const initialize = () => {
    if (!window.google) return;
    configure();
    if (signedIn()) return;
    if (button)
      window.google.accounts.id.renderButton(button, {
        theme: "filled_black",
        size: "large",
        shape: "rectangular",
        width: 260,
      });
    setReady(true);
    window.google.accounts.id.prompt();
  };

  // Injects Google's script, again on Retry or a sign-out that finds it
  // missing; a failure says so and offers Retry in the button's place (#173).
  const loadScript = () => {
    script?.remove();
    scriptLoading = true;
    setScriptFailed(false);
    setError("");
    setReady(false);
    const next = document.createElement("script");
    next.src = "https://accounts.google.com/gsi/client";
    next.async = true;
    next.onload = () => {
      scriptLoading = false;
      void sessionEnded.then(initialize);
    };
    next.onerror = () => {
      scriptLoading = false;
      setScriptFailed(true);
      fail(scriptFailedCopy);
      setReady(true);
    };
    script = next;
    document.head.append(next);
  };

  onMount(() => {
    if (!clientID) {
      setError("VITE_GOOGLE_CLIENT_ID is not configured.");
      setReady(true);
      return;
    }
    loadScript();
    onCleanup(() => script?.remove());
  });

  // Once per session, however many requests found it lapsed. Only the
  // user's own Sign out stops One Tap signing straight back in (#173).
  const signOut = (reason: SignOutReason) => {
    if (!signedIn()) {
      // A Keep lost in the same lapse as another request still says so.
      if (reason === "lapsed-keep" && pendingLapse) {
        pendingLapse = "keep";
        if (shownLapse()) setShownLapse("keep");
      }
      return;
    }
    if (reason === "requested") window.google?.accounts.id.disableAutoSelect();
    setSignedIn(false);
    setReady(false);
    setError("");
    setShownLapse();
    pendingLapse = lapseOf[reason];
    // A script that failed while signed in loads again below; until then
    // the slot shows busy, not a Retry with nothing said.
    setScriptFailed(false);
    // Set once the line's live region is on the page, so it's announced.
    if (pendingLapse)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!signedIn() && !error() && pendingLapse)
            setShownLapse(pendingLapse);
        }),
      );
    sessionEnded = deleteSession().catch(() => undefined);
    void sessionEnded.then(() => {
      if (window.google) initialize();
      else if (!scriptLoading) loadScript();
    });
  };

  return (
    <Show
      when={signedIn()}
      fallback={
        <main class="signin-shell">
          <section class="signin-card">
            <div class="signin-mark">
              <img src="/sema-mark.svg" alt="" aria-hidden="true" />
            </div>
            <h1>Sema</h1>
            <Show
              when={scriptFailed()}
              fallback={
                // biome-ignore lint/a11y/useSemanticElements: Google renders its button into this div; it names the slot only while busy, not a form fieldset.
                <div
                  ref={button}
                  class="google-button"
                  role="group"
                  aria-busy={!ready()}
                  aria-label={ready() ? undefined : "Loading Google Sign-In"}
                />
              }
            >
              {/* on:click, not onClick: delegation would touch window as the
                  module loads, and google.test.ts imports it under node. */}
              <button
                type="button"
                class="signin-retry"
                on:click={() => loadScript()}
              >
                Retry
              </button>
            </Show>
            <div class="signin-message">
              <Show
                when={error()}
                fallback={
                  <p class="signin-reason" role="status">
                    {lapseLine()}
                  </p>
                }
              >
                <p class="signin-error" role="alert">
                  {error()}
                </p>
              </Show>
            </div>
          </section>
        </main>
      }
    >
      {props.children(signOut)}
    </Show>
  );
}
