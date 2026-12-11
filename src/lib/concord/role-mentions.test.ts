/**
 * Role mentions, CORD-03 §3 and CORD-04 §8. Every case cites the rule it pins;
 * on `main` the `role` tag was ignored everywhere, so none of them held.
 */

import { describe, expect, it } from "vitest";
import { effectiveRoleMentions } from "@applesauce/concord/helpers";

import type { FoldedControl } from "./control";
import {
  heldRolesOf,
  MAX_ROLE_MENTIONS,
  roleMentionContextOf,
  roleMentionJudgeOf,
  roleMentionsOf,
  roleMentionsReader,
} from "./role-mentions";
import { Permissions, type Role } from "./roles";
import { roleMentions as roleMentionTransformer } from "@/lib/role-mention-transformer";

const OWNER = "0".repeat(63) + "1";
const AUTHOR = "a".repeat(64);
const MOD = "b".repeat(64);
const READER = "c".repeat(64);
const BANNED = "d".repeat(64);

const id = (n: number) => n.toString(16).padStart(64, "0");
const BUILDERS = id(0xb1);
const QUIET = id(0xb2);
const MODS = id(0xb3);

function role(roleId: string, name: string, over: Partial<Role> = {}): Role {
  return {
    roleId,
    name,
    position: 5,
    permissions: 0n,
    scope: { kind: "server" },
    color: 0xff8800,
    ...over,
  };
}

function fold(): FoldedControl {
  return {
    roster: {
      roles: [
        role(BUILDERS, "Builders", { mentionable: true }),
        role(QUIET, "Quiet"),
        role(MODS, "Mods", { permissions: Permissions.MENTION_EVERYONE }),
      ],
      grants: [
        { member: READER, roleIds: [BUILDERS, QUIET] },
        { member: MOD, roleIds: [MODS] },
      ],
    },
    ownerHex: OWNER,
    channels: new Map(),
    banned: new Set([BANNED]),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [],
  };
}

const ctx = roleMentionContextOf(fold());
const msg = (content: string, tags: string[][], author = AUTHOR, kind = 9) => ({
  kind,
  author,
  content,
  tags,
});

describe("CORD-03 §3: which `role` tags count", () => {
  it("renders a tag beside `@` + the Role's current name", () => {
    expect(
      roleMentionsOf(msg("hi @Builders", [["role", BUILDERS]]), ctx).map(
        (m) => m.name,
      ),
    ).toEqual(["Builders"]);
  });

  it("byte for byte: no case folding, and a tag with no `@name` in the text is plain", () => {
    expect(
      roleMentionsOf(msg("hi @builders", [["role", BUILDERS]]), ctx),
    ).toEqual([]);
    expect(
      roleMentionsOf(msg("hi Builders", [["role", BUILDERS]]), ctx),
    ).toEqual([]);
  });

  it("only 64 lowercase hex", () => {
    expect(
      roleMentionsOf(msg("@Builders", [["role", BUILDERS.toUpperCase()]]), ctx),
    ).toEqual([]);
    expect(roleMentionsOf(msg("@Builders", [["role", "b1"]]), ctx)).toEqual([]);
  });

  it(`only the first ${MAX_ROLE_MENTIONS} distinct ids, unresolved ones included`, () => {
    const filler = Array.from({ length: 16 }, (_, i) => [
      "role",
      id(0x1000 + i),
    ]);
    expect(
      roleMentionsOf(msg("@Builders", [...filler, ["role", BUILDERS]]), ctx),
    ).toEqual([]);
    // A repeat is one id, not two.
    const repeated = Array.from({ length: 15 }, () => ["role", id(0x2000)]);
    expect(
      roleMentionsOf(msg("@Builders", [...repeated, ["role", BUILDERS]]), ctx),
    ).toHaveLength(1);
  });

  it("an Edit (kind 3302) carries no mentions of its own", () => {
    expect(
      roleMentionsOf(msg("@Builders", [["role", BUILDERS]], AUTHOR, 3302), ctx),
    ).toEqual([]);
  });

  it("a threaded reply (kind 1111) counts like a message", () => {
    expect(
      roleMentionsOf(msg("@Builders", [["role", BUILDERS]], AUTHOR, 1111), ctx),
    ).toHaveLength(1);
  });
});

