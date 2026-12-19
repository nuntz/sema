import { expect, type Locator, type Page } from "@playwright/test";

/** Waits until nothing on `locator` is still animating, so a measurement reads
 * where the layout settles rather than an animation's tail. A proxy such as a
 * gap that rounds to its final value can pass while a width is still shrinking
 * (#62). It polls, so an animation that starts after the call still counts;
 * call it once the change that starts the animation is visible. Infinite and
 * paused animations never finish and are skipped. `subtree` includes
 * descendants; `page.locator("html")` with `subtree` covers the document.
 * `bun run lint` keeps `getAnimations` in this file (no-raw-get-animations.grit). */
export async function animationsFinished(
  locator: Locator,
  { subtree = false } = {},
) {
  await expect
    .poll(() =>
      locator.evaluate(
        (element, subtree) =>
          // biome-ignore lint/plugin: this and startedAnimations are the only places specs read animations.
          element
            .getAnimations({ subtree })
            .filter(
              (animation) =>
                (animation.playState === "running" || animation.pending) &&
                animation.effect?.getTiming().iterations !== Infinity,
            ).length,
        subtree,
      ),
    )
    .toBe(0);
}

/** Every animation on `locator` and its descendants, each as "what on which
 * element": a CSS animation's name, `transition:<property>`, or `animate()`
 * for one started from script, then the target's classes. A test proving a
 * surface opens in place polls this for the full list with the timeline held
 * (`animationTimeline`), rather than the properties its author thought of: a
 * held animation stays listed, whatever element and property it moves (#89).
 * `except` names selectors whose motion isn't the surface's, such as an image
 * that fades in once it loads. Infinite animations, such as a spinner, are
 * skipped, as in `animationsFinished`. Poll for the list the step settles on:
 * a timer the page runs, such as the Lightbox's idle dimming after 3s, adds
 * its own transitions to a poll that runs that long. `durations` adds each
 * one's duration, as `… for 220ms`, for a step that checks a surface's timing,
 * and `frames` names a property whose keyframes it adds, as
 * `… transform translateY(100%) → none`, for one that checks a direction.
 * `undeclared: false` leaves out the transitions reduced motion's 0.01ms floor
 * (styles.css) starts on elements that declare none of their own, whose
 * `transition-property` stays `all`, such as an icon resized in place. */
export function startedAnimations(
  locator: Locator,
  {
    except = [] as string[],
    durations = false,
    frames = undefined as string | undefined,
    undeclared = true,
  } = {},
) {
  return locator.evaluate(
    (element, { except, durations, frames, undeclared }) => {
      const describe = (animation: Animation) => {
        if (animation instanceof CSSAnimation) return animation.animationName;
        if (animation instanceof CSSTransition)
          return `transition:${animation.transitionProperty}`;
        return "animate()";
      };
      return (
        // biome-ignore lint/plugin: this and animationsFinished are the only places specs read animations.
        element
          .getAnimations({ subtree: true })
          .filter(
            (animation) =>
              animation.effect?.getTiming().iterations !== Infinity,
          )
          .flatMap((animation) => {
            const target = (animation.effect as KeyframeEffect | null)?.target;
            if (!target || except.some((selector) => target.matches(selector)))
              return [];
            if (
              !undeclared &&
              animation instanceof CSSTransition &&
              getComputedStyle(target).transitionProperty === "all"
            )
              return [];
            const duration = animation.effect?.getTiming().duration;
            const moves = frames
              ? ` ${frames} ${(animation.effect as KeyframeEffect)
                  .getKeyframes()
                  .map((frame) => String(frame[frames]))
                  .join(" → ")}`
              : "";
            return [
              `${describe(animation)} on .${[...target.classList].join(".")}${durations ? ` for ${duration}ms` : ""}${moves}`,
            ];
          })
          .sort()
      );
    },
    { except, durations, frames, undeclared },
  );
}

/** Freezes the page's animation timeline (`hold(true)`) or lets it run again,
 * so a check reads the first frame of whatever a step starts, and a value an
 * animation would still be moving is final: a slide that ran would sit at its
 * start for as long as the check polls. Releasing restores the playback rate
 * SEMA_E2E_STRESS=animation sets (./test.ts), or plays at `rate`, such as
 * that leg's 0.1 for a step that checks an exit outlasts its animation in
 * every leg. Chromium only. Detaching any CDP session lets the timeline run
 * again, so a step that holds it touches through ./touch, whose session stays
 * attached. */
export async function animationTimeline(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  const running = process.env.SEMA_E2E_STRESS === "animation" ? 0.1 : 1;
  return (held: boolean, { rate = running } = {}) =>
    cdp.send("Animation.setPlaybackRate", {
      playbackRate: held ? 0 : rate,
    });
}

/** Moves every finite animation on `locator` and its descendants to
 * `fraction` of its duration, so a step can act mid-animation, such as
 * reversing a move halfway. Hold the timeline first (`animationTimeline`),
 * or the animations run on from there. */
export function seekAnimations(locator: Locator, fraction: number) {
  return locator.evaluate((element, fraction) => {
    // biome-ignore lint/plugin: specs reach animations only through this file.
    for (const animation of element.getAnimations({ subtree: true })) {
      const timing = animation.effect?.getTiming();
      if (
        timing?.iterations !== Infinity &&
        typeof timing?.duration === "number"
      )
        animation.currentTime = timing.duration * fraction;
    }
  }, fraction);
}

/** Moves every finite animation on `locator` and its descendants on by `ms`,
 * as that much time passing would, so animations that started at different
 * moments keep their distance, which `seekAnimations` would close. Hold the
 * timeline first (`animationTimeline`). */
export function advanceAnimations(locator: Locator, ms: number) {
  return locator.evaluate((element, ms) => {
    // biome-ignore lint/plugin: specs reach animations only through this file.
    for (const animation of element.getAnimations({ subtree: true }))
      if (animation.effect?.getTiming().iterations !== Infinity)
        animation.currentTime = Number(animation.currentTime ?? 0) + ms;
  }, ms);
}
