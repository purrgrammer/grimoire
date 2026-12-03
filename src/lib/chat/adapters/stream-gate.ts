/**
 * What a relay-backed chat timeline lets through while its first read is
 * still in flight.
 *
 * The adapters used to withhold everything until EOSE, because a list that
 * grew at the top rendered its rows offscreen. The list has since learned to
 * hold its place (`prepend-anchor.ts`, and the settle anchor in `ChatViewer`),
 * so the wait is now pure cost: against a live group relay the first event
 * lands in under a second and EOSE several seconds later (#277).
 *
 * Two things still need the boundary:
 *
 * - **Empty is not the same as not yet.** An empty timeline before EOSE is
 *   withheld — the pane reads `undefined` as "loading" and `[]` as "no
 *   messages", and saying the second while the relay is still answering is the
 *   ambiguity #272 patched around.
 * - **A stored batch arrives one event per frame.** `eventStore.timeline()`
 *   emits after every insert, so fifty events would be fifty renders of the
 *   whole list. Before EOSE they are coalesced; the first one still goes
 *   straight through, and after EOSE nothing is delayed — a live message is
 *   one event and should not wait on a timer.
 */

import { Observable } from "rxjs";

/** How often the timeline may repaint while the stored batch is arriving. */
export const STREAM_FLUSH_MS = 100;

export function whileLoading<T>(
  flushMs: number,
): (source: Observable<[T[], boolean]>) => Observable<[T[], boolean]> {
  return (source) =>
    new Observable((subscriber) => {
      let pending: [T[], boolean] | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let lastEmit = -Infinity;

      const emit = (value: [T[], boolean]) => {
        pending = undefined;
        lastEmit = Date.now();
        subscriber.next(value);
      };
      const flush = () => {
        timer = undefined;
        if (pending) emit(pending);
      };

      const sub = source.subscribe({
        next: (value) => {
          const [events, eose] = value;
          if (eose) {
            // The boundary, and everything after it, is never held back.
            if (timer) clearTimeout(timer);
            timer = undefined;
            emit(value);
            return;
          }
          if (events.length === 0) return;
          const wait = lastEmit + flushMs - Date.now();
          if (wait <= 0 && !timer) {
            emit(value);
            return;
          }
          pending = value;
          timer ??= setTimeout(flush, Math.max(wait, 0));
        },
        error: (error) => subscriber.error(error),
        complete: () => {
          if (timer) clearTimeout(timer);
          if (pending) emit(pending);
          subscriber.complete();
        },
      });

      return () => {
        if (timer) clearTimeout(timer);
        sub.unsubscribe();
      };
    });
}
