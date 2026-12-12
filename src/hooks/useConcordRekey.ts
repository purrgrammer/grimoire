/**
 * Run the rekey watch for the open community.
 *
 * A rotation is rare and admin-initiated, so this polls rather than holding a
 * subscription — armada's cadence, for armada's reason: the addresses are
 * per-epoch, so a standing REQ would have to be rebuilt on every adoption
 * anyway.
 *
 * Only the OPEN community is watched. A rotation the viewer never looks at is
 * picked up the moment they open the community, and watching every membership
 * at once would multiply the poll by the size of the list for no reader benefit.
 *
 * On an adoption the caller is asked to reload: the new key material is in
 * Dexie, and everything downstream — the wire's subscription set, the control
 * address, the channel sidebar — is built from the `Community` object, which
 * only changes when the list is re-read.
 */

import { useCallback, useEffect, useState } from "react";
import { use$ } from "applesauce-react/hooks";

import type { FoldedControl } from "@/lib/concord/control";
import { communityKeyStamp } from "@/lib/concord/channels";
import type { Community } from "@/lib/concord/types";
import accountManager from "@/services/accounts";
import { readJoinedAtMs } from "@/services/concord-communities";
import {
  readDepartures,
  readWriterDepartures,
} from "@/services/concord-members";
import { watchReadDeliveries } from "@/services/concord-read-keys";
import {
  dismissLeftOut,
  leftOutNotice,
  readLeftOutDismissal,
} from "@/services/concord-left-out";
import { watchRekeys } from "@/services/concord-rekey-watch";
import { watchWriterDeliveries } from "@/services/concord-writer-keys";

/** How often to re-check, while the community is open. */
const POLL_MS = 2 * 60_000;
/**
 * Sooner while a restricted Channel's writer key is owed (CORD-03 §1): the
 * deliveries follow the ledger edition that moved the Channel, so the first
 * look often comes before they do.
 */
const POLL_OWED_MS = 30_000;

/**
 * @returns `stranded`: whether this member is STRANDED on a superseded epoch —
 * dropped there by a stale invite link, with no forward path on the wire.
 * `leftOutEpoch`: the epoch of a rotation that left this device out, when the
 * notice for it should show (`leftOutNotice`), with `dismissLeftOut` to put
 * it away for that Community and epoch.
 */
