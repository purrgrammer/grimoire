/**
 * The pool every pool in grimoire is: blocked-relay aware AND able to survive
 * sleep, network loss and relay restarts.
 *
 * `relay-resume.ts` is what makes a pool honest about half-open sockets (#28),
 * but it has to be installed twice over — `RelayOptions` into the constructor
 * and `attach()` on the result — and for a while only the singleton pool had
 * it. The Concord plane, NIP-17 gift-wrap publishing, NWC and every scroll run
 * were bare `BlockingRelayPool`s: after the laptop slept their sockets reported
 * OPEN and nothing arrived on, or left, them again. Building every pool here
 * makes forgetting impossible; an eslint rule bans `new BlockingRelayPool`
 * outside this file.
 *
 * Each pool gets its own `createRelayResume()`: the socket registry it aborts
 * from is per instance, so two pools connected to the same relay never abort
 * each other's sockets. The wake signal is shared (`appWake$`) — one ticker,
 * one set of DOM listeners, and every pool probes on the same wake.
 */

import type { Observable } from "rxjs";
import { BlockingRelayPool } from "./blocking-relay-pool";
import { createRelayResume } from "./relay-resume";
import { appWake$, type WakeReason } from "@/lib/wake-signal";

export interface ResumablePoolConfig {
  /** Defaults to the app-wide signal; tests pass a `Subject`. */
  wake$?: Observable<WakeReason>;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  isOnline?: () => boolean;
  random?: () => number;
}

export class ResumableRelayPool extends BlockingRelayPool {
  /** Stops probing and watching for wakes; called from `close()`. */
  private readonly detachResume: () => void;

  constructor(config: ResumablePoolConfig = {}) {
    const resume = createRelayResume({
      ...config,
      wake$: config.wake$ ?? appWake$,
    });
    super(resume.relayOptions);
    this.detachResume = resume.attach(this);
  }

  /**
   * A short-lived pool (a scroll run) must take its probe timers and its wake
   * subscription down with it, or each run leaves one behind for the life of
   * the page.
   */
  override close(): void {
    this.detachResume();
    super.close();
  }
}

export function createResumablePool(
  config?: ResumablePoolConfig,
): ResumableRelayPool {
  return new ResumableRelayPool(config);
}

export function isResumablePool(pool: unknown): pool is ResumableRelayPool {
  return pool instanceof ResumableRelayPool;
}
