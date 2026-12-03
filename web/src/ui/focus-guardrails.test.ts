import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Two keyboard rules every surface follows, checked on the source because a
// review missed both in #147 and only a PR bot caught them (#153):
// - a window or document keydown listener leaves Enter and Space on a focused
//   control to that control (`controlKeepsKey`, or the reader's and the video
//   Peek's own rule);
// - a modal surface keeps Tab inside it with `keepTabInside`, which skips
//   stops that aren't rendered.
// A file that answers the rule another way names how, below.

const srcDir = join(import.meta.dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "e2e" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

const files = sources(srcDir).map((path) => ({
  name: relative(srcDir, path),
  text: readFileSync(path, "utf8"),
}));

const windowKeydown = /(window|document)\.addEventListener\(\s*"keydown"/;
const leavesFocusedControls =
  /\b(controlKeepsKey|isFocusedControl|isVideoToggleKey)\(/;

const keydownElsewhere: Record<string, string> = {
  "App.tsx":
    "binds no Enter or Space: undo, /, Escape, go sequences and appBindings",
  "ui/HeaderSheet.tsx": "Escape and Tab only",
  "ui/ItemSheet.tsx": "Escape and Tab only",
  "ui/TagFilter.tsx":
    "# and Escape only; Enter belongs to the Tag field's own handler",
  "ui/Feeds.tsx": "Escape only",
  "ui/Lightbox.tsx":
    "presses a focused button or role=button itself on Enter and Space (#128)",
};

const modalElsewhere: Record<string, string> = {
  "ui/Lightbox.tsx": "makes everything outside it inert",
  "ui/VideoPeek.tsx":
    "cycles Tab through its strip's buttons and the player's iframe",
  "ui/KeyboardMap.tsx":
    "known gap: its own Tab loop counts hidden stops (#155)",
  "ui/Feeds.tsx":
    "known gap: the drawer's own Tab loop, and Add feed has none (#155)",
};

describe("keyboard guardrails", () => {
  it("a window or document keydown listener leaves Enter and Space to a focused control", () => {
    const offenders = files
      .filter(({ text }) => windowKeydown.test(text))
      .filter(({ text }) => !leavesFocusedControls.test(text))
      .map(({ name }) => name)
      .filter((name) => !(name in keydownElsewhere));
    expect(offenders).toEqual([]);
  });

  it("a modal surface keeps Tab inside with keepTabInside", () => {
    const offenders = files
      .filter(({ text }) => text.includes("aria-modal"))
      .filter(({ text }) => !text.includes("keepTabInside("))
      .map(({ name }) => name)
      .filter((name) => !(name in modalElsewhere));
    expect(offenders).toEqual([]);
  });

  it("names only files that still need naming", () => {
    const text = (name: string) =>
      files.find((file) => file.name === name)?.text ?? "";
    const staleKeydown = Object.keys(keydownElsewhere).filter(
      (name) =>
        !windowKeydown.test(text(name)) ||
        leavesFocusedControls.test(text(name)),
    );
    const staleModal = Object.keys(modalElsewhere).filter(
      (name) =>
        !text(name).includes("aria-modal") ||
        text(name).includes("keepTabInside("),
    );
    expect({ staleKeydown, staleModal }).toEqual({
      staleKeydown: [],
      staleModal: [],
    });
  });
});
