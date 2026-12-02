import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { createLatestRequest } from "./latest-request";

/** A request the test answers when it chooses. */
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Lets settled promises' callbacks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** A lifecycle whose errors all count as failures, and its answers so far. */
function setup() {
  return createRoot(() => {
    const answers: string[] = [];
    const request = createLatestRequest((_error, fail) => fail());
    return { request, answers };
  });
}

// Search and Similar each keep one request in flight: a newer one
// supersedes the older, whose late answer is dropped (#147 T13).
describe("createLatestRequest", () => {
  it("loads from begin until the answer arrives, and takes it", async () => {
    const { request, answers } = setup();
    const answer = pending<string>();
    request.begin().send(answer.promise, (value) => answers.push(value));
    expect(request.loading()).toBe(true);
    answer.resolve("first");
    await settle();
    expect(answers).toEqual(["first"]);
    expect(request.loading()).toBe(false);
    expect(request.failed()).toBe(false);
  });

  it("drops a late, older answer and keeps loading for the newer", async () => {
    const { request, answers } = setup();
    const older = pending<string>();
    const newer = pending<string>();
    request.begin().send(older.promise, (value) => answers.push(value));
    request.begin().send(newer.promise, (value) => answers.push(value));
    older.resolve("older");
    await settle();
    expect(answers).toEqual([]);
    expect(request.loading()).toBe(true);
    newer.resolve("newer");
    await settle();
    expect(answers).toEqual(["newer"]);
    expect(request.loading()).toBe(false);
  });

  it("fails on the newest request's error, and not on an older one's", async () => {
    const { request } = setup();
    const older = pending<string>();
    const newer = pending<string>();
    let failures = 0;
    request.begin().send(older.promise, () => undefined);
    request.begin().send(
      newer.promise,
      () => undefined,
      () => failures++,
    );
    older.reject(new Error("older"));
    await settle();
    expect(request.failed()).toBe(false);
    newer.reject(new Error("newer"));
    await settle();
    expect(request.failed()).toBe(true);
    expect(failures).toBe(1);
    expect(request.loading()).toBe(false);
    // The next request clears the failure as it begins.
    request.begin();
    expect(request.failed()).toBe(false);
    expect(request.loading()).toBe(true);
  });

  it("leaves a failure to the error handler, which may not call it one", async () => {
    const answers: string[] = [];
    const { request } = createRoot(() => ({
      request: createLatestRequest(() => undefined),
    }));
    const answer = pending<string>();
    request.begin().send(answer.promise, (value) => answers.push(value));
    answer.reject(new Error("signed out"));
    await settle();
    expect(request.failed()).toBe(false);
    expect(request.loading()).toBe(false);
  });

  it("drop ignores the request in flight but keeps its state", async () => {
    const { request, answers } = setup();
    const answer = pending<string>();
    request.begin().send(answer.promise, (value) => answers.push(value));
    request.drop();
    expect(request.loading()).toBe(true);
    answer.resolve("dropped");
    await settle();
    expect(answers).toEqual([]);
  });

  it("cancel ignores the request in flight, with nothing loading or failed", async () => {
    const { request, answers } = setup();
    const answer = pending<string>();
    request.begin().send(answer.promise, (value) => answers.push(value));
    request.cancel();
    expect(request.loading()).toBe(false);
    answer.resolve("cancelled");
    await settle();
    expect(answers).toEqual([]);
    expect(request.loading()).toBe(false);
  });

  it("an attempt that never sends, such as a debounce cut short, takes no answer", async () => {
    const { request, answers } = setup();
    const first = request.begin();
    request.begin();
    const answer = pending<string>();
    first.send(answer.promise, (value) => answers.push(value));
    answer.resolve("stale");
    await settle();
    expect(answers).toEqual([]);
  });
});