export function useConcordRekeyWatch(
  community: Community | undefined,
  folded: FoldedControl | undefined,
  onAdopted: () => void,
): {
  stranded: boolean;
  leftOutEpoch: bigint | undefined;
  dismissLeftOut: () => void;
} {
  // Keyed by subject, like the other Concord hooks: the verdict belongs to the
  // community it was computed for, and the viewer switches in place.
  const [strandedAt, setStrandedAt] = useState<string>();
  /** The last round's left-out verdict, and the account it was judged for. */
  const [leftOut, setLeftOut] = useState<{
    pubkey: string;
    idHex: string;
    epoch: bigint;
  }>();
  /** The dismissal read for (account, community); absent while loading. */
  const [dismissal, setDismissal] = useState<{
    pubkey: string;
    idHex: string;
    epoch: bigint | undefined;
  }>();
  const account = use$(accountManager.active$);
  const pubkey = account?.pubkey;
  const signer = account?.signer;
  const idHex = community?.idHex;
  const rootEpoch = community?.rootEpoch;
  /**
   * The channel generations being watched. A CHANNEL adoption does not move
   * `rootEpoch`, so without this the effect never re-armed after one and kept
   * re-deriving the same pre-rotation addresses. Armada keys its channel effect
   * on the same thing, for the same reason.
   */
  const watchKey = community ? communityKeyStamp(community) : "";

  useEffect(() => {
    if (!community || !folded || !pubkey || !signer) return;
    // A blob is opened with one pairwise ECDH. Without it there is nothing to
    // adopt, and polling would only spend requests.
    if (!signer.nip44) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const round = async () => {
      try {
        const joinedAtMs = await readJoinedAtMs(pubkey, community.idHex);
        // WITHOUT A JOIN TIME, DO NOT ACT. The removal decision compares every
        // rotation's publish time against it, so an unknown join time (a
        // missing row, a list entry whose `added_at` is not a number, a failed
        // read) would make every rotation in history postdate the join and turn
        // that guard off — ejecting a member from channels on rotations that
        // happened before they existed. Armada declines the same way.
        if (joinedAtMs === undefined) {
          if (!cancelled) timer = setTimeout(() => void round(), POLL_MS);
          return;
        }
        const result = await watchRekeys(
          community,
          folded,
          { pubkey, signer },
          joinedAtMs,
        );
        if (cancelled) return;
        // EITHER outcome reloads. An adoption obviously changes what can be
        // read — but so does a cut, which drops a channel from the sidebar, and
        // a pass that adopts on one channel while being cut from another
        // reports both. Not reloading is also what left the watcher re-walking
        // the same rotation on every poll, because the `Community` it reads
        // only advances when the list is re-read.
        if (result.stranded) setStrandedAt(community.idHex);
        // Every round: the verdict lifts when the rotation is adopted after
        // all (an extension chunk, a Grant that changed the omission rule).
        setLeftOut(
          result.leftOut !== undefined
            ? { pubkey, idHex: community.idHex, epoch: result.leftOut }
            : undefined,
        );
        if (result.adopted || result.excluded) onAdopted();
      } catch (error) {
        if (!cancelled) console.debug("[concord] rekey watch:", error);
      }
      // Read keys (CORD-03 §5): a Private Channel this account became
      // entitled to, delivered on its access plane. After the walk, so the
      // epoch it reached is the one judged against. An adoption changes the
      // `Community`, so it reloads like a rotation. Never log what it threw.
      let owed = false;
      let unsettled = false;
      try {
        if (!cancelled && folded.rolesV2) {
          const departures = await readDepartures(community, folded);
          if (!cancelled) {
            const read = await watchReadDeliveries(
              community,
              folded,
              { pubkey, signer },
              departures,
            );
            // A read key owed doesn't poll sooner: nothing says anyone
            // will deliver it (grimoire itself delivers nothing), and each
            // look re-reads the whole plane. A fold that can't resolve this
            // reader's permissions yet does: it settles in moments.
            unsettled = !!read.unsettled;
            if (read.adopted && !cancelled) onAdopted();
          }
        }
      } catch {
        if (!cancelled) console.debug("[concord] read key watch failed");
      }
      // Writer and certifier keys (CORD-03 §1, §5). An adoption rings
      // `subscribeWriterKeys`; it changes no `Community`, so no reload. Never
      // log what it threw: key material must not reach the console.
      try {
        if (!cancelled && folded.writers?.size) {
          const departures = await readWriterDepartures(community, folded);
          if (!cancelled) {
            const writer = await watchWriterDeliveries(
              community,
              folded,
              { pubkey, signer },
              departures,
            );
            owed = writer.owed;
          }
        }
      } catch {
        if (!cancelled) console.debug("[concord] writer key watch failed");
      }
      if (!cancelled) {
        timer = setTimeout(
          () => void round(),
          owed || unsettled ? POLL_OWED_MS : POLL_MS,
        );
      }
    };
    void round();

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
    // Keyed on the community's id and epoch, NOT the object: the vault yields a
    // fresh object on every read, and depending on it would re-poll on every
    // render. An adoption changes `rootEpoch`, which re-arms this naturally and
    // is what walks a client forward across several missed rotations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idHex, rootEpoch, watchKey, pubkey, signer, folded, onAdopted]);

  useEffect(() => {
    if (!pubkey || !idHex) return;
    let cancelled = false;
    void readLeftOutDismissal(pubkey, idHex).then((epoch) => {
      if (!cancelled) setDismissal({ pubkey, idHex, epoch });
    });
    return () => {
      cancelled = true;
    };
  }, [pubkey, idHex]);

  const stranded = strandedAt !== undefined && strandedAt === idHex;
  const mine = <T extends { pubkey: string; idHex: string }>(state?: T) =>
    state && state.pubkey === pubkey && state.idHex === idHex
      ? state
      : undefined;
  const leftOutEpoch =
    rootEpoch === undefined
      ? undefined
      : leftOutNotice({
          leftOut: mine(leftOut)?.epoch,
          rootEpoch,
          stranded,
          dismissed: mine(dismissal) ? mine(dismissal)!.epoch : "loading",
        });

  const dismiss = useCallback(() => {
    if (!pubkey || !idHex || leftOutEpoch === undefined) return;
    setDismissal({ pubkey, idHex, epoch: leftOutEpoch });
    void dismissLeftOut(pubkey, idHex, leftOutEpoch);
  }, [pubkey, idHex, leftOutEpoch]);

  return { stranded, leftOutEpoch, dismissLeftOut: dismiss };
}
