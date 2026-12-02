import { createSignal } from "solid-js";

/** One request at a time for a surface such as Search or Similar (#147):
 * each `begin` supersedes the request before it, whose late answer or
 * failure is then dropped by version, so an older answer never replaces a
 * newer one. The surface reads whether its newest request is loading or
 * failed; `handleError` decides whether an error counts as a failure, by
 * calling `fail`, or is handled elsewhere, as signing out is. */
export function createLatestRequest(
  handleError: (error: unknown, fail: () => void) => void,
) {
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let version = 0;

  return {
    loading,
    failed,
    /** Starts a request, which loads at once: a debounced one sends later
     * through the attempt this returns, which takes its answer only while no
     * newer attempt has begun. */
    begin() {
      const mine = ++version;
      setFailed(false);
      setLoading(true);
      const current = () => mine === version;
      return {
        send<T>(
          request: Promise<T>,
          accept: (answer: T) => void,
          onFailure?: () => void,
        ) {
          request
            .then((answer) => {
              if (current()) accept(answer);
            })
            .catch((error) => {
              if (!current()) return;
              handleError(error, () => {
                onFailure?.();
                setFailed(true);
              });
            })
            .finally(() => {
              if (current()) setLoading(false);
            });
        },
      };
    },
    /** Ignores the request in flight, leaving what shows as it is, as for a
     * surface moving out. */
    drop() {
      version++;
    },
    /** Ignores the request in flight, with nothing loading or failed. */
    cancel() {
      version++;
      setLoading(false);
      setFailed(false);
    },
  };
}
