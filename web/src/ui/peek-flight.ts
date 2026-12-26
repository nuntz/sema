import type { PeekRect } from "./lightbox-set";

// The geometry of the image Peek's flights: from its cell, on to the first
// image of a set that arrives on the way, and back.

/** Where the image is drawn against the rectangle it rests in: how far its
 * centre is off, and its scale, the same on both axes so it never squashes. */
export interface Placement {
  x: number;
  y: number;
  scale: number;
}

export const placementTransform = ({ x, y, scale }: Placement) =>
  `translate(${x}px, ${y}px) scale(${scale})`;

/** The crop that shows the whole image, which an open ends on. */
export const wholeImage = "inset(0% 0% 0% 0% round 0px)";

type Box = Pick<PeekRect, "left" | "top" | "width" | "height">;

const centre = (box: Box) => ({
  x: box.left + box.width / 2,
  y: box.top + box.height / 2,
});

/** Draws the image in `rest` over `cell` as the cell draws it: covering it,
 * cropped evenly to its edges, with its corners, `radius` px round. The crop
 * is in percentages, so a rest that changes size mid-flight keeps it. */
export function coverCell(cell: Box, radius: number, rest: PeekRect) {
  const scale = Math.max(cell.width / rest.width, cell.height / rest.height);
  const from = centre(cell);
  const to = centre(rest);
  const inset = (shown: number, full: number) =>
    `${50 * (1 - shown / (full * scale))}%`;
  return {
    placement: { x: from.x - to.x, y: from.y - to.y, scale },
    crop: `inset(${inset(cell.height, rest.height)} ${inset(cell.width, rest.width)} round ${radius / scale}px)`,
  };
}

/** `drawn`, measured against `before`, measured against `after` instead: the
 * image stays where it is while its rest moves under it. */
export function rebase(
  drawn: Placement,
  before: PeekRect,
  after: PeekRect,
): Placement {
  const from = centre(before);
  const to = centre(after);
  return {
    x: drawn.x + from.x - to.x,
    y: drawn.y + from.y - to.y,
    scale: (drawn.scale * before.width) / after.width,
  };
}

/** A flight sent on to `home` from where it is drawn, at the `speed` it
 * has (per ms), so it bends rather than stopping and setting off again: a
 * critically damped spring, which turns back at most once, sampled for
 * `animate`, with the last step left to the frame's own style. */
export function redirect(
  drawn: Placement,
  speed: Placement,
  home: Placement,
  duration: number,
) {
  // 99.7% of the way there at `duration`.
  const stiffness = 8 / duration;
  const steps = 24;
  return Array.from({ length: steps }, (_, step) => {
    const t = (duration * step) / steps;
    const at = (axis: keyof Placement) => {
      const gap = drawn[axis] - home[axis];
      return (
        home[axis] +
        (gap + (speed[axis] + stiffness * gap) * t) * Math.exp(-stiffness * t)
      );
    };
    return {
      offset: step / steps,
      transform: placementTransform({
        x: at("x"),
        y: at("y"),
        scale: at("scale"),
      }),
    };
  });
}
