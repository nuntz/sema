import { APIError } from "../api/client";
import type { Destination, DestinationInput, SendResult } from "../types";

export interface DestinationForm {
  url: string;
  label: string;
  enabled: boolean;
  /** A newly entered or generated secret; empty keeps the stored one. */
  secret: string;
  secretSet: boolean;
}

const DEFAULT_LABEL = "Send";

function validURL(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    return (
      url.protocol === "https:" &&
      url.hostname !== "" &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

/** A validation error and the field it belongs to. */
export interface FieldError {
  field: "url" | "secret";
  message: string;
}

const URL_MESSAGE = "Use an https:// URL without a username or password.";
const SECRET_MESSAGE = "Secrets need 32 to 256 characters.";

/** The label needs no check: its input's maxlength stops typing at 24. */
export function validateDestination(
  form: DestinationForm,
): FieldError | undefined {
  if (!validURL(form.url)) return { field: "url", message: URL_MESSAGE };
  if (!form.secret && !form.secretSet)
    return { field: "secret", message: "Enter or generate a secret." };
  // The server measures the secret in UTF-8 bytes, so a pasted secret with
  // accented letters or emoji is measured the same way here.
  const bytes = new TextEncoder().encode(form.secret).length;
  if (form.secret && (bytes < 32 || bytes > 256))
    return { field: "secret", message: SECRET_MESSAGE };
}

export function destinationInput(form: DestinationForm): DestinationInput {
  const input: DestinationInput = {
    url: form.url.trim(),
    label: form.label.trim() || DEFAULT_LABEL,
    enabled: form.enabled,
  };
  if (form.secret) input.secret = form.secret;
  return input;
}

export function generateSecret(
  fill: (bytes: Uint8Array) => Uint8Array = (bytes) =>
    crypto.getRandomValues(bytes),
): string {
  return Array.from(fill(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// What the last Send's recorded status means, in a word or two. A status is
// either the Destination's HTTP code or the reason no answer arrived.
const STATUS_WORDS: Record<string, string> = {
  timeout: "no answer",
  dns: "host not found",
  tls: "no secure connection",
  network: "unreachable",
  "blocked address": "private address",
  "invalid url": "invalid address",
};

function statusWords(status: string): string {
  const code = Number(status);
  if (Number.isInteger(code) && code > 0)
    return code >= 200 && code < 300 ? "accepted" : `HTTP ${code}`;
  return STATUS_WORDS[status] ?? status;
}

export function destinationStatus(
  destination:
    | Pick<Destination, "last_status" | "last_delivery_at">
    | undefined,
  now: number,
): string {
  if (!destination?.last_status || !destination.last_delivery_at)
    return "No Sends yet";
  const minutes = Math.floor(
    (now - Date.parse(destination.last_delivery_at)) / 60_000,
  );
  const age =
    minutes < 1
      ? "just now"
      : minutes < 60
        ? `${minutes} min ago`
        : minutes < 48 * 60
          ? `${Math.floor(minutes / 60)} h ago`
          : `${Math.floor(minutes / (24 * 60))} d ago`;
  return `Last Send: ${statusWords(destination.last_status)} · ${age}`;
}

// Why a test didn't land, by the reason the server gives when no HTTP
// answer arrived. The timeout is `AttemptTimeout` in internal/send.
const REASON_MESSAGES: Record<string, string> = {
  timeout: "Your Destination didn’t answer within 10 seconds.",
  dns: "Sema couldn’t find that host.",
  tls: "Sema couldn’t make a secure connection to that address.",
  network: "Sema couldn’t reach that address.",
  "blocked address":
    "That address points into a private network, which Sema doesn’t Send to.",
  "invalid url": URL_MESSAGE,
};

export function pingMessage(result: SendResult): string {
  if (result.outcome === "sent")
    return `Your Destination accepted the test · HTTP ${result.status}.`;
  if (result.status)
    return `Your Destination answered HTTP ${result.status}, so the test didn’t land.`;
  return REASON_MESSAGES[result.reason ?? ""] ?? REASON_MESSAGES.network;
}

// Server errors a person can act on, in the form's words; any other failure
// takes the caller's fallback rather than the server's text.
const ERROR_MESSAGES: Record<string, string> = {
  "too many sends": "That’s 60 Sends this hour. Try again later.",
  "url must be an https URL without credentials": URL_MESSAGE,
  "secret must be 32 to 256 characters": SECRET_MESSAGE,
  "label must be at most 24 characters": "Keep the label to 24 characters.",
};

export function failureMessage(caught: unknown, fallback: string): string {
  return (
    (caught instanceof APIError && ERROR_MESSAGES[caught.message]) || fallback
  );
}
