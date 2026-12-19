/** How long a pointer takes to grow a Peek from its cell, an image Peek's
 * frame or a video Peek's stage (DESIGN.md › Motion, #135). */
export const PEEK_GROW_MS = 180;

/** How long a pointer's close takes: an image or video Peek's fly-back to its
 * cell, and the Dock's fade on Close (#135, #220). */
export const PEEK_CLOSE_MS = 140;

/** How far into its grow a Peek's chrome starts to fade in, to land with the
 * image: two thirds, as `lb-chrome-in` in styles.css states it. */
export const PEEK_CHROME_DELAY_MS = 120;

/** The Peek's ease-out: its grow with the image Peek's scrim, its close with
 * the image Peek's scrim and chrome, the bump at either end of its images, and
 * the Dock's fade on Close. */
export const PEEK_EASING = "cubic-bezier(.2,.8,.25,1)";
