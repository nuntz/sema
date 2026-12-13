import { describe, expect, it } from "vitest";
import {
  createOverlayHistory,
  type OverlayHistoryLike,
  type PopStateSource,
} from "./overlay-history";

class FakeBrowser implements OverlayHistoryLike, PopStateSource {
  entries: unknown[] = [{ sema: "reader" }];
  index = 0;
  pushes = 0;
  backs = 0;
  private listeners = new Set<(event: PopStateEvent) => void>();

  get state(): unknown {
    return this.entries[this.index];
  }

  pushState(data: unknown): void {
    this.entries.splice(this.index + 1, Infinity, data);
    this.index++;
    this.pushes++;
  }

  replaceState(data: unknown): void {
    this.entries[this.index] = data;
  }

  back(): void {
    this.backs++;
  }

  gone: number[] = [];
  go(delta: number): void {
    this.gone.push(delta);
  }

  addEventListener(
    _type: "popstate",
    listener: (event: PopStateEvent) => void,
  ): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: "popstate",
    listener: (event: PopStateEvent) => void,
  ): void {
    this.listeners.delete(listener);
  }

  goTo(index: number): void {
    this.index = index;
    const event = { state: this.state } as PopStateEvent;
    for (const listener of this.listeners) listener(event);
  }
}

describe("overlay history", () => {
  it("replaces the grid lightbox with the reader before the next Back", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    const closed: string[] = [];
    overlays.pushOverlay("lightbox", () => closed.push("lightbox"));
    overlays.closeOverlay("lightbox");
    overlays.pushOverlay("reader", () => closed.push("reader"));
    expect(browser.pushes).toBe(1);
    browser.goTo(0);
    expect(browser.entries).toHaveLength(2);
    expect(browser.state).toMatchObject({ sema: "reader" });
    browser.goTo(0);
    expect(closed).toEqual(["reader"]);
  });
  it("pops overlays in stack order", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    const closed: string[] = [];
    overlays.pushOverlay("reader", () => closed.push("reader"));
    overlays.pushOverlay("similar", () => closed.push("similar"));

    browser.goTo(1);
    expect(closed).toEqual(["similar"]);
    browser.goTo(0);
    expect(closed).toEqual(["similar", "reader"]);
  });

  it("closes every overlay above a multi-entry pop target", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    const closed: string[] = [];
    overlays.pushOverlay("reader", () => closed.push("reader"));
    overlays.pushOverlay("similar", () => closed.push("similar"));
    overlays.pushOverlay("keyboard-help", () => closed.push("keyboard"));

    browser.goTo(0);
    expect(closed).toEqual(["keyboard", "similar", "reader"]);
  });

  it("backs exactly once for a UI close without firing its callback", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    let closes = 0;
    overlays.pushOverlay("reader", () => closes++);

    overlays.closeOverlay("reader");
    expect(browser.backs).toBe(1);
    browser.goTo(0);
    expect(closes).toBe(0);
  });

  it("does not push when content replaces an overlay of the same kind", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    const closed: string[] = [];
    overlays.pushOverlay("reader", () => closed.push("first"));
    overlays.pushOverlay("reader", () => closed.push("replacement"));

    expect(browser.pushes).toBe(1);
    browser.goTo(0);
    expect(closed).toEqual(["replacement"]);
  });

  it("stacks a walk of one kind, and Back steps back one at a time", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    const closed: string[] = [];
    overlays.pushOverlay("similar", () => closed.push("first"));
    overlays.stackOverlay("similar", () => closed.push("second"));
    overlays.stackOverlay("similar", () => closed.push("third"));
    expect(browser.pushes).toBe(3);
    expect(overlays.keyboard().overlays).toEqual([
      "similar",
      "similar",
      "similar",
    ]);

    browser.goTo(2);
    expect(closed).toEqual(["third"]);
    browser.goTo(1);
    expect(closed).toEqual(["third", "second"]);
    expect(overlays.keyboard().owner).toBe("similar");
    browser.goTo(0);
    expect(closed).toEqual(["third", "second", "first"]);
    expect(overlays.keyboard().owner).toBe("grid");
  });

  it("closes a whole walk in one step through history", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    const closed: string[] = [];
    overlays.pushOverlay("reader", () => closed.push("reader"));
    overlays.pushOverlay("similar", () => closed.push("first"));
    overlays.stackOverlay("similar", () => closed.push("second"));

    overlays.closeOverlay("similar");
    expect(browser.gone).toEqual([-2]);
    expect(overlays.keyboard().owner).toBe("reader");
    // The one popstate that answers the close fires no callback.
    browser.goTo(1);
    expect(closed).toEqual([]);
    browser.goTo(0);
    expect(closed).toEqual(["reader"]);
  });

  it("defers a replacement push until a programmatic pop settles", () => {
    const browser = new FakeBrowser();
    const overlays = createOverlayHistory(browser, browser);
    overlays.pushOverlay("action-sheet", () => undefined);
    overlays.closeOverlay("action-sheet");
    overlays.pushOverlay("similar", () => undefined);

    expect(browser.pushes).toBe(1);
    browser.goTo(0);
    expect(browser.pushes).toBe(2);
  });
});

