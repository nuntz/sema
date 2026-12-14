export const lightboxBindings: readonly (readonly [string, string])[] = [
  ["← / k · → / j", "Previous / next image"],
  ["Escape / i", "Close Peek"],
  ["z", "Toggle fit / 1:1"],
  ["Home / End", "First / last image"],
  ["v", "Open original"],
  ["Tab / Shift+Tab", "Cycle Peek controls"],
  ["?", "Show / hide this card"],
];
/** The image Peek's Flip, which only a Peek over the grid has (GLOSSARY). */
export const peekFlipBinding = ["o", "Flip to reader"] as const;
/** The video Peek's `?` card: its keys, YouTube's own controls aside (#219). */
export const videoPeekBindings = [
  ["Space", "Pause / resume"],
  peekFlipBinding,
  ["Escape / i", "Close Peek · a playing video Docks"],
  ["Tab / Shift+Tab", "Cycle Peek controls"],
  ["?", "Show / hide this card"],
] as const;
export function lightboxCommand(key: string) {
  switch (key) {
    case "ArrowLeft":
    case "k":
      return "previous";
    case "ArrowRight":
    case "j":
      return "next";
    case "i":
    case "Escape":
      return "close";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "z":
      return "zoom";
    case "o":
      return "reader";
    case "v":
      return "original";
    // The focused control takes these, as any button does.
    case "Enter":
    case " ":
      return "press";
    case "?":
      return "help";
    case "Tab":
      return "tab";
    default:
      return "swallow";
  }
}
export function imageIndex(index: number, delta: number, count: number) {
  return Math.max(0, Math.min(count - 1, index + delta));
}
