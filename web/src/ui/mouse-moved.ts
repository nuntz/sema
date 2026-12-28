let last = { x: Number.NaN, y: Number.NaN };

/** Whether this `mousemove` is the mouse moving, for a list whose highlight or
 * focus follows both the mouse and the keys. A key's scroll slides rows under a
 * mouse at rest, which the browser reports as a `mouseenter`, and may report as
 * a move to where the mouse already was; neither may take the highlight from
 * the keys. The mouse is one, so its last place is shared by every list. */
export function mouseMoved({
  clientX: x,
  clientY: y,
}: Pick<MouseEvent, "clientX" | "clientY">): boolean {
  if (x === last.x && y === last.y) return false;
  last = { x, y };
  return true;
}