it("transfers keyboard ownership immediately, including deferred pushes and browser Back", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  expect(overlays.keyboard().owner).toBe("grid");
  overlays.pushOverlay("reader", () => undefined);
  overlays.pushOverlay("lightbox", () => undefined);
  expect(overlays.keyboard()).toEqual({
    owner: "lightbox",
    overlays: ["reader", "lightbox"],
  });
  overlays.closeOverlay("lightbox");
  expect(overlays.keyboard().owner).toBe("reader");
  overlays.pushOverlay("similar", () => undefined);
  expect(overlays.keyboard().owner).toBe("similar");
  browser.goTo(1);
  expect(overlays.keyboard().owner).toBe("similar");
  browser.goTo(1);
  expect(overlays.keyboard().owner).toBe("reader");
  browser.goTo(0);
  expect(overlays.keyboard().owner).toBe("grid");
});

it("lets transient menus and non-history dialogs own keys without adding history", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  overlays.pushOverlay("feeds", () => undefined);
  expect(overlays.keyboard(true).owner).toBe("transient");
  expect(overlays.keyboard().owner).toBe("feeds");
  overlays.pushOverlay("feeds-dialog", () => undefined, false);
  expect(overlays.keyboard().owner).toBe("feeds-dialog");
  expect(browser.pushes).toBe(1);
  overlays.closeOverlay("feeds-dialog");
  expect(browser.backs).toBe(0);
  expect(overlays.keyboard().owner).toBe("feeds");
  overlays.destroy();
  expect(overlays.keyboard().owner).toBe("grid");
});

it("keeps the Reader as the base owner while its closing animation finishes", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  overlays.pushOverlay("reader", () => undefined);
  overlays.closeOverlay("reader");
  expect(overlays.keyboard(false, "reader")).toEqual({
    owner: "reader",
    overlays: ["reader"],
  });
  expect(overlays.keyboard(false, "grid").owner).toBe("grid");
});

// #173 SI3: App unmounting on a lapsed session drops its overlays, so the
// first Back on sign-in doesn't land on a stale entry.
it("clears every overlay in one step back without closing any of them", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  const closed: string[] = [];
  overlays.pushOverlay("reader", () => closed.push("reader"));
  overlays.pushOverlay("feeds-dialog", () => closed.push("dialog"), false);
  overlays.pushOverlay("similar", () => closed.push("similar"));

  overlays.clear();

  expect(browser.gone).toEqual([-2]);
  expect(overlays.keyboard().owner).toBe("grid");
  browser.goTo(0);
  expect(closed).toEqual([]);
  overlays.pushOverlay("reader", () => closed.push("reader"));
  expect(browser.pushes).toBe(3);
  browser.goTo(0);
  expect(closed).toEqual(["reader"]);
});

it("steps back once to clear a single overlay, and not at all for none", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  overlays.clear();
  expect(browser.backs).toBe(0);
  expect(browser.gone).toEqual([]);
  overlays.pushOverlay("reader", () => undefined);
  overlays.clear();
  expect(browser.backs).toBe(1);
});

