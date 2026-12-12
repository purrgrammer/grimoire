/**
 * "This community's keys changed and this device wasn't included."
 *
 * The rekey watch reports a base rotation, newer than the root this account
 * holds, that it can't or won't adopt (`RekeyWatchResult.leftOut`): one
 * refused under the omission rule (CORD-06 §2, §3), one that carries no blob
 * for us, or one whose blob won't open. Before this the reader simply stayed
 * on the old key with one debug line to show for it.
 *
 * This module is the notice's two small facts: when it shows, and what was
 * dismissed. It reads the watch's verdict and writes nothing but the
 * dismissal, locally; nothing here reaches a relay.
 */

import db from "@/services/db";

/** One row per (account, Community): the newest epoch whose notice was dismissed. */
export const leftOutDismissedKey = (pubkey: string, idHex: string): string =>
  `concord:left-out-dismissed:${pubkey}:${idHex.toLowerCase()}`;

/**
 * The epoch to show the notice for, or undefined to show none.
 *
 * Shown only on the watch's positive evidence, so never while it is still
 * loading (`leftOut` is undefined until a round has judged a complete
 * rotation), never once the epoch is held, and never beside the stale-invite
 * banner, which says the more specific thing. A dismissal covers its own
 * epoch and those below it: the next rotation that leaves this device out
 * says so again.
 */
export function leftOutNotice(input: {
  /** The watch's verdict for the Community on screen. */
  leftOut: bigint | undefined;
  /** The root epoch that Community is held at. */
  rootEpoch: bigint;
  stranded: boolean;
  /** The dismissed epoch; `"loading"` until it has been read. */
  dismissed: bigint | undefined | "loading";
}): bigint | undefined {
  const { leftOut, rootEpoch, stranded, dismissed } = input;
  if (leftOut === undefined || stranded || dismissed === "loading") {
    return undefined;
  }
  if (leftOut <= rootEpoch) return undefined;
  if (dismissed !== undefined && dismissed >= leftOut) return undefined;
  return leftOut;
}

/** The newest epoch this account dismissed the notice for, in one Community. */
export async function readLeftOutDismissal(
  pubkey: string,
  idHex: string,
): Promise<bigint | undefined> {
  if (!pubkey || !idHex) return undefined;
  try {
    const row = await db.concordKv.get(leftOutDismissedKey(pubkey, idHex));
    return typeof row?.value === "string" && /^\d+$/.test(row.value)
      ? BigInt(row.value)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Remember a dismissal. Never moves backwards. */
export async function dismissLeftOut(
  pubkey: string,
  idHex: string,
  epoch: bigint,
): Promise<void> {
  if (!pubkey || !idHex) return;
  try {
    const prior = await readLeftOutDismissal(pubkey, idHex);
    if (prior !== undefined && prior >= epoch) return;
    await db.concordKv.put({
      key: leftOutDismissedKey(pubkey, idHex),
      value: epoch.toString(),
    });
  } catch {
    // Best effort: a lost dismissal shows a calm notice once more.
  }
}
