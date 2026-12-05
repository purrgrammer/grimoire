/**
 * Route one write to a restricted Channel's writer address, or refuse it
 * before anything is signed (CORD-03 §1).
 *
 * Shared by the adapter's send path and the outbox drain, so a message sent
 * now and one queued earlier take the same route by the same rules:
 *
 * 1. plan it from the ledger and the keys this account adopted
 *    (`planWriterRoute`): the live epoch's writer key and the certificate
 *    that covers the kind;
 * 2. judge the planned write with the reader's own judge (`judgeWrite`, the
 *    facts `writerJudgmentOf` builds for every fold). Only `stands` is sent:
 *    a write that would be held is never sent silently, the user is told;
 * 3. once every other check has passed, `armWriterRoute` registers the
 *    writer key for NIP-42 on the Community's relays only.
 */

import { writerJudgmentOf, type WriterContext } from "@/lib/concord/chat";
import type { FoldedControl } from "@/lib/concord/control";
import { channelBindingTags } from "@/lib/concord/stream";
import { registerStreamKeys } from "@/lib/concord/stream-auth";
import type { Channel, Community } from "@/lib/concord/types";
import { planWriterRoute, type WriterRoute } from "@/lib/concord/writer-send";
import { judgeWrite, type WriterVerdict } from "@/lib/concord/writers";
import { readWriterKeys } from "@/services/concord-writer-keys";

/** Said when the reader's own judge wouldn't stand the write. */
export const WRITE_WOULD_BE_HELD_NOTICE =
  "Other readers wouldn't show this in this channel right now, so it wasn't sent.";

/**
 * The writer route for a write of `kind` at `ms`, or an `Error` whose message
 * is the user-facing reason. Call only where `writesMoveAway` says the write
 * moves.
 */
export async function routeWriterWrite(args: {
  community: Community;
  channel: Channel;
  folded: FoldedControl;
  self: string;
  kind: number;
  /** The send time the rumor will carry (epoch ms). */
  ms: number;
  context: WriterContext;
  nowSecs?: number;
}): Promise<WriterRoute> {
  const { community, channel, folded, kind, ms } = args;
  const self = args.self.toLowerCase();
  const ledger = folded.writers?.get(channel.idHex);
  if (!ledger) throw new Error(WRITE_WOULD_BE_HELD_NOTICE);
  const keys = await readWriterKeys(args.self, community.idHex);
  const plan = planWriterRoute({
    communityIdHex: community.idHex,
    channelIdHex: channel.idHex,
    readStream: channel.current.group,
    self,
    kind,
    ledger,
    keys,
  });
  if (!plan.ok) throw new Error(plan.reason);
  const verdict = judgeOwnWrite({
    community,
    channel,
    folded,
    self,
    kind,
    ms,
    route: plan.route,
    context: args.context,
    nowSecs: args.nowSecs ?? Math.floor(Date.now() / 1000),
  });
  if (verdict !== "stands") throw new Error(WRITE_WOULD_BE_HELD_NOTICE);
  return plan.route;
}

/**
 * Arm a planned route for publishing: register the writer key for NIP-42 on
 * the Community's relays only, so a relay that serves the address only to
 * its key takes the publish. Called once every check has passed, just before
 * the wrap is built.
 */
export function armWriterRoute(route: WriterRoute, relays: string[]): void {
  registerStreamKeys([{ pk: route.stream.pk, sk: route.stream.sk }], relays);
}

/** The verdict every reader holding this fold would give the planned write. */
export function judgeOwnWrite(args: {
  community: Community;
  channel: Channel;
  folded: FoldedControl;
  self: string;
  kind: number;
  ms: number;
  route: WriterRoute;
  context: WriterContext;
  nowSecs: number;
}): WriterVerdict {
  const { community, channel, folded, route } = args;
  const ledger = folded.writers?.get(channel.idHex);
  if (!ledger) return "held";
  const judgment = writerJudgmentOf(
    folded,
    community.idHex,
    channel.idHex,
    ledger,
    args.nowSecs,
    args.context,
  );
  return judgeWrite(
    {
      author: args.self,
      kind: args.kind,
      ms: args.ms,
      tags: [
        ...channelBindingTags(channel.idHex, channel.current.epoch),
        ...route.tags,
      ],
      writerAddress: route.writerAddress,
    },
    judgment,
  );
}

/**
 * Why the composer is withheld in a Channel whose ledger moves posts, or
 * `undefined` when this account can post there: a planned kind 9 must route
 * and stand. Signs nothing.
 */
export async function writerComposerNotice(args: {
  community: Community;
  channel: Channel;
  folded: FoldedControl;
  self: string;
  context: WriterContext;
  kind: number;
}): Promise<string | undefined> {
  try {
    await routeWriterWrite({ ...args, ms: Date.now() });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : WRITE_WOULD_BE_HELD_NOTICE;
  }
}