// #214 PD2-3: Forward onto the Peek's entry, closed by the Back before it,
// closes nothing under it: only the Overlays above the entry it lands on.
it("closes nothing under an entry Forward lands on after Back closed it", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  const closed: string[] = [];
  overlays.pushOverlay("reader", () => closed.push("reader"));
  overlays.pushOverlay("lightbox", () => closed.push("lightbox"));

  browser.goTo(1);
  expect(closed).toEqual(["lightbox"]);
  browser.goTo(2);
  expect(closed).toEqual(["lightbox"]);
  expect(overlays.keyboard().owner).toBe("reader");
});

// #214 PD2-28: an entry whose Overlay is already gone is dead, so a popstate
// that lands on one and closes nothing steps once more the same way.
it("after Back then Forward, the next Back closes the layer under the Peek", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  const closed: string[] = [];
  overlays.pushOverlay("reader", () => closed.push("reader"));
  overlays.pushOverlay("lightbox", () => closed.push("lightbox"));

  browser.goTo(1);
  browser.goTo(2);
  // Nothing lies past the Peek's entry, so Forward stays on it.
  expect(browser.gone).toEqual([]);
  browser.goTo(1);
  expect(browser.backs).toBe(1);
  expect(closed).toEqual(["lightbox"]);
  browser.goTo(0);
  expect(closed).toEqual(["lightbox", "reader"]);
});

it("Forward onto a closed walk steps on to its end, and no further", () => {
  const browser = new FakeBrowser();
  const overlays = createOverlayHistory(browser, browser);
  overlays.pushOverlay("similar", () => undefined);
  overlays.stackOverlay("similar", () => undefined);
  overlays.stackOverlay("similar", () => undefined);

  browser.goTo(0);
  expect(overlays.keyboard().owner).toBe("grid");
  browser.goTo(1);
  expect(browser.gone).toEqual([1]);
  browser.goTo(2);
  expect(browser.gone).toEqual([1, 1]);
  browser.goTo(3);
  expect(browser.gone).toEqual([1, 1]);
  expect(browser.backs).toBe(0);
  expect(overlays.keyboard().owner).toBe("grid");
});

// #214 PD2-28: a reload with a Peek open comes back to the grid on the old
// session's Peek entry. The new session replaces it with its base, and the
// first Back, onto the old session's grid entry, moves on off it.
it("replaces an Overlay entry a reload left, and Back steps past the old session", () => {
  const before = new FakeBrowser();
  const old = createOverlayHistory(before, before);
  old.pushOverlay("lightbox", () => undefined);
  old.destroy();

  const browser = new FakeBrowser();
  browser.entries = [...before.entries];
  browser.index = before.index;
  const overlays = createOverlayHistory(browser, browser);
  expect(browser.state).not.toHaveProperty("sema");
  expect(browser.entries).toHaveLength(2);

  browser.goTo(0);
  expect(browser.backs).toBe(1);
  overlays.destroy();
});

it("a Forward onto the old session's entries comes back without bouncing", () => {
  const before = new FakeBrowser();
  const old = createOverlayHistory(before, before);
  old.pushOverlay("lightbox", () => undefined);
  old.destroy();

  // Reloaded on the grid's entry, with the old Peek's entry past it.
  const browser = new FakeBrowser();
  browser.entries = [...before.entries];
  browser.index = 0;
  createOverlayHistory(browser, browser);

  browser.goTo(1);
  expect(browser.backs).toBe(1);
  browser.goTo(0);
  expect(browser.backs).toBe(1);
  expect(browser.gone).toEqual([]);
});

// An entry no Sema session wrote, as a fragment link's would be, is the
// page's own: Sema closes its Overlays there as before, but never steps past.
it("never steps past an entry no Sema session wrote", () => {
  const browser = new FakeBrowser();
  createOverlayHistory(browser, browser);
  browser.pushState(null);

  browser.goTo(0);
  browser.goTo(1);
  expect(browser.backs).toBe(0);
  expect(browser.gone).toEqual([]);
});
