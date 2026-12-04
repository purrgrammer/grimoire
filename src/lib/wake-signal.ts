import { Observable, Subject, share } from "rxjs";

/**
 * Why the app thinks it may have just come back from being unable to talk to
 * the network.
 *
 * - `online` — the browser regained a network interface.
 * - `visible` — the tab, or the Android app, came back to the foreground.
 * - `resume` — the page was unfrozen (Page Lifecycle), restored from the
 *   back/forward cache, or the native shell reported a resume.
 * - `clock-jump` — wall-clock time moved much further than our timer did,
 *   which is what a machine waking from sleep looks like from inside a tab
 *   that stayed in the foreground: no visibility change, no network event.
 */
export type WakeReason = "online" | "visible" | "resume" | "clock-jump";

/** How often the clock is sampled. */
export const WAKE_TICK_MS = 5_000;

/**
 * How late a tick has to be before it counts as a jump. Generous: a busy main
 * thread delays timers too, and a false positive costs one probe per relay.
 */
export const WAKE_JUMP_MS = 15_000;

/** Signals this close together describe the same wake. */
export const WAKE_QUIET_MS = 2_000;

/** The slice of `window`/`document` this needs; injectable for tests. */
export interface WakeEnvironment {
  window?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  document?: Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
    visibilityState?: string;
  };
  now: () => number;
}

function browserEnvironment(): WakeEnvironment {
  return {
    window: typeof window === "undefined" ? undefined : window,
    document: typeof document === "undefined" ? undefined : document,
    now: Date.now,
  };
}

const external = new Subject<WakeReason>();

/**
 * Report a wake from outside the DOM — the Capacitor shell's `resume` event.
 * It joins the same stream as the browser signals; there is one mechanism.
 */
export function notifyWake(reason: WakeReason): void {
  external.next(reason);
}

/**
 * Emits whenever connections that looked fine may have died unnoticed.
 *
 * A sleeping machine closes nothing: timers stop, sockets are simply
 * abandoned, and on wake the WebSocket objects still report OPEN. Nothing in
 * the socket API says otherwise until a write times out, which can take many
 * minutes or never happen on a connection that only receives. So "we may have
 * been away" has to be inferred, and this is the one place that infers it.
 *
 * The signal means "go and check", not "everything is dead" — a tab switch
 * raises it too, and tearing down healthy sockets on every tab switch would
 * force a NIP-42 re-authentication each time.
 */
export function createWakeSignal(
  env: WakeEnvironment = browserEnvironment(),
): Observable<WakeReason> {
  return new Observable<WakeReason>((subscriber) => {
    let lastSignal = -Infinity;
    const emit = (reason: WakeReason) => {
      const now = env.now();
      // `online` always passes: it is the one signal that says the network is
      // usable NOW, and it routinely lands just after `visible`.
      if (reason !== "online" && now - lastSignal < WAKE_QUIET_MS) return;
      lastSignal = now;
      subscriber.next(reason);
    };

    const hidden = () => env.document?.visibilityState === "hidden";

    const onOnline = () => emit("online");
    const onVisibility = () => {
      if (!hidden()) emit("visible");
    };
    const onResume = () => emit("resume");
    const onPageShow = (event: Event) => {
      if ((event as PageTransitionEvent).persisted) emit("resume");
    };

    env.window?.addEventListener("online", onOnline);
    env.window?.addEventListener("pageshow", onPageShow);
    env.document?.addEventListener("visibilitychange", onVisibility);
    env.document?.addEventListener("resume", onResume);

    let lastTick = env.now();
    const ticker = setInterval(() => {
      const now = env.now();
      const late = now - lastTick - WAKE_TICK_MS;
      lastTick = now;
      // Browsers throttle a hidden tab's timers to once a minute, so every
      // tick there is "late". Coming back raises `visible` instead.
      if (late >= WAKE_JUMP_MS && !hidden()) emit("clock-jump");
    }, WAKE_TICK_MS);
    // Housekeeping must not hold a Node process (tests) open.
    (ticker as { unref?: () => void }).unref?.();

    const externalSub = external.subscribe(emit);

    return () => {
      clearInterval(ticker);
      externalSub.unsubscribe();
      env.window?.removeEventListener("online", onOnline);
      env.window?.removeEventListener("pageshow", onPageShow);
      env.document?.removeEventListener("visibilitychange", onVisibility);
      env.document?.removeEventListener("resume", onResume);
    };
  }).pipe(share());
}

/**
 * The application's one wake signal, shared by every relay pool.
 *
 * `createWakeSignal()` is `share()`d, so one instance means one clock ticker
 * and one set of DOM listeners however many pools listen — and every pool
 * hearing the same wake at the same moment is the point: the Concord, DM, NWC
 * and scroll sockets died in the same sleep as the main pool's.
 */
export const appWake$: Observable<WakeReason> = createWakeSignal();