describe("CORD-04 §8: who a role mention notifies", () => {
  it("a mentionable Role notifies whoever wrote it", () => {
    const [m] = roleMentionsOf(msg("@Builders", [["role", BUILDERS]]), ctx);
    expect(m.notifies).toBe(true);
  });

  it("an unmentionable Role renders but notifies only from a MENTION_EVERYONE holder", () => {
    const [plain] = roleMentionsOf(msg("@Quiet", [["role", QUIET]]), ctx);
    expect(plain).toMatchObject({ name: "Quiet", notifies: false });
    const [fromMod] = roleMentionsOf(
      msg("@Quiet", [["role", QUIET]], MOD),
      ctx,
    );
    expect(fromMod.notifies).toBe(true);
    // The owner holds every bit.
    const [fromOwner] = roleMentionsOf(
      msg("@Quiet", [["role", QUIET]], OWNER),
      ctx,
    );
    expect(fromOwner.notifies).toBe(true);
  });

  it("MENTION_EVERYONE counts server-wide only: a legacy Role scoped to one Channel grants nothing", () => {
    const f = fold();
    const SCOPED = id(0xb4);
    const SCOPER = "f".repeat(64);
    f.roster.roles.push(
      role(SCOPED, "Scoped", {
        permissions: Permissions.MENTION_EVERYONE,
        scope: { kind: "channel", channelId: "9".repeat(64) },
      }),
    );
    f.roster.grants.push({ member: SCOPER, roleIds: [SCOPED] });
    const [m] = roleMentionsOf(
      msg("@Quiet", [["role", QUIET]], SCOPER),
      roleMentionContextOf(f),
    );
    expect(m.notifies).toBe(false);
  });

  it("a banned author pings nobody", () => {
    const [m] = roleMentionsOf(
      msg("@Builders", [["role", BUILDERS]], BANNED),
      ctx,
    );
    expect(m.notifies).toBe(false);
  });

  it("pings a reader only through a Role they hold, never their own message", () => {
    const held = heldRolesOf(fold(), READER);
    expect(
      roleMentionsReader(
        msg("@Builders", [["role", BUILDERS]]),
        ctx,
        held,
        READER,
      ),
    ).toBe(true);
    expect(
      roleMentionsReader(
        msg("@Mods", [["role", MODS]], OWNER),
        ctx,
        held,
        READER,
      ),
    ).toBe(false);
    expect(
      roleMentionsReader(
        msg("@Builders", [["role", BUILDERS]], READER),
        ctx,
        held,
        READER,
      ),
    ).toBe(false);
  });

  it("roleMentionJudgeOf reads stored rows, and is absent for a reader holding no Role", () => {
    const judge = roleMentionJudgeOf(fold(), READER)!;
    expect(
      judge({
        kind: 9,
        pubkey: AUTHOR,
        content: "@Quiet",
        tags: [["role", QUIET]],
      }),
    ).toBe(false);
    expect(
      judge({
        kind: 9,
        pubkey: MOD,
        content: "@Quiet",
        tags: [["role", QUIET]],
      }),
    ).toBe(true);
    expect(roleMentionJudgeOf(fold(), "e".repeat(64))).toBeUndefined();
  });
});

describe("rendering `@name`", () => {
  it("claims the longest name first, so @Mods never eats the front of @Moderators", () => {
    const tree = {
      type: "root",
      children: [{ type: "text", value: "hey @Moderators and @Mods" }],
    };
    roleMentionTransformer([
      { name: "Mods", color: 0, notifies: true },
      { name: "Moderators", color: 0, notifies: false },
    ])()(tree as never);
    const nodes = (tree.children as Array<{ type: string; name?: string }>)
      .filter((n) => n.type === "roleMention")
      .map((n) => n.name);
    expect(nodes).toEqual(["Moderators", "Mods"]);
  });
});

describe("agrees with the library's effectiveRoleMentions", () => {
  const libRoles = fold().roster.roles.map((r) => ({
    role_id: r.roleId,
    name: r.name,
    permissions: r.permissions.toString(),
    color: r.color,
    display: false,
    mentionable: r.mentionable === true,
    deleted: false,
  }));
  const permsOf = (author: string) =>
    author === OWNER
      ? (1n << 64n) - 1n
      : author === MOD
        ? Permissions.MENTION_EVERYONE
        : 0n;
  const cases = [
    msg("@Builders @Quiet", [
      ["role", BUILDERS],
      ["role", QUIET],
    ]),
    msg(
      "@Builders @Quiet",
      [
        ["role", BUILDERS],
        ["role", QUIET],
      ],
      MOD,
    ),
    msg(
      "@Builders @Quiet",
      [
        ["role", QUIET],
        ["role", BUILDERS],
      ],
      OWNER,
    ),
    msg("@builders", [["role", BUILDERS]]),
    msg(
      "@Mods",
      [
        ["role", MODS.toUpperCase()],
        ["role", MODS],
      ],
      MOD,
    ),
    msg("@Builders", [
      ...Array.from({ length: 16 }, (_, i) => ["role", id(0x3000 + i)]),
      ["role", BUILDERS],
    ]),
    msg("@Builders", [["role", BUILDERS]], AUTHOR, 3302),
    msg("@Builders", [["role", BUILDERS]], BANNED),
  ];

  it.each(cases.map((c, i) => [i, c] as const))(
    "case %i: the notifying ids match",
    (_, c) => {
      const lib = effectiveRoleMentions(
        { kind: c.kind, content: c.content, tags: c.tags },
        libRoles as never,
        permsOf(c.author),
        { authorBanned: c.author === BANNED },
      );
      const ours = roleMentionsOf(c, ctx)
        .filter((m) => m.notifies)
        .map((m) => m.id);
      expect(ours).toEqual(lib);
    },
  );
});
