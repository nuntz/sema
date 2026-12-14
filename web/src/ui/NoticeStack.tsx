import {
  type Accessor,
  createContext,
  createEffect,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  useContext,
} from "solid-js";
import type { PauseReason } from "../countdown";

/** How long a member takes to fade out; styles.css reads it as
 * `--notice-exit`. */
const EXIT_MS = 180;

type StackContext = {
  /** Settles from the input behind it whether the change a member makes now
   * moves. */
  settleMotion(): void;
  instant: Accessor<boolean>;
  announce(text: string, assertive: boolean): void;
  /** Writes the stack's height to `--notice-stack-h`. */
  measure(): void;
};

const Stack = createContext<StackContext>();

/** The bottom notice stack (#138): what reports on the user's own actions, in
 * fixed slots from the bottom edge up (the page loader, the Undo toast, the
 * toast, then the Signal hint), so no member covers another. It sits
 * after the grid in the Tab order and adds the bottom inset once.
 *
 * Its height above its bottom edge is `--notice-stack-h` on the root, and
 * styles.css derives `--notice-stack-top` from it: the "N new" pill and the
 * Dock clear that edge, so the stack never moves for them
 * (CODING_STANDARDS Web, #100).
 *
 * Members enter and leave through transitions, so a new message retargets
 * rather than restarting. `mayAnimate` is the input policy
 * (`input-modality.ts`): a short fade and rise for touch and pointer, and
 * nothing moves for a key. Every message is spoken from one persistent polite
 * region, and errors from one assertive region, each filled after mount so a
 * screen reader hears the change. */
export function NoticeStack(props: {
  mayAnimate: () => boolean;
  children: JSX.Element;
}) {
  let element!: HTMLDivElement;
  const [instant, setInstant] = createSignal(false);
  const [polite, setPolite] = createSignal("");
  const [assertive, setAssertive] = createSignal("");
  // The pending fill of each region, assertive or not.
  const fillTimers = new Map<boolean, number>();
  const announce = (text: string, urgent: boolean) => {
    const set = urgent ? setAssertive : setPolite;
    window.clearTimeout(fillTimers.get(urgent));
    // Emptied first, so the same message twice is still a change.
    set("");
    fillTimers.set(
      urgent,
      window.setTimeout(() => set(text), 0),
    );
  };
  const root = document.documentElement;
  const measure = () => {
    if (element)
      root.style.setProperty("--notice-stack-h", `${element.offsetHeight}px`);
  };
  onMount(() => {
    // A member entering or leaving measures at once, so what clears the stack
    // moves in the same frame; the observer catches a member that resizes.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    onCleanup(() => {
      observer.disconnect();
      root.style.removeProperty("--notice-stack-h");
    });
  });
  onCleanup(() => {
    for (const fill of fillTimers.values()) window.clearTimeout(fill);
  });
  return (
    <>
      <div
        ref={element}
        class="notice-stack"
        data-stays-live=""
        style={{ "--notice-exit": `${EXIT_MS}ms` }}
        data-instant={instant() ? "" : undefined}
      >
        <Stack.Provider
          value={{
            settleMotion: () => setInstant(!props.mayAnimate()),
            instant,
            announce,
            measure,
          }}
        >
          {props.children}
        </Stack.Provider>
      </div>
      <div
        class="notice-stack-live sr-only"
        role="status"
        aria-live="polite"
        data-stays-live=""
      >
        {polite()}
      </div>
      <div
        class="notice-stack-live sr-only"
        aria-live="assertive"
        data-stays-live=""
      >
        {assertive()}
      </div>
    </>
  );
}

/** One slot in the stack, shown while `value` is set. The slot's element stays
 * while the value changes, so a new toast replaces the last in place, and it
 * fades out before it leaves, unless a key made the last change. `announce`
 * names what the stack's live region says when the value arrives. */
export function NoticeMember<T>(props: {
  value: T | undefined;
  name: string;
  announce?: (value: T) => string;
  assertive?: (value: T) => boolean;
  children: (value: Accessor<T>) => JSX.Element;
}) {
  const stack = useContext(Stack);
  if (!stack) throw new Error("NoticeMember outside a NoticeStack");
  const [shown, setShown] = createSignal<{ value: T }>();
  const [leaving, setLeaving] = createSignal(false);
  let exit: number | undefined;
  const leave = () => {
    setShown(undefined);
    setLeaving(false);
  };
  createEffect(
    on(
      () => props.value,
      (value) => {
        window.clearTimeout(exit);
        if (value !== undefined) {
          stack.settleMotion();
          setShown({ value });
          setLeaving(false);
          const text = props.announce?.(value);
          if (text) stack.announce(text, props.assertive?.(value) ?? false);
          return;
        }
        if (!shown()) return;
        // The input behind the exit decides whether it moves: a toast a tap
        // raised and a key dismissed leaves in place.
        stack.settleMotion();
        if (stack.instant()) return leave();
        setLeaving(true);
        exit = window.setTimeout(leave, EXIT_MS);
      },
    ),
  );
  createEffect(
    on(shown, () => stack.measure(), {
      defer: true,
    }),
  );
  onCleanup(() => window.clearTimeout(exit));
  return (
    <Show when={shown()}>
      {(current) => (
        <div
          class={`notice-stack__member notice-stack__member--${props.name}`}
          data-leaving={leaving() ? "" : undefined}
        >
          {props.children(() => current().value)}
        </div>
      )}
    </Show>
  );
}

/** Speaks `text` from the stack's polite region each time it changes to a
 * message, and shows nothing, for a change drawn elsewhere, as Docking is
 * (#218). A stack that mounts with `text` already set says nothing. */
export function NoticeAnnouncement(props: { text: string | undefined }) {
  const stack = useContext(Stack);
  if (!stack) throw new Error("NoticeAnnouncement outside a NoticeStack");
  createEffect(
    on(
      () => props.text,
      (text) => {
        if (text) stack.announce(text, false);
      },
      { defer: true },
    ),
  );
  return null;
}

/** A notice's handlers that pause its countdown (`countdown.ts`) while the
 * pointer rests on it or focus is in it. Focus moving between its own
 * controls keeps it paused. */
export function pauseWhileHeld(
  pause: (reason: PauseReason, on: boolean) => void,
) {
  return {
    onPointerEnter: () => pause("hover", true),
    onPointerLeave: () => pause("hover", false),
    onFocusIn: () => pause("focus", true),
    onFocusOut: (event: FocusEvent & { currentTarget: HTMLElement }) => {
      if (
        !event.relatedTarget ||
        !event.currentTarget.contains(event.relatedTarget as Node)
      )
        pause("focus", false);
    },
  };
}
