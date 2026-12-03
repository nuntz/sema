import { describe, expect, it } from "vitest";
import { APIError } from "../api/client";
import {
  type DestinationForm,
  destinationInput,
  destinationStatus,
  failureMessage,
  generateSecret,
  pingMessage,
  validateDestination,
} from "./destination-form";

const form = (patch: Partial<DestinationForm> = {}): DestinationForm => ({
  url: "https://receiver.example/hook",
  label: "Send",
  enabled: true,
  secret: "",
  secretSet: true,
  ...patch,
});

const badURL = {
  field: "url",
  message: "Use an https:// URL without a username or password.",
};

describe("destination form", () => {
  it.each([
    [form(), undefined],
    [form({ url: "http://receiver.example/hook" }), badURL],
    [form({ url: "https://user:pw@receiver.example/hook" }), badURL],
    [form({ url: "not a url" }), badURL],
    [
      form({ secretSet: false }),
      { field: "secret", message: "Enter or generate a secret." },
    ],
    [
      form({ secret: "short" }),
      { field: "secret", message: "Secrets need 32 to 256 characters." },
    ],
    // The server counts bytes: 200 characters of "é" are 400 bytes.
    [
      form({ secret: "é".repeat(200) }),
      { field: "secret", message: "Secrets need 32 to 256 characters." },
    ],
    // maxlength stops typing at 24, so the label has no message of its own.
    [form({ label: "x".repeat(25) }), undefined],
  ])("validates %o", (value, error) => {
    expect(validateDestination(value)).toEqual(error);
  });

  it("sends a new secret only when one was entered", () => {
    expect(
      destinationInput(
        form({ url: " https://receiver.example/hook ", label: " " }),
      ),
    ).toEqual({
      url: "https://receiver.example/hook",
      label: "Send",
      enabled: true,
    });
    expect(
      destinationInput(form({ secret: "s".repeat(32), label: "Save it" })),
    ).toEqual({
      url: "https://receiver.example/hook",
      label: "Save it",
      enabled: true,
      secret: "s".repeat(32),
    });
  });

  it("generates 32 random bytes as hex", () => {
    const secret = generateSecret((bytes) => {
      bytes.forEach((_, index) => {
        bytes[index] = index;
      });
      return bytes;
    });
    expect(secret).toBe(
      "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    );
  });

  it("describes the last Send in plain words", () => {
    const now = Date.parse("2026-09-26T18:10:00Z");
    const at = (status: string, time: string) =>
      destinationStatus(
        { last_status: status, last_delivery_at: `2026-09-26T${time}Z` },
        now,
      );
    expect(destinationStatus(undefined, now)).toBe("No Sends yet");
    expect(at("204", "17:50:00.000000000")).toBe(
      "Last Send: accepted · 20 min ago",
    );
    expect(at("500", "18:07:00")).toBe("Last Send: HTTP 500 · 3 min ago");
    expect(at("timeout", "18:09:50")).toBe("Last Send: no answer · just now");
    expect(at("dns", "15:00:00")).toBe("Last Send: host not found · 3 h ago");
    expect(at("tls", "18:00:00")).toBe(
      "Last Send: no secure connection · 10 min ago",
    );
    expect(at("network", "18:00:00")).toBe(
      "Last Send: unreachable · 10 min ago",
    );
    expect(at("blocked address", "18:00:00")).toBe(
      "Last Send: private address · 10 min ago",
    );
    expect(at("invalid url", "18:00:00")).toBe(
      "Last Send: invalid address · 10 min ago",
    );
    expect(at("cancelled", "18:00:00")).toBe(
      "Last Send: cancelled · 10 min ago",
    );
  });

  it.each([
    [
      { outcome: "sent", status: 204 },
      "Your Destination accepted the test · HTTP 204.",
    ],
    [
      { outcome: "failed", status: 500 },
      "Your Destination answered HTTP 500, so the test didn’t land.",
    ],
    [
      { outcome: "failed", reason: "timeout" },
      "Your Destination didn’t answer within 10 seconds.",
    ],
    [{ outcome: "failed", reason: "dns" }, "Sema couldn’t find that host."],
    [
      { outcome: "failed", reason: "tls" },
      "Sema couldn’t make a secure connection to that address.",
    ],
    [
      { outcome: "failed", reason: "network" },
      "Sema couldn’t reach that address.",
    ],
    [
      { outcome: "failed", reason: "blocked address" },
      "That address points into a private network, which Sema doesn’t Send to.",
    ],
    [
      { outcome: "failed", reason: "invalid url" },
      "Use an https:// URL without a username or password.",
    ],
    [{ outcome: "failed" }, "Sema couldn’t reach that address."],
  ] as const)("describes the test result %o", (result, message) => {
    expect(pingMessage(result)).toBe(message);
  });

  it.each([
    [
      new APIError("too many sends", 429),
      "That’s 60 Sends this hour. Try again later.",
    ],
    [
      new APIError("url must be an https URL without credentials", 400),
      "Use an https:// URL without a username or password.",
    ],
    [
      new APIError("secret must be 32 to 256 characters", 400),
      "Secrets need 32 to 256 characters.",
    ],
    [
      new APIError("label must be at most 24 characters", 400),
      "Keep the label to 24 characters.",
    ],
    [new APIError("internal error", 500), "Couldn’t save."],
    [new TypeError("Failed to fetch"), "Couldn’t save."],
  ])("words a failed request %o", (error, message) => {
    expect(failureMessage(error, "Couldn’t save.")).toBe(message);
  });
});
