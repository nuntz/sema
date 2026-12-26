import { describe, expect, it } from "vitest";
import { coverCell, rebase, redirect } from "./peek-flight";

const rest = { left: 100, top: 50, width: 600, height: 400 };

describe("coverCell", () => {
  it("covers a wide cell by width, cropping the image's top and bottom", () => {
    const { placement, crop } = coverCell(
      { left: 0, top: 0, width: 300, height: 100 },
      4,
      rest,
    );
    expect(placement).toEqual({ x: -250, y: -200, scale: 0.5 });
    expect(crop).toBe("inset(25% 0% round 8px)");
  });

  it("covers a tall cell by height, cropping the image's sides", () => {
    const { placement, crop } = coverCell(
      { left: 0, top: 0, width: 75, height: 100 },
      4,
      rest,
    );
    expect(placement.scale).toBe(0.25);
    expect(crop).toBe("inset(0% 25% round 16px)");
  });
});

it("rebase keeps an image drawn where it was as its rest shrinks", () => {
  // Drawn 600 wide about (400, 250); the new rest is 300 wide about (400, 150).
  expect(
    rebase({ x: 0, y: 0, scale: 1 }, rest, {
      left: 250,
      top: 50,
      width: 300,
      height: 200,
    }),
  ).toEqual({ x: 0, y: 100, scale: 2 });
});

describe("redirect", () => {
  const still = { x: 0, y: 0, scale: 0 };
  const home = { x: 0, y: 0, scale: 1 };
  const scales = (frames: ReturnType<typeof redirect>) =>
    frames.map(({ transform }) => Number(/scale\((.+)\)/.exec(transform)?.[1]));

  it("starts where the image is drawn and leaves the end to its style", () => {
    const frames = redirect({ x: 8, y: -4, scale: 1.2 }, still, home, 180);
    expect(frames[0]).toEqual({
      offset: 0,
      transform: "translate(8px, -4px) scale(1.2)",
    });
    expect(frames.at(-1)?.offset).toBeLessThan(1);
    expect(scales(frames).at(-1)).toBeCloseTo(1, 2);
  });

  it("goes on the way the image was moving before it turns back", () => {
    const drawn = { x: 0, y: 0, scale: 1.1 };
    const growing = scales(
      redirect(drawn, { ...still, scale: 0.005 }, home, 180),
    );
    expect(growing[1]).toBeGreaterThan(1.1);
    expect(scales(redirect(drawn, still, home, 180))[1]).toBeLessThan(1.1);
  });
});
