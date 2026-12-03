import {
  createEffect,
  createResource,
  createSignal,
  onCleanup,
  Show,
} from "solid-js";
import type { AppAPI } from "../api/client";
import { useClock } from "../clock";
import type { Destination } from "../types";
import {
  type DestinationForm,
  destinationInput,
  destinationStatus,
  type FieldError,
  failureMessage,
  generateSecret,
  pingMessage,
  validateDestination,
} from "./destination-form";

const emptyForm = (): DestinationForm => ({
  url: "",
  label: "Send",
  enabled: true,
  secret: "",
  secretSet: false,
});

const formFor = (destination: Destination | null): DestinationForm =>
  destination
    ? {
        url: destination.url,
        label: destination.label,
        enabled: destination.enabled,
        secret: "",
        secretSet: destination.secret_set,
      }
    : emptyForm();

/** Where `docs/send.md` is read: the contract a Destination checks a Send by. */
const SEND_DOC_URL = "https://github.com/nuntz/sema/blob/master/docs/send.md";

const fieldErrorID = (field: FieldError["field"]) =>
  `destination-${field}-error`;

export function DestinationSettings(props: {
  api: AppAPI;
  onSendLabel(label: string | null): void;
  onToast(kind: "success" | "error", message: string): void;
}) {
  const now = useClock();
  const [saved, { mutate: setSaved, refetch }] = createResource(() =>
    props.api.destination(),
  );
  const [form, setForm] = createSignal<DestinationForm>(emptyForm());
  const [reveal, setReveal] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [fieldError, setFieldError] = createSignal<FieldError>();
  // Success is said politely; a server or test failure assertively, from a
  // live region rather than role="alert", so an empty one names no alert.
  const [notice, setNotice] = createSignal<{
    kind: "success" | "error";
    text: string;
  }>();
  const [confirming, setConfirming] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: number | undefined;
  onCleanup(() => window.clearTimeout(copiedTimer));
  let urlInput: HTMLInputElement | undefined;
  let secretInput: HTMLInputElement | undefined;
  let removeButton: HTMLButtonElement | undefined;
  let cancelButton: HTMLButtonElement | undefined;
  // Seed the form once from the stored Destination; later refetches only
  // refresh the delivery status line.
  let seeded = false;
  createEffect(() => {
    if (seeded || saved.state !== "ready") return;
    seeded = true;
    setForm(formFor(saved() ?? null));
  });
  const current = form;
  // An edit clears the error on the field it changes.
  const update = (patch: Partial<DestinationForm>) => {
    const error = fieldError();
    if (error && Object.hasOwn(patch, error.field)) setFieldError(undefined);
    setForm({ ...current(), ...patch });
  };
  const publishLabel = (destination: Destination | null) =>
    props.onSendLabel(
      destination?.enabled ? destination.label || "Send" : null,
    );
  // What would be sent, against what is stored, normalised alike.
  const changed = () => {
    const stored = saved();
    if (!stored) return true;
    const edited = destinationInput(current());
    const kept = destinationInput(formFor(stored));
    return (
      edited.secret !== undefined ||
      edited.url !== kept.url ||
      edited.label !== kept.label ||
      edited.enabled !== kept.enabled
    );
  };
  const describedBy = (field: FieldError["field"]) =>
    fieldError()?.field === field ? fieldErrorID(field) : undefined;

  /** Validates and saves the form, reporting whether it was saved. */
  const persist = async (): Promise<boolean> => {
    const error = validateDestination(current());
    if (error) {
      setFieldError(error);
      (error.field === "url" ? urlInput : secretInput)?.focus();
      return false;
    }
    try {
      const destination = await props.api.saveDestination(
        destinationInput(current()),
      );
      setSaved(destination);
      setForm(formFor(destination));
      setReveal(false);
      publishLabel(destination);
      props.onToast("success", "Send settings saved");
      return true;
    } catch (caught) {
      setNotice({
        kind: "error",
        text: failureMessage(caught, "Couldn’t save."),
      });
      return false;
    }
  };

  // Busy buttons are aria-disabled rather than disabled, so the one in use
  // keeps focus; each action ignores a press while another runs.
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy()) return;
    setNotice(undefined);
    setBusy(true);
    try {
      await persist();
    } finally {
      setBusy(false);
    }
  };

  // Send test tests what was typed: unsaved edits are saved first.
  const test = async () => {
    if (busy()) return;
    setNotice(undefined);
    setBusy(true);
    try {
      if (changed() && !(await persist())) return;
      const result = await props.api.pingDestination();
      setNotice({
        kind: result.outcome === "sent" ? "success" : "error",
        text: pingMessage(result),
      });
      void refetch();
    } catch (caught) {
      setNotice({
        kind: "error",
        text: failureMessage(caught, "Couldn’t send the test."),
      });
    } finally {
      setBusy(false);
    }
  };

  const askToRemove = () => {
    if (busy()) return;
    setNotice(undefined);
    setConfirming(true);
    cancelButton?.focus();
  };

  const cancelRemove = () => {
    if (busy()) return;
    setConfirming(false);
    removeButton?.focus();
  };

  const remove = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await props.api.deleteDestination();
      setSaved(null);
      setForm(emptyForm());
      setFieldError(undefined);
      setConfirming(false);
      publishLabel(null);
      props.onToast("success", "Destination removed");
      urlInput?.focus();
    } catch (caught) {
      setConfirming(false);
      setNotice({
        kind: "error",
        text: failureMessage(caught, "Couldn’t remove."),
      });
      removeButton?.focus();
    } finally {
      setBusy(false);
    }
  };

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(current().secret);
      setCopied(true);
      window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setNotice({
        kind: "error",
        text: "Couldn’t copy. Select the secret and copy it yourself.",
      });
    }
  };

  return (
    <section class="destination-settings" aria-label="Send to settings">
      <h2>Send to…</h2>
      <p>
        Send one item at a time to an address you choose. Sema signs each
        request with your secret so your Destination can check it came from you.
      </p>
      <p class="destination-recipe">
        Your Destination recomputes the hex HMAC-SHA256 of{" "}
        <code>&lt;X-Sema-Timestamp&gt;.&lt;raw body&gt;</code> with the secret
        and matches it to <code>X-Sema-Signature</code> after <code>v1=</code>.{" "}
        <a href={SEND_DOC_URL} target="_blank" rel="noopener">
          How to check a Send
        </a>
      </p>
      <form noValidate onSubmit={(event) => void save(event)}>
        <label class="destination-toggle settings-toggle">
          <span>Show the Send action</span>
          <input
            type="checkbox"
            checked={current().enabled}
            onChange={(event) =>
              update({ enabled: event.currentTarget.checked })
            }
          />
          <i />
        </label>
        <div class="destination-field">
          <label for="destination-url">URL</label>
          <input
            id="destination-url"
            ref={urlInput}
            type="url"
            inputmode="url"
            autocomplete="off"
            spellcheck={false}
            placeholder="https://"
            value={current().url}
            aria-invalid={describedBy("url") ? true : undefined}
            aria-describedby={describedBy("url")}
            onInput={(event) => update({ url: event.currentTarget.value })}
          />
          <Show when={describedBy("url")}>
            {(id) => (
              <p id={id()} class="form-message error">
                {fieldError()?.message}
              </p>
            )}
          </Show>
        </div>
        <div class="destination-field">
          <label for="destination-secret">Secret</label>
          <div class="destination-secret">
            <input
              id="destination-secret"
              ref={secretInput}
              type={reveal() ? "text" : "password"}
              autocomplete="new-password"
              spellcheck={false}
              placeholder={
                current().secretSet
                  ? "Saved · enter a new one to replace it"
                  : "32 characters or more"
              }
              value={current().secret}
              aria-invalid={describedBy("secret") ? true : undefined}
              aria-describedby={describedBy("secret")}
              onInput={(event) => {
                setReveal(false);
                update({ secret: event.currentTarget.value });
              }}
            />
            <button
              type="button"
              onClick={() => {
                update({ secret: generateSecret() });
                setReveal(true);
              }}
            >
              Generate
            </button>
            <Show when={current().secret}>
              <button type="button" onClick={() => setReveal(!reveal())}>
                {reveal() ? "Hide" : "Reveal"}
              </button>
            </Show>
            <Show when={current().secret && reveal()}>
              <button type="button" onClick={() => void copySecret()}>
                {copied() ? "Copied" : "Copy"}
              </button>
            </Show>
          </div>
          <Show when={describedBy("secret")}>
            {(id) => (
              <p id={id()} class="form-message error">
                {fieldError()?.message}
              </p>
            )}
          </Show>
          <Show when={current().secret && reveal()}>
            <small>Copy it now. Once saved, Sema can’t show it again.</small>
          </Show>
        </div>
        <label class="destination-field">
          <span>Button label</span>
          <input
            type="text"
            maxlength={24}
            value={current().label}
            onInput={(event) => update({ label: event.currentTarget.value })}
          />
        </label>
        <Show when={saved()}>
          {(destination) => (
            <p class="destination-status">
              {destinationStatus(destination(), now())}
            </p>
          )}
        </Show>
        <Show
          when={saved() && confirming()}
          fallback={
            <div class="destination-actions">
              <button type="submit" aria-disabled={busy()} aria-busy={busy()}>
                Save
              </button>
              <Show when={saved()}>
                <button
                  type="button"
                  aria-disabled={busy()}
                  onClick={() => void test()}
                >
                  Send test
                </button>
                <button
                  type="button"
                  ref={removeButton}
                  aria-disabled={busy()}
                  onClick={askToRemove}
                >
                  Remove
                </button>
              </Show>
            </div>
          }
        >
          <fieldset
            class="destination-actions destination-confirm"
            aria-labelledby="destination-remove-question"
          >
            <p id="destination-remove-question">
              Remove the Destination? Its secret can’t be recovered.
            </p>
            <button
              type="button"
              aria-disabled={busy()}
              aria-busy={busy()}
              onClick={() => void remove()}
            >
              Remove
            </button>
            <button
              type="button"
              ref={cancelButton}
              aria-disabled={busy()}
              onClick={cancelRemove}
            >
              Cancel
            </button>
          </fieldset>
        </Show>
        <div class="destination-messages">
          <p class="form-message" role="status">
            {notice()?.kind === "success" ? notice()?.text : ""}
          </p>
          <p
            class="form-message error"
            aria-live="assertive"
            aria-atomic="true"
          >
            {notice()?.kind === "error" ? notice()?.text : ""}
          </p>
        </div>
      </form>
    </section>
  );
}
