import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSessionBootstrap } from "../api/client";
import {
  CredentialRejected,
  deleteSession,
  signedInKey,
  signInWithCredential,
} from "./google";

afterEach(() => {
  clearSessionBootstrap();
  vi.unstubAllGlobals();
});

describe("Google session exchange", () => {
  it("stores only the signed-in flag after the backend accepts the credential", async () => {
    const request = vi.fn(async () =>
      Response.json({
        profile: { email: "reader@example.com", order_pref: "interest" },
        signal_count: 0,
        heart_count: 0,
        model: {},
      }),
    );
    const storage = { setItem: vi.fn() };
    vi.stubGlobal("fetch", request);

    await signInWithCredential("google-id-token", storage);

    expect(request).toHaveBeenCalledWith("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "google-id-token" }),
    });
    expect(storage.setItem).toHaveBeenCalledWith(signedInKey, "1");
    expect(storage.setItem).not.toHaveBeenCalledWith(
      expect.anything(),
      "google-id-token",
    );
  });

  it("does not mark the user signed in when the exchange is rejected", async () => {
    const storage = { setItem: vi.fn() };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 401 })),
    );

    await expect(
      signInWithCredential("rejected-token", storage),
    ).rejects.toThrow(CredentialRejected);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  // #173 SI2: each failure says what happened and what to do.
  it.each([
    [
      "a refusal",
      async () => new Response("{}", { status: 401 }),
      "Google's sign-in was refused by Sema's server. Try again; if it repeats, this build's Google client ID doesn't match the server's.",
    ],
    [
      "a server failure, with its status",
      async () => new Response("{}", { status: 503 }),
      "Sema's server failed (503). Try again in a minute.",
    ],
    [
      "an unreachable server",
      async () => {
        throw new TypeError("Failed to fetch");
      },
      "Sema can't reach its server. Check the connection and try again.",
    ],
    [
      "an unreadable reply",
      async () => new Response("<!doctype html>", { status: 200 }),
      "Sema's server sent a reply it couldn't read.",
    ],
  ])("explains %s", async (_, response, message) => {
    const storage = { setItem: vi.fn() };
    vi.stubGlobal("fetch", vi.fn(response));

    await expect(signInWithCredential("token", storage)).rejects.toThrow(
      new Error(message),
    );
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("deletes the backend session and clears the local flag on sign-out", async () => {
    const request = vi.fn(async () => new Response(null, { status: 204 }));
    const storage = { removeItem: vi.fn() };
    vi.stubGlobal("fetch", request);

    await deleteSession(storage);

    expect(storage.removeItem).toHaveBeenCalledWith(signedInKey);
    expect(request).toHaveBeenCalledWith("/api/session", {
      method: "DELETE",
    });
  });
});
