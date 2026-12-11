/**
 * Role mentions (CORD-03 §3, CORD-04 §8), read side only.
 *
 * A message names a Role with a `["role", <role_id>]` tag beside the text
 * `@<name>`. The tag counts only beside "`@` followed by the Role's current
 * name byte for byte", only as 64 lowercase hex, and only the first 16
 * distinct ones. It notifies the Role's holders when the Role is `mentionable`
 * or the author holds MENTION_EVERYONE; otherwise it renders as plain text. A
 * banned author pings nobody, and an Edit pings nobody (callers judge the
 * original message's tags, never an Edit's).
 *
 * This mirrors the library's `effectiveRoleMentions`, which this module cannot
 * import: the notifier and the unread scan are in the eager graph, and the
 * library is kept out of the entry chunk (`roles-v2.ts`).
 * The differential cases in `role-mentions.test.ts` pin the two to the same
 * notifying ids.
 *
 * Grimoire writes no role mentions: it reads and renders them.
 */

import type { FoldedControl } from "@/lib/concord/control";
import { isAuthorized, Permissions } from "@/lib/concord/roles";

/** CORD-03 §3: at most 16 role mentions per message are honoured. */
export const MAX_ROLE_MENTIONS = 16;

const ROLE_ID = /^[0-9a-f]{64}$/;

/** A Role as a role mention needs it: its current name and whether anyone may ping it. */
export interface MentionableRole {
  id: string;
  name: string;
  color: number;
  mentionable: boolean;
}

/** One honoured role mention in a message. */
export interface RoleMention {
  id: string;
  name: string;
  color: number;
  /** Whether it notifies the Role's holders (CORD-04 §8). */
  notifies: boolean;
}

/** What judging a Community's role mentions needs, built once per fold. */
export interface RoleMentionContext {
  /** Standing, undeleted Roles by id. */
  roles: ReadonlyMap<string, MentionableRole>;
  /** Whether `author` holds MENTION_EVERYONE server-wide (the owner does). */
  mayMentionAll: (author: string) => boolean;
  banned: ReadonlySet<string>;
}

/** The context for one Community, from its fold. */
export function roleMentionContextOf(
  folded: FoldedControl,
): RoleMentionContext {
  const roles = new Map<string, MentionableRole>();
  for (const role of folded.roster.roles) {
    roles.set(role.roleId.toLowerCase(), {
      id: role.roleId.toLowerCase(),
      name: role.name,
      color: role.color,
      // A legacy (vsk 1) Role carries no `mentionable`: only a
      // MENTION_EVERYONE holder pings it.
      mentionable: role.mentionable === true,
    });
  }
  return {
    roles,
    // Server-wide only (CORD-04 §8): a legacy Role scoped to one Channel
    // grants nothing here. Roles v2 Roles are all server-scoped.
    mayMentionAll: (author) =>
      isAuthorized(
        {
          ...folded.roster,
          roles: folded.roster.roles.filter((r) => r.scope.kind === "server"),
        },
        author,
        folded.ownerHex,
        Permissions.MENTION_EVERYONE,
      ),
    banned: folded.banned,
  };
}

/**
 * The role mentions `message` honours, in tag order. `content` is the text as
 * displayed (an edited message's current text); `tags` are always the
 * original message's.
 */
export function roleMentionsOf(
  message: {
    kind?: number;
    author: string;
    content: string;
    tags: readonly (readonly string[])[];
  },
  ctx: RoleMentionContext,
): RoleMention[] {
  if (
    message.kind !== undefined &&
    message.kind !== 9 &&
    message.kind !== 1111
  ) {
    return [];
  }
  const out: RoleMention[] = [];
  const seen = new Set<string>();
  const banned = ctx.banned.has(message.author);
  let pings: boolean | undefined;
  for (const tag of message.tags) {
    if (
      !Array.isArray(tag) ||
      !tag.every((v) => typeof v === "string") ||
      tag[0] !== "role" ||
      typeof tag[1] !== "string" ||
      !ROLE_ID.test(tag[1]) ||
      seen.has(tag[1])
    ) {
      continue;
    }
    if (seen.size === MAX_ROLE_MENTIONS) break;
    seen.add(tag[1]);
    const role = ctx.roles.get(tag[1]);
    if (!role || !role.name || !message.content.includes(`@${role.name}`)) {
      continue;
    }
    pings ??= !banned && ctx.mayMentionAll(message.author);
    out.push({
      id: role.id,
      name: role.name,
      color: role.color,
      notifies: !banned && (role.mentionable || pings),
    });
  }
  return out;
}

/** Whether `message` pings `reader` through a Role they hold. */
export function roleMentionsReader(
  message: Parameters<typeof roleMentionsOf>[0],
  ctx: RoleMentionContext,
  heldRoles: ReadonlySet<string>,
  reader: string,
): boolean {
  if (heldRoles.size === 0 || message.author === reader) return false;
  return roleMentionsOf(message, ctx).some(
    (m) => m.notifies && heldRoles.has(m.id),
  );
}

/** The Role ids `member` holds by the fold's Grants. */
export function heldRolesOf(
  folded: FoldedControl,
  member: string,
): Set<string> {
  const out = new Set<string>();
  for (const grant of folded.roster.grants) {
    if (grant.member !== member) continue;
    for (const id of grant.roleIds) out.add(id.toLowerCase());
  }
  return out;
}

/**
 * A predicate over stored rows: whether one pings `reader` through a Role
 * they hold. Undefined when the reader holds no Role, so callers skip it.
 */
export function roleMentionJudgeOf(
  folded: FoldedControl,
  reader: string,
):
  | ((row: {
      kind: number;
      pubkey: string;
      content: string;
      tags: string[][];
    }) => boolean)
  | undefined {
  const held = heldRolesOf(folded, reader);
  if (held.size === 0) return undefined;
  const ctx = roleMentionContextOf(folded);
  return (row) =>
    roleMentionsReader(
      {
        kind: row.kind,
        author: row.pubkey,
        content: row.content,
        tags: row.tags,
      },
      ctx,
      held,
      reader,
    );
}
