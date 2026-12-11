/**
 * How many are in a call, as a leaf module: the shell's call pill reads it on
 * every render, and importing it from `voice.ts` pulled that module, `derive`
 * and `@applesauce/concord` into the entry chunk.
 */

import type { VoicePresenceFold } from "@/lib/concord/voice";

/** Everyone a fold shows in the call, on any transport. */
export function inCallCount(fold: VoicePresenceFold): number {
  return fold.present.length + (fold.elsewhere?.length ?? 0);
}
