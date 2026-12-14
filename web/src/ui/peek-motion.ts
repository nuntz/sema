/** How long a pointer takes to grow a Peek from its cell, an image Peek's
 * frame or a video Peek's stage (DESIGN.md › Motion, #135). */
export const PEEK_GROW_MS = 180;

/** How long a pointer's close takes: an image or video Peek's fly-back to its
 * cell, and the Dock's fade on Close (#135, #220). */
export const PEEK_CLOSE_MS = 140;

/** The Peek's ease-out: its grow and close, the bump at either end of its
 * images, and the Dock's fade on Close. */
export const PEEK_EASING = "cubic-bezier(.2,.8,.25,1)";
