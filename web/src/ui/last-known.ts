import { type Accessor, createMemo } from "solid-js";

/**
 * The lookup's latest defined value. A row or cell keyed by an ID follows the
 * value under its key as it changes, rather than remounting with each new
 * object, and keeps the last one while its list disposes it after the key
 * goes away.
 */
export function lastKnown<T>(lookup: () => T | undefined): Accessor<T> {
  return createMemo<T | undefined>(
    (previous) => lookup() ?? previous,
  ) as Accessor<T>;
}
