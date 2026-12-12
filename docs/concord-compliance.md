# Concord compliance

Grimoire's Concord implementation audited against the Concord specification
(CORD-01 to CORD-08) at spec head
[`7e4eb23`](https://github.com/concord-protocol/concord/commit/7e4eb233e057d32c7a2dce72abfcac05f54e0692)
(2026-11-25, "CORD-03 §1 Locked Channels"). Code audited: `main` at `bb70958`.
Re-audited at `d9cc3c5` on 2026-12-11: the spec's `main` is still `7e4eb23`
(open drafts #16, #17 and #22 are unmerged), so the re-audit re-scored stale
rows and applied the owner's [scope decisions](#scope-decisions-owner-11-dec-2026).

This document is the ledger the fix PRs cite. Every row is one normative rule
(a MUST / SHOULD / MAY, or a declarative reader rule), its status in grimoire,
and the file and line where that status was read off. Line numbers drift; the
rule text and the file name are the durable part.

## How to read a status

| Status | Meaning |
| --- | --- |
| implemented | the rule is enforced, at the cited line |
| partial | enforced in part; the note says which half is missing |
| missing | nothing in grimoire enforces it |
| divergent | grimoire does something *different* from the spec; the note says what |
| n/a | a writer-side rule for an event grimoire never produces (verified against `send.ts` and `concord-publish.ts`), or a relay/broker duty |

Grimoire **writes**: chat messages (9/1111), reactions (7), self-deletes (5),
edits (3302), at a restricted Channel's writer address where its ledger moves
them, private zaps, a Guestbook Join (3306), voice presence (23313), and its own
Community List (33302 only; the retired 13302 is read, never written since plan
item 4a). It **never writes** Control
editions, rekeys, snapshots, kicks, timeouts, nicknames, invite links or Direct
Invites. So the writer half of CORD-04/05/06 is n/a, and the reader half is
where the gaps are.

## Summary

578 rules. Counted from the tables below. The tables are the audit at
`bb70958`, re-scored for every PR since: #465–#471 (checked against the code
on `main`, not the PR bodies), #476 (Roles v2) and the CORD-04 §8–§9 rows
of the channel-permissions (#478), Timeouts (#479) and Nicknames (#480) PRs, the CORD-03 §2 sealed-metadata rows, the CORD-03 §1 restricted- and Locked-Channel reader, the access-plane reader for writer and certifier keys, writing at writer addresses, read-key deliveries, and read-only history deliveries, then the re-audit at `d9cc3c5`
([Gap classification](#gap-classification-re-audit-at-d9cc3c5)), then plan
item 8 (CORD-07 §4–§5 call presence, 9 rows), plan item 5 (member write hygiene and key entitlement), plan item 7 (channel display, then role mentions), plan item 2 (library codecs: App. B event cap, CORD-04 §7 lowercase `keys`), plan item 9 (CORD-07 §7 reader-side call moderation, 13 rows), plan item 6 (leaving a Community), plan item 4a (Community List: seed reads, 13302 no longer written, extensions verbatim) and plan item 4b (CORD-06 rotations read through the library's codec, 7 rows). Plan item 3 changed no row: the legacy fold was not migrated ([Plan item 3 outcome](#plan-item-3-outcome)). The late-sibling follow-up (CORD-06 §3 down-only heal) rewrote two rows' notes and changed no status, so no count moved. The left-out notice follow-up (CORD-06 §2) rewrote two rows' notes and one "Library vs spec" item; the "visibly removes" row stays partial, so no count moved. The held-Banlist fix (CORD-04 §4, the hole plan item 3 found) moved one row, missing → implemented, and rewrote three rows' notes ([Plan item 3 outcome](#plan-item-3-outcome)). Line numbers in untouched rows still refer
to `bb70958`.

| Status | Rules |
| --- | --- |
| implemented | 431 (430 before the held-Banlist fix; 425 before plan item 4b; 423 before plan item 4a; 420 before plan item 7b; 419 before plan item 6; 406 before plan item 9; 404 before plan item 2; 397 before plan item 7; 391 before plan item 5; 377 before the re-audit) |
| partial | 59 (61; 61; 60; 62; 64; 64; 68; 76) |
| missing | 17 (18; 20; 23; 24; 35; 38; 39; 47) |
| divergent | 8 (9; 11; 11; 12; 16; 17; 20) |
| n/a | 63 (58) |

Per section:

| CORD | Rules | implemented | partial | missing | divergent | n/a | What is missing, in one line |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01 Private Streams | 41 | 29 | 2 | 4 | 1 | 5 | `concord/wrap-owner` deletions; relay deletion policy |
| 02 Communities | 121 | 96 | 11 | 5 | 0 | 9 | Community List fragment split on overflow; restoring a lost Join |
| 03 Channels | 66 | 45 | 11 | 4 | 1 | 5 | pre-conversion history in a converted Channel; Categories on legacy Communities; forum and titled-post presentation |
| 04 §1–5 Roles, Banlist, citations | 96 | 63 | 18 | 2 | 4 | 9 | fork siblings and withheld-head rules on the legacy Roster |
| 04 §6–10 removals, pins, ACL, Tenure, nicknames | 78 | 56 | 8 | 0 | 1 | 13 | partial rows only (see the table) |
| 05 Invites | 45 | 38 | 1 | 0 | 0 | 6 | untagged Direct Invite in the general giftwrap inbox |
| 06 Rekeys | 57 | 42 | 5 | 1 | 0 | 9 | sever carried through adoption; warning on a split Community downgraded by a legacy blob |
| 07 + 08 Calls, Disappearing | 74 | 62 | 3 | 1 | 1 | 7 | voice view (MAY); joining iroh (later) |

## Where the implementation comes from

`src/lib/concord/*` and `src/services/concord-*` are a port of the **armada**
client (Soapbox's Concord web client) at its commit `bc19d1f`, as the headers
of every ported file say. That snapshot predates three spec merges:

- **#23** (2026-11-09) CORD-05 §1 — authenticate the `community_root` at
  accept (the genesis anchor).
- **#25** (2026-11-09) "Channels, Roles and Voice" — Roles v2 (`vsk 13`,
  `@everyone`, rank keys, marked editions `eh`/`eb`), channel permissions
  (`vsk 14` overwrites, `vsk 17` sync), Categories (`vsk 15`), Tenure
  (`vsk 16`), Timeouts (3314), Nicknames (3315), role mentions, call
  moderation directives (23314), peer-to-peer calls.
- **#27** (2026-11-25) CORD-03 §1 Locked Channels, scoped writer certificates,
  sealed history (3321); CORD-03 §2 `history`; CORD-04 §8 reactions an author
  couldn't make; CORD-02 §5 the joiner's snapshot rule.

Grimoire therefore folds the **legacy Roster only** (`vsk 1` Roles with
`position` and `scope`). CORD-04 §2 calls activating Roles v2 "a flag day":
a client that does not implement it "drops every action taken under
authority it can't see, a Refounding included, so it stops following the
Community at the next rotation a new-style admin performs." Grimoire is that
client today. In a Community that has activated Roles v2:

- `vsk 13` editions are stored and ignored; `vsk 1` Roles keep conferring
  authority the spec says "stand for nothing" (`control.ts:744`);
- Grants naming `vsk 13` role ids resolve to nothing, so every v2 admin is
  roleless here: their channel, metadata, banlist and pin editions fail
  authorization, their kicks are dropped, and their Refoundings fail the
  `BAN` check (`concord-rekey-watch.ts:357`) — the community freezes at that
  epoch;
- the member list shows the owner as admin and everyone else as a plain
  member.

The derivations are not the problem: all 21 of the spec's Appendix A.6 test
vectors that grimoire can derive pass (`derive-spec-vectors.test.ts`), and the
nine labels grimoire lacks (`everyone`, `acl`, `sync`, `writers`, `tenure`,
`edition-binding`, `channel-writer`, `channel-access`, `wrap-owner`) were
computed through its raw A.1/A.2 helpers during the audit and match too. The
edition-hash vector (`3c1d4111…`) reproduces from `version.ts`; the marked
form (`462cc81a…`) would reproduce by appending the label and signer, but
nothing computes it.

## Library decision: `@applesauce/concord`

### What happened in applesauce

applesauce (hzrd149) implemented Concord as `packages/concord`
("applesauce-concord", July–August 2026, published only as `0.0.0-concord-*`
snapshots) and removed it from the monorepo on 2026-09-09
(`3c74583 docs(25.5): research Concord removal`, `a5bbfa0 chore(25.5-01):
remove concord workspace surface`). The removal was a **repository
extraction before the v7.0.0 release**, not an abandonment: the planning
records say "Concord leaves this monorepo before v7 (user, 2026-09-09) … the
separate Concord repository owns its future releases", so that thirteen core
packages could ship 7.0.0 in a `linked` changeset group without Concord's
cadence. An earlier seed ("review Concord protocol compatibility before
stable release") shows spec churn was a concern; the new repo answers it by
pinning the spec as a git submodule.

### The library today

| | `@applesauce/concord` | grimoire's port |
| --- | --- | --- |
| Source | github.com/hzrd149/applesauce-concord, JSR `@applesauce/concord` | `src/lib/concord`, `src/services/concord-*` |
| Version / activity | 0.3.0 (2026-11-30); 156 commits; last commit 2026-12-02 | armada `bc19d1f` port; last spec-facing change #432 |
| Spec target | submodule `refs/concord` pinned at **`7e4eb23`** (current head) | pre-#23/#25/#27 |
| Roles v2, ACL, Tenure, Writers ledger, Locked channels, Timeouts, Nicknames | yes (`helpers/roles-v2.ts`, `channel-permissions.ts`, `channel-sync.ts`, `writers.ts`, …) | no |
| Tests | 318 test files, ~65k lines; a MUST/SHOULD **conformance ledger** of 204 entries (195 covered, 10 residual) | 66 Concord test files |
| License | MIT | — |
| Runtime | browsers, Deno, Node, Bun; Deno-first, published to JSR (npm alias `@jsr/applesauce__concord` via `npm.jsr.io`, verified to import under Node 24) | — |
| Dependencies | applesauce **v7** (`core ^7.1.3`, `relay ^7.2.0`, `signers ^7.3.0`, `loaders ^7.4.0`, `common`, `extra`), rxjs, nostr-idb | applesauce **v6** (`core ^6.2.0`, `relay ^6.2.1`, …) |
| Minified size (esbuild, applesauce/noble/rxjs external) | `/helpers` 161 KB (52 KB gzip); full client 995 KB (305 KB gzip) | 14 core lib modules 237 KB (83 KB gzip), plus services and hooks |
| Architecture | `ConcordClient` owns sync, storage (`nostr-idb`), auth and key material; accepts an injected v7 `RelayPool`; six barrels (`/helpers` is pure, no I/O) | Dexie tables, Jotai, a dedicated Concord pool via `createResumablePool()`, `relay-resume` |

### Recommendation

**Adopt `@applesauce/concord`, in two steps, and not as a drop-in.**

1. **Prerequisite: move grimoire to applesauce v7.** The library imports
   `applesauce-core/helpers` at runtime from every barrel but `/helpers`'s
   leaf modules, and its `RelayPool`/`EventStore` types are v7's. Pulling it
   in on v6 nests a second applesauce-core, and two event stores with
   different `verifyEvent` wiring is exactly the class of bug CLAUDE.md
   warns about. Dependabot already proposes the relay (#450) and wallet
   (#451) bumps; the upgrade is an owner decision and its own PR series.
2. **Then adopt the protocol layers first** (`/helpers`, `/factories`,
   `/operations`, `/casts`): the fold (Roles v2, marked editions, ACL
   resolution, Tenure, Writers ledger), the Community List canonical form,
   the invite codecs. These are pure and side-effect free, so they slot
   under grimoire's existing relay, storage and auth layer, which must stay
   grimoire's (singleton pools, `BlockingRelayPool`, resume-after-sleep,
   `relayAuthManager`). Evaluate the `ConcordClient` engine separately
   afterwards; it duplicates sync, storage and auth that grimoire already
   owns and would need the pool-injection and auth-handler seams checked
   against the exceptions in CLAUDE.md.

Why not keep ours: the 131 missing and 42 divergent rules above are mostly
one program, Roles v2 and everything built on it (channel permissions,
Tenure, Timeouts, Nicknames, restricted and Locked Channels, sealed
metadata). applesauce-concord implemented that in roughly 70k lines over
four months, with a conformance ledger, under the author of grimoire's own
base stack. Re-porting it from armada would duplicate a maintained MIT
library and arrive later than the flag day. Why not switch today: the v6/v7
split, the 0.x API churn (every minor so far had breaking changes), and the
size of the engine. Until the upgrade, **keep ours and close the bounded,
security-relevant gaps** that do not depend on Roles v2 (the plan below).

Pieces worth borrowing now regardless: the conformance-ledger shape (this
document is it), and its factories as **interop fixtures** (`node` can import
`@jsr/applesauce__concord/factories` and mint a Community whose planes
grimoire's fold then has to read; that is the reference-implementation test
the spec repo itself does not ship).

## Adoption plan

Step 1 of the recommendation above landed in #472 (applesauce v7, one copy of
`applesauce-core`). This section is step 2: which layers of
`@applesauce/concord` grimoire takes, and why. Grimoire's relay, storage and
auth layer stays its own throughout (singleton and exception pools via
`createResumablePool()`, `relay-resume`, `relayAuthManager`, Dexie).

### The dependency

| | |
| --- | --- |
| Install | `"@applesauce/concord": "npm:@jsr/applesauce__concord@0.4.0"` (0.3.0 until plan item 1), exact pin (every 0.x minor so far broke API). `.npmrc` already maps `@jsr` to `npm.jsr.io`, so `npm ci` (CI, Vercel, the Android build) resolves it from the lockfile |
| License | MIT (hzrd149) |
| Dependencies | all eleven satisfied by grimoire's v7 set; `npm install` adds four packages (`applesauce-extra` 7.4.1 and nested `@noble/*` 2.x copies). One `applesauce-core` (7.1.3), no second React |
| Spec target | submodule `refs/concord` pinned at `7e4eb23`, the spec head this ledger audits |
| Bundle | only `/helpers` is imported, lazily (`roles-v2.ts`): 173.8 kB (54.4 kB gzip) at 0.4.0, 163.5 kB (51.1 kB gzip) at 0.3.0, plus a 4.9 kB chacha chunk, fetched the first time a Community's Control Plane carries a `vsk 13` edition at `@everyone`. The preload set in `index.html` is unchanged; the adapter adds 1.3 kB gzip to the eager shared chunk. `main.eager-imports.test.ts` keeps the library out of the entry graph |

The library's own suites for the adopted layer were run with Deno 2.9.8
against its source at `c2eb843` (0.3.0 plus CLI-only commits):
`helpers/__tests__/control`, `permissions`, `channel-permissions`,
`e2e/authority/` and `conformance/`: 30 test files, 107 steps, all pass.

### Per layer

| Layer | Decision | Why |
| --- | --- | --- |
| `/helpers` `foldControl`, the Control fold | **Adopt for Communities on Roles v2**, wrapped by `src/lib/concord/roles-v2.ts`; **keep grimoire's** for the legacy Roster | Roles v2's authority graph (rank keys, `@everyone`, marked editions, fork siblings, the legacy list, Tenure, ACL, Writers) is the program this ledger's missing rows add up to, and the library implements it to `7e4eb23`. A v2 Community is folded by the library *whole*: activation changes who is authorized for every entity, so a mixed fold has no single answer. Legacy Communities keep grimoire's fold: it was hardened against this ledger (#465–#471), and the differential run below found the library's legacy mode diverging from the spec in four places (eleven, after plan item 3). No spec reason to change behaviour for existing users |
| `/helpers` permission math (`resolveStanding`, `canActOn`, `refoundAuthority`) | **Reached through the mapping, not called** | `roles-v2.ts` maps the library's standing Roster onto grimoire's `CommunityRoles`: rank keys become dense positions, which preserve strict order and equality; suspended support maps to nothing, as `refoundAuthority` reads it. Every existing gate (`hasPermission`, `canActOnMember`, `citationSatisfied`, the rekey watch) then judges a v2 Community correctly without a second code path |
| `/helpers` channel permissions, Guestbook fold (`foldMembers`: Timeouts 3314, Nicknames 3315) | **Next slice** (CORD-04 §8–§10) | Needs the library's `CommunityState` kept beside `FoldedControl`, and the Guestbook ingest to stop refusing 3314/3315 |
| `/helpers` sealed private-channel metadata | **Adopted** (CORD-03 §2) | `roles-v2.ts` hands the fold every held channel key (current and priors); the library opens each seal under its own epoch, checks `prev`, and reads `creator` for §8 |
| `/helpers` Writers ledger | **Adopted** (CORD-03 §1, read side) | The library folds the ledger; `roles-v2.ts` projects it onto `WritersView`. Certificate checks, the "What stands" judge and the departure fold are ported (`writers.ts`, MIT, from `src/helpers/writers.ts` and `src/helpers/channel-chat.ts` at `c2eb843`), since `/helpers` doesn't export them. `/client`'s orchestration is not taken: fetching and storage stay grimoire's |
| `/helpers` chat, rekey, invite and Community List codecs; derivations | **Keep grimoire's** | Each was aligned with the spec by #465–#471 and is wired into grimoire's storage; all of A.6's derivable vectors pass in `derive-spec-vectors.test.ts` (now `everyone` too). Revisit per codec when a gap needs the library's version |
| `/operations`, `/factories` | **Not adopted** | Grimoire writes no Control editions. Tests mint fixtures by hand from the spec (`src/test/concord-roles-v2.ts`) so the library is checked against the spec, not against its own writer. Adopt the factories when grimoire grows admin UI (Timeouts, Nicknames) |
| `/casts` | **Not adopted** | `EventCast` accessors over list documents grimoire already reads |
| `/client` (`ConcordClient`) | **Not adopted** | Owns sync, envelope storage, auth and key material; it would duplicate grimoire's and sit outside the pool rules in CLAUDE.md |

### Library vs spec

`control.test.ts`, grimoire's legacy-Roster suite, was run once through the
library's fold behind a temporary switch. Ten cases disagreed; five were
adapter artifacts (session floors and empty Grants the mapping does not
carry). The other four are the library's **legacy** mode departing from spec
text that does not scope these rules to Roles v2. In v2 mode the library
matches the spec on all four, pinned in `roles-v2.test.ts`:

1. CORD-04 §4: no 500-entry cap on a legacy Banlist (v2: capped).
2. CORD-04 §3: a legacy Role may carry bits its signer lacks (v2: refused).
3. CORD-04 §5: an uncited legacy Role or Grant edition is dropped, where the
   spec says it "MAY omit vac and is then judged on rank alone" (v2: seated).
4. CORD-04 §3: legacy authority counts bits held through Roles at or below
   the rank acted on (v2: only Roles strictly above).

Noted for upstream. None reaches grimoire, which keeps its own legacy fold.
No divergence was found on the Roles v2 fold itself.

Plan item 3 ran the migration for real (see
[Plan item 3 outcome](#plan-item-3-outcome)) and found seven more legacy-mode
departures, numbered 20–26 after the readings below. Each is pinned, both folds'
answers side by side, in
`src/lib/concord/interop/legacy-fold-differential.test.ts`:

20. CORD-04 §1 "Folding across a Refounding": a fresh joiner "accepts the
    highest authority-verified head as its baseline despite the dangling
    `prev`". The library refuses a non-owner **Grant** at version 2 or later
    whose predecessor is not held (`helpers/control.ts:1409-1411`), so after a
    compaction every Grant an admin last edited is dropped.
21. CORD-04 §1, the same for a non-owner **Role** edition (`:1538-1544`).
22. CORD-04 §3 "the fold resolves top-down from the owner and has exactly one
    answer". An admin handing a member the Role that member minted is a cycle
    in the library's dependency graph (the Role rests on the member's Grant
    entity, whose next version names the Role). It parks the Role and every
    Grant naming it (`:1590-1598`, "support-cycle").
23. CORD-04 §3 "A Grant naming a Role that resolves to nothing still stands,
    handing out the rest." The library requires every named Role to stand
    (`:1395-1399`) and falls back to the predecessor.
24. CORD-03 §2 "A reader cuts a `name` past 64 bytes". The library refuses a
    legacy Channel edition whose name is over the cap (`:901`), and a legacy
    Role's likewise (`:768`).
25. CORD-04 §4: the list is "replaced entire on every edit", and its
    "removals no rank checks" (§2). The library carries forward every entry
    the editor could not have banned (`:1863`), so a moderator's edit cannot
    lift a superior's ban.
26. CORD-04 §3: a Grant is "never to the signer themselves". The library lets
    a member strip their own Roles (`isSelfRemoval`, `:1107-1112`,
    `:1526-1531`).

One finding ran the other way: the library's legacy mode refuses a Banlist
edition signed by a member the list beneath it bans (CORD-04 §4, "a member
already on the held Banlist heads it only on a sealed standing"), and
grimoire's legacy fold seated it. Grimoire's fold has the rule now
(`foldBanlist`, `control.ts`); the same file pins both answers as equal.

Readings 1, 2, 4, 25 and 26 are editions (or entries) the library seats and
the spec refuses; an adapter can drop them. Readings 3 and 20–24 are editions
the spec seats and the library refuses. Reading 3 can still be guarded,
because `vac` sits outside the edition hash; 20–24 cannot.

The ported CORD-03 §1 judge (`judgeChannelChat` → `writers.ts`) departs from
the library where the library departs from the spec. Grimoire follows the
spec; noted for upstream, nothing filed:

5. CORD-03 §1 "What stands at the read address outside writer windows is
   judged by the Roster as it stands, exactly as in an open Channel (CORD-04
   §8)": an open Channel collapses a post lacking SEND_MESSAGES. The library
   holds (hides) it.
6. CORD-03 §1: a post at a writer address stands "while the read address
   takes posts … when dated at or past its window's start"; before that, only
   its certificate can make it stand. The library stands an uncertified one
   dated in an open stretch before its window on the Roster alone.
7. CORD-03 §1: "a client posts where the ledger it holds says, whatever its
   Roster reads". A Channel restricted by policy whose ledger isn't folded yet
   still posts, and is read, at its read address. The library treats that
   ledger as unavailable and holds every post.

The library at `c2eb843` reads no Locked window (no `rcert`, no quiet spans,
no `seal`, no kind 3321), so grimoire's Locked reader is written from the
spec alone. Two readings of the text it had to settle, noted here:

8. CORD-03 §1 Locked: `rights` is "a subset of ADD_REACTIONS and CONNECT".
   A scoped certificate naming other bits is still verified over the rights
   it names, and only those two bits are read from it; it never covers a post
   whatever it names.
9. CORD-03 §1 Quiet spans: a seal's run stays quiet "until the first window
   after it that isn't Locked", but a retired window keeps no `locked` flag.
   Only an `open` stretch or an unlocked writer window still on the ledger
   ends a seal's span here; a retired one (named in the head's `retired`)
   can't say it was unlocked.

Sealed history (kind 3321) is also absent from the library, so it is written
from the spec too. Readings settled there:

10. CORD-03 §1 Sealed history: "A wrap at the read address dated below
    `until` stands only as the seal names it." The sealer "judges each wrap as
    an arrival" and lists what stands, so a listed wrap stands without being
    judged again; an unlisted one is set aside (not flagged to managers, like a
    quiet-span drop), the owner's included. Only the reader's own posts still
    show to them, as everywhere ("its sender sees it").
11. The page's signer must be the owner or hold MANAGE_CHANNELS by the Roster
    as it stands; the spec names who seals but not what a reader checks.

The CORD-06 rotation reader (plan item 4b) takes the library's 3303 codec
(`parseRekeyResult`, `groupRotations`, `checkContinuity`, the blob decoders,
`rollForwardChannel`) and guards it where 0.4.0 departs from the spec text.
Each guard is in `rekey.ts` or `concord-rekey-watch.ts`, pinned by a case in
`interop/library-differential.test.ts` or `concord-rekey-watch.test.ts`:

12. CORD-06 §2 "A Rotator MAY extend a rotation … with chunks numbered past
    the original `n` declaring the new total": the library calls differing
    `n` an inconsistency and never completes the set. Grimoire completes it
    at every index up to the largest `n`.
13. CORD-06 §2 "a reader unions every chunk's blobs, including two chunks
    claiming one index": the library keeps the newest chunk per index and
    drops the other's blobs. Grimoire unions them, and where two blobs sit at
    its locator takes the lowest key that decodes: deterministic over the
    chunks held, not across clients holding different chunks (an honest
    re-send carries one key, CORD-06 §3).
14. CORD-06 §2 "`newepoch` MUST be `prevepoch + 1` … and a reader drops any
    other": the library's parser has no such check (its own reader gets it
    from continuity). Grimoire judges removal without continuity, so it
    refuses the chunk at parse. It also refuses epoch and chunk numbers that
    are not canonical decimal, where the library takes `\d+`.
15. CORD-06 §1 "A base blob wider than 136 bytes is a form this revision
    predates": the library refuses any width but 72, 104 and 136. Grimoire
    reads the frozen prefix, and the `control_root` only when it derives.
16. CORD-06 §2 "If any chunk contains your locator and its blob opens … no
    other chunk is needed": the library's reader adopts from an incomplete
    set only when the owner rotates the base. Grimoire adopts from any
    authorized rotation; only a removal needs every chunk.
17. CORD-06 §2 "A non-owner base rotation with no blob for the owner, or for
    a Grant holder its Rotator can't act on with `BAN`": the library applies
    it on Roles v2 only, reader and writer both (`keys.ts:1245`, `:918`). The
    spec does not scope it, so grimoire judges it on its own Roster for legacy
    and v2 alike. **Interop exposure:** a legacy Community's Refounding minted
    by a library client may leave out a Grant holder at or above the
    Rotator's rank (one who left with the Grant unrevoked, say). Library
    readers adopt it; grimoire, as the spec says, does not, and stays on the
    old epoch until a refreshed invite. It logs one debug line and, since
    the left-out follow-up, tells the reader in that Community's view
    (`LeftOutBanner`): "This community's keys changed and this device wasn't
    included. Ask a member for a new invite."
18. CORD-06 §2, §3: a rotation "cites the Grant it acts under", and one
    "citing a Grant not yet synced, waits". The library keeps the first
    chunk's `vac` and parks a set whose chunks cite differently, for good.
    Grimoire checks every chunk's citation: one that waits holds the
    rotation, two satisfied editions of one Grant do not.
19. `rekeyLocator` narrows the epoch to a JS number; grimoire derives the
    locator with the epoch exact (`derive.ts` `recipientLocator`).

Two places where the library is stricter than the spec's wording, kept as
they are: a 104- or 136-byte blob whose `control_pk` is not a curve point is
refused (no edition could ever be published at such an address), and a
`sever` tag with a third element is refused (the spec fixes the tag as
`["sever", "1"]`).

**Not adopted: `readRekey`, `readChannelRekey`, `rollForward`.** The two
readers carry departures 12, 13, 15, 16 and 17 inside, read one epoch ahead
(no lookahead walk across a missed rotation), know nothing of a join time (a
stale invite's history would read as a removal), and have no CORD-03 §2
conversion exception or keyless first key in `/helpers`. `rollForward` is
exported only over `ConcordKeys`: it derives every plane of the current and
each held root on every call, and `controlKeyFor` throws on material
grimoire reads leniently; the pure `rollForwardMaterial` beneath it is not
exported. So grimoire's walk and `applyAdoption` stay, and the differential
cases run the library's readers over the same stored rounds: on a plain
base adoption, a plain Channel adoption and a plain Channel removal they
agree with grimoire, field for field.

**The down-only re-read (CORD-06 §3) is grimoire's too.** The library does it
in `/client` (`sync/epoch-walk.ts`, not adopted); grimoire's is
`healHeldEpoch` in `concord-rekey-watch.ts`, sharing the library's
`isStrictlyLowerKey` so both order siblings alike. Three choices the spec
leaves open, each the conservative one: a late sibling's Rotator is judged
on the fold held now (one banned or demoted since is refused: it still holds
the prior root and could mint an arbitrarily low key); the read cutoff on
the root both siblings stepped off stays where the first adoption put it;
and a sibling with no blob for this reader is neither a convergence nor a
removal, as when both are in view. The held epoch settles before the next
one is read, as the library's walk does: a reader that finds both a lower
sibling and a rotation minted off the higher one takes the sibling, and
reaches the other branch only if its Rotator re-issues on the winning chain.

### Writing in restricted and Locked Channels (design)

CORD-03 §1 and §5, CORD-06 §1 at `7e4eb23`. Reader first (the access plane),
then writing through writer addresses.

**The access plane.** Every Channel, public or private, has one:
`group_key("concord/channel-access", community_root, channel_id,
root_epoch)` (`accessGroupKey`; spec vector A.6 pinned). Kind 3303 rumors
ride it under an encrypted seal, tagged `["delivery", "access"]` and never
`prevepoch`/`prevcommit`/`chunk`/`sever`: a delivery is never a rotation,
and grimoire refuses one shaped like a rotation rather than guess. The
reader fetches the plane of every Channel whose ledger's live entry is a
writer entry minted under the current root and whose key it is owed, from
an hour before that window's start (Concord wraps carry their real
`created_at`), from the rekey watch's poll (every 2 minutes, every 30
seconds while a key is owed), on Concord's own pool, answering NIP-42 as
the plane's key.

**Scopes and blobs.** The writer scope `sha256("concord/writer-scope" ‖
channel_id)` and certifier scope `sha256("concord/certifier-scope" ‖
channel_id)` bind 72-byte blobs `scope_id ‖ epoch_be ‖ secret`, NIP-44
under the deliverer↔recipient pairwise key, found at
`hkdf(deliverer ‖ recipient, "concord/recipient-pseudonym", scope_id,
epoch)`. Exactly 72 canonical bytes, scope and epoch equal to the tags, so a
writer blob can't pass as a certifier one or a read key.

**Delivery tags.** `writer` names the pubkey the secret claims; `cert`
(recipient, signature) a whole certificate; `rcert` (recipient, signature,
rights) a scoped one in Locked windows; `mint` part/parts. A recipient named
twice by `cert` (or `rcert`) gets none. A delivery holds at most 120 blobs.

**Adoption checks** (`judgeWriterDelivery`), every one before a byte is
kept: the delivery names the ledger's live writer epoch, minted under the
current root; the secret derives to exactly that entry's address (writer:
`group_key("concord/channel-writer", …)`) or key (certifier:
`getPublicKey(secret)`), and to the `writer` tag; the deliverer is unbanned
and is the epoch's minter or a MANAGE_CHANNELS holder; the reader is an
unbanned member, not away by the Guestbook. A certifier secret only to a
manager. A writer secret to a manager, or to a member the Roster lets post
(SEND_MESSAGES with VIEW_CHANNEL, resolved at the Channel; permissions this
client can't resolve are no grant) whom no `stop` in that window names; in
a Locked window also to a holder of ADD_REACTIONS, CONNECT or
MANAGE_MESSAGES, on a scoped certificate. At an epoch naming a certifier a
non-manager takes the key only with a certificate that certifier signed for
it (verified offline over the 3320 preimage); a manager may take it bare,
since it can certify itself. Retired epochs aren't adopted. The deliverer
check runs before the pairwise decrypt, and a wrap is opened once a session
per reader standing, so a flood of deliveries sealed by throwaway keys costs
the signer (a bunker, say) nothing.

**Key custody.** Writer and certifier secrets live in their own Dexie table,
`concordWriterKeys`, one row per (account, Community, Channel, scope), the
live epoch's only. That is the same custody as the root and channel keys
grimoire already holds (`concordAdoptions`, the membership vault):
decrypted at rest in this account's IndexedDB, never published (grimoire
writes no Community List entry for them), never logged (the watch logs a
fixed string on failure, never what it threw). They are wiped on logout
with the rest of the account's Concord state (`clearCommunities`) and when
a Community leaves the list (`replaceVault` → `pruneWriterKeys`): "a member
who leaves drops every writer and certifier secret it held". A separate
table, because an adoption row is deleted once the list catches up, and
these never reach the list. A newer epoch replaces a row; at one epoch only
a delivery adding a certificate does, so a later bare delivery never takes
one away.

**Where writes go** (CORD-03 §1 "What moves", W2+). While the ledger's
newest moving entry is a writer entry: posts, replies, edits, typing and
zap announcements go to the writer address, signed by the writer key,
encrypted under the read key, committing `wepoch` and carrying `wcert`.
Reactions, deletions, voice presence and directives stay at the read
address, unless the window is Locked, when they move too, each carrying the
certificate that covers it (`wcert`, or `rcert` with the right bit; a
deletion is covered by any). Before signing, grimoire's own judge must say
the write would stand; otherwise it isn't sent and the user is told why.

Conservative choices, product forks settled the cautious way:
- A write carries a certificate whenever the epoch names a certifier, the
  owner's and a manager's included, though their posts stand without one:
  "a writer MUST NOT post there without it". A manager without a delivered
  certificate mints its own with the certifier secret it holds.
- Only a `stands` verdict sends. The ten-minute roster grace after a move is
  never relied on: a post without its certificate isn't sent.
- Private zaps stay hidden in any Channel whose ledger moves writes, live
  (the gate re-reads when the ledger moves): the payment settles before the
  announcement is judged, so a refusal would be money sent for nothing. An
  announcement that does reach the send path routes like a post.
- The composer gate runs the same checks as the send (the CORD-04 §8
  SEND_MESSAGES check, the key, the certificate, the self-judge), per
  account: a switch re-reads it.
- Calls in Locked windows stay disabled: presence there would need its own
  writer-address route and CONNECT certificate on the voice path.

12. CORD-03 §1 says a member adopts a delivered writer secret "whoever
    delivered it"; "Serving and certifying" says a delivery serves a member
    only from the epoch's minter or a MANAGE_CHANNELS holder. Grimoire (like
    the library) adopts only from those two. Only a holder of the certifier
    hands the key to a writer nobody served, so the stricter reading loses
    no delivery the spec makes.

### Read keys from the access plane (CORD-03 §5)

A member who becomes entitled to a Private Channel (a Grant, an overwrite,
a sync) is owed its key, and any holder may deliver it on the Channel's
access plane: a kind 3303 `["delivery", "access"]` whose scope is the
Channel's own id32 and whose 72-byte blob is `channel_id ‖ epoch_be ‖ key`,
the Channel rotation's shape but never a rotation (`parseReadDelivery`).

**What is fetched.** Every Private Channel the Roles v2 fold defines (live,
not deleted) whose sealed edition names an epoch above the one held (none
held counts as 0), when this reader may take that epoch and is entitled
(`owedReadChannels`). Run from the rekey hook after the walk, at its
two-minute poll (a read key owed doesn't poll sooner: nothing says anyone
will deliver it). The whole plane is paged; a wrap is opened once a session
per reader standing, remembered before the signer is asked, and a pass
spends at most 8 decrypts per Channel.

**Adoption checks** (`judgeReadDelivery`), every one before a byte is kept:
- the fold defines the Channel private and live;
- the reader is the owner, or an unbanned member not away by the Guestbook
  whose resolved permissions there hold VIEW_CHANNEL **and**
  READ_MESSAGE_HISTORY ("such a member is never handed it, by a delivery or
  an invite bundle"; without the bit a rekey lets them in);
- the deliverer is the owner, or an unbanned present member holding
  VIEW_CHANNEL there or MANAGE_CHANNELS (CORD-04 §8: "a reader takes a
  Channel's key from a deliverer its fold entitles or one holding
  MANAGE_CHANNELS"); checked before the pairwise decrypt;
- the epoch is above the held one, at most 1024 past it, at most one past
  what the walk reached (the held epoch or the sealed edition's, whichever
  is later), not below the sealed edition's, and above any cut recorded for
  this reader ("whom that rotation left out was cut by it, and no holder
  serves them").

Permissions at a Channel whose seal this reader can't open (exactly the
Channels it holds no key for) are read as a **lower bound**: the sealed
`creator` read as nobody. The creator rule only adds VIEW_CHANNEL, and
overwrites and syncs are plaintext entities, so this never over-grants.

**Custody.** A delivered key is kept beside the walk's adoptions
(`concordAdoptions`, `storeReadKey`), only while the Community is in the
list, only forward. The key it steps off stays as a prior, retired at this
reader's own clock (the moment it learned the Channel moved on bounds when
it did), never at the delivery's `created_at`, which the deliverer writes.
Adoption rows now leave with the Community (`pruneAdoptions` in
`replaceVault`), and are wiped on logout as before. Nothing is logged.

Readings settled here, the library at `c2eb843` compared:

13. A deliverer must also be present (not away by the Guestbook); the spec
    says "holds the key's Channel and hasn't banned", the library checks
    neither presence nor membership of the deliverer. Stricter; a member who
    left drops its keys, so it serves nobody.
14. Holding no key, the 1024 bound counts from 0, as the library does. A
    Channel rotated more than 1024 times is not reachable by delivery.
15. A `writer` tag on a Channel-scope delivery refuses it (the tag names the
    pubkey a writer or certifier secret derives to; a read key has none).
    `cert`, `rcert` and `mint` are ignored on this form. Library: the same.
16. The key a delivery steps off keeps a read cutoff (local clock); the
    library sets none. Without one, an ejected holder of the old key could
    keep writing into its plane and be read.
17. A delivered key can't be checked against anything: the spec gives a
    reader no address or commitment for an epoch it doesn't hold. An entitled
    deliverer can hand a wrong key, which then blocks an honest one at that
    epoch until a rotation. That is the spec's trust model ("from a deliverer
    it says holds the key's Channel") and the library's.
18. Legacy Communities read no read-key deliveries: their fold resolves no
    Channel permissions and seals nothing, so no epoch is advertised.

### Read-only history from the access plane (CORD-03 §5)

"A member delivered a Channel's key while holding READ_MESSAGE_HISTORY
there also receives every earlier epoch its deliverer holds, but
read-only": one epoch per kind 3303 `["delivery", "history"]`, scope the
Channel's history scope `sha256("concord/history-scope" ‖ channel_id)`,
blob `history_scope ‖ epoch_be ‖ address ‖ conv_key`, 104 bytes
(`parseHistoryDelivery`, `decodeHistoryBlob`). Read on the same plane pass
as read keys: for a Channel this reader holds, every earlier epoch (at most
1024 below) it reads by neither key nor history is looked for.

**Checks** (`judgeHistoryDelivery`): the Channel is private by the fold;
the reader is entitled with READ_MESSAGE_HISTORY ("Without the bit, history
starts where access did"); the deliverer holds the Channel by the fold, as
for keys, checked before the decrypt; the reader holds the Channel's key
and the epoch is below it. The address must lift to a curve point; a
72-byte key or another scope is refused by width and by the in-ciphertext
scope, so "a history blob can't be spliced in as a current key".

**What it can't do.** A history entry is an address and a conversation key:
it is stored as such (`ConcordAdoptionRow.history`, hex), layered onto the
held Channel (`PrivateChannelKey.history`), and becomes a stream whose
`group` has no `sk` and is marked `readOnly`. `Channel.streams` now takes
that read view (`StreamKeyView`); `current`, the only coordinate anything
signs at, is always the held key's. A history plane is registered
address-only and never AUTHed as: "A relay that serves a plane only to a
connection authenticated as its key can't serve read-only history." The
walk's writes and a read key's keep history rows, a row holding any is
never spent, a cut Channel takes its history with it, and a leave drops
it.

Readings settled here, the library at `c2eb843` compared:

19. History epochs start at 1. A history blob at epoch 0 (a converted
    Channel's root era) is refused: that plane derives from a held root.
20. The deliverer check for history is the key's (the owner, or VIEW_CHANNEL
    there, or MANAGE_CHANNELS); the spec says "a deliverer its fold entitles
    to the Channel". Library: the same.
21. A history epoch keeps a read cutoff: this reader's clock, or the cutoff
    of a later epoch it holds by key, whichever is earlier (an earlier epoch
    retired first). The library sets none.
22. A history entry can't be checked against anything: nothing commits to
    an earlier epoch's address. A wrong one names a plane that opens
    nothing, or only what its deliverer re-wrapped there (a seal still names
    its real author, and the binding its Channel and epoch). So the first
    entry doesn't get to be the only one: up to 4 per epoch are kept, one per
    deliverer, all read, and an epoch holding fewer is still looked for on
    later passes (a deliverer already kept is skipped before the decrypt).
    An epoch read by a key always wins. Within that, an entitled member's
    junk sits beside the honest plane rather than replacing it; that it is
    accepted at all is the spec's trust model, as for keys (reading 17).
23. A history address another plane already uses is never read as history:
    any Channel's keyed streams or writer addresses, the Control Plane, the
    Guestbook, or the same address under two Channels
    (`withoutCollidingHistory`), and on the wire, which every Community
    shares, any keyed plane, writer address or Control Plane of **any**
    Community, or a second Channel naming it (`buildWireSpec`). The wire
    routes and decodes by address, so an entry aimed at a writer address
    would otherwise hide that Channel's posts, and one aimed at another
    Channel (in this Community or another) would take its wraps.
24. While the fold can't resolve this reader's permissions at some live
    Private Channel (a fold rehydrated without its Roles v2 state), nothing
    is owed and the watch looks again at the 30-second poll instead of the
    two-minute one.

### Slices

1. **Dependency, this plan, the Roles v2 fold** (CORD-04 §1–§3). A Community
   that activated Roles v2 is enforced by its vsk 13 Roster: its admins'
   editions, kicks, moderation and Refoundings are honoured, and it no longer
   freezes at the next rotation. The legacy Roster folds as before.
2. **On Roles v2** (CORD-04 §8–§10): channel permission resolution, the
   reaction and SEND_MESSAGES collapse, Timeouts, Nicknames, Tenure. Readers
   and enforcement first.
3. **Restricted and Locked Channels, sealed private-channel metadata**
   (CORD-03 §1–§2).

Known limits of slice 1: on a v2 Community a Private Channel's member list
shows the owner and observed key holders only (no channel-scoped Roles exist
there; §8 overwrites arrive in slice 2). The Roles v2 continuity floor is
session-only, like grimoire's own head floors.

## Library adoption: `@applesauce/concord` 0.4.0 assessment (11 Dec 2026)

The question: can grimoire rely on `@applesauce/concord` for all of it, and
delete its own Concord code? **No, not entirely.** Grimoire can take the pure
protocol layer and the legacy fold, roughly 6–7k of its 30k Concord lines. The
rest is grimoire's relay, storage and auth plumbing (which CLAUDE.md requires
to stay grimoire's), plus features the library doesn't have.

### Versions

| Package | Latest | Notes |
| --- | --- | --- |
| `@applesauce/concord` | **0.4.0** (2026-12-09); grimoire pins 0.4.0 since plan item 1 (0.3.0 before) | MIT. Same six barrels. Breaking changes are in `/client` only (uploader signature, `networkPolicy` refusing local and private hosts, removed envelope-storage seam, removed `isSafeInviteRelayURL`, `blossom_servers` moved under `custom`). New in `/helpers`: `encryptMedia`, `filterRelays`/`defaultNetworkPolicy`, `attentionReasons`, `groupThreads`, `effectiveRoleMentions`, `standingRoles`, media-server helpers. `helpers/control.ts`, `permissions.ts`, `writers.ts` and `channel-chat.ts` are byte-identical to 0.3.0 |
| `@applesauce/concord-cli` | **0.4.0** (first release) | MIT. Deno (needs Deno ≥ 2.4: text imports). Commands: `community` (create/join/leave/dissolve/edit/members/roles), `channel` (create `--private`/`--forum`, move, edit, delete), `category`, `message` (send/react/edit/delete/pin), `thread`, `reply`, `invite` (create/list/revoke, Direct Invites), `member` (kick, ban `--refound`, unban), `role` (create/edit/delete/grant/revoke), `nickname`, `watch`, `media`, `profile`. No restricted or Locked Channels, no Timeouts, no calls |

Bumping the pin to 0.4.0 needs no code change for what grimoire imports today:
every name `roles-v2.ts` calls (`foldControl`, `refoundAuthority`,
`vacVerifier`, `hasMalformedMs`, `CHANNEL_OVERWRITE_MASK`,
`communityChannelPermissions`) sits in files unchanged since 0.3.0.

**Done (plan item 1).** The pin is 0.4.0. Checked against the 0.3.0 tarball:
`helpers/control.ts`, `roles-v2.ts`, `permissions.ts`, `channel-permissions.ts`,
`authority-support.ts`, `writers.ts` and `channel-chat.ts` are byte-identical,
so the `writers.ts` port (`c2eb843`) is still current. Grimoire imports only
`/helpers` (lazily) and four erased types from the root barrel; nothing imports
`/client`, `blossom_servers` or `isSafeInviteRelayURL`, so none of 0.4.0's
`/client` breaking changes reach it. `/helpers` files that did change, and that
plan items 2 and 4 adopt: `community-list.ts`, `community-list-wire.ts`,
`rekey.ts`, `invite-bundle.ts`, `invite-list.ts`, `keys.ts`. Production build:
the eager set (entry + `index.html` preloads) is 2,506,715 → 2,506,724 bytes
(chunk-hash names), the entry chunk 407,968 → 407,957; only the lazy `helpers`
chunk grows, 163.5 → 173.8 kB.

### Coverage map

Each of the 86 non-test modules in `src/lib/concord/` and
`src/services/concord-*.ts` (30,192 lines) was mapped to its 0.4.0
equivalent:

| Verdict | Modules | Lines | Removable |
| --- | ---: | ---: | ---: |
| **replace**: a public 0.4.0 export does the job under grimoire's own relay layer | 12 | 4,392 | ~3,480 (thin hex↔bytes adapters stay) |
| **wrap**: the library has the logic only inside `ConcordClient`, or it needs an adapter | 22 | 10,746 | ~2,690 |
| **keep**: grimoire plumbing, or not in the library | 52 | 15,054 | ~740 (partial adoption inside kept modules) |

- **Replace:** `stream`, `derive`, `community-list`, `invite`, `direct-invite`,
  `rekey`, `pins`, `control-address`, `dissolution`, `disappearing`, `kinds`,
  `rumor`.
- **Wrap:** about 4.5k of the 10.7k lines are sync, storage and publish
  services (`plane-sync`, `concord-wire*`, `concord-rekey-watch`,
  `concord-join`, `concord-outbox`, `concord-state`, …). They exist upstream
  only inside `ConcordClient`, which owns its own pool, storage and AUTH. That
  conflicts with the pool exceptions in CLAUDE.md, and 0.4.0 removed the
  custom envelope-storage seam a Dexie backend would need. So "wrap" is
  realistic only for the protocol logic inside those services, which is the
  ~2.7k figure.
- **Keep, whatever upstream does:**
  - the Dexie rumor store, the wire and wire bus;
  - the Concord pool and stream AUTH (CLAUDE.md exception 1);
  - voice/LiveKit and brokers;
  - Locked Channels (`rcert`, quiet spans, `seal`) and sealed history (kind
    3321), which have 0 hits in 0.4.0;
  - armada conventions, zaps, UI prefs.
- **Access-plane read keys and history deliveries** exist in the library
  (`helpers/channel-access.ts`, unexported), but grimoire's reader is stricter
  (readings 13, 16, 21–23), so it stays.

### Library vs spec, re-checked at 0.4.0

- **Items 20–26 (legacy fold, found by plan item 3): present at 0.4.0.**
  Line numbers in the list above are 0.4.0's.
- **Items 1–4 (legacy fold): unchanged.**
  - 1: `helpers/control.ts:1858` still caps the Banlist at 500 for v2 only.
  - 2: `:1534-1543` checks only MANAGE_ROLES and rank, not the signer's bits.
  - 3: `:1525` and `:960` still drop an uncited legacy edition.
  - 4: `:1296` uses `resolveStanding`, which ORs every held Role's bits
    (`permissions.ts:85-88`).
- **Items 5–7 (writer-address judge): unchanged.** `channel-chat.ts:377`,
  `:364`, `:81` and `:171` behave as before, and the helpers are still
  unexported.
- **Items 8–11 (Locked, sealed history): still absent upstream.**
  Grimoire's readings stand alone.
- **New in 0.4.0:** invite links carry an `epoch`, and a severing Refounding
  retires older links (`last_sever_epoch`, CORD-05 §4 / CORD-06 §3).
  Grimoire refuses a *revoked* link (verified below) but reads no link epoch.
- **Call presence (`helpers/voice.ts`): four departures from CORD-07 §4.**
  Verified in the library source (applesauce-concord master = 0.4.0):
  - `parseVoicePresence` drops a `joined` with no `identity`, so iroh members
    vanish ("MUST NOT drop presence for a transport it doesn't speak");
  - `activeVoiceParticipants` lets an equal-ms presence with a lower rumor
    id replace the held one ("one dated no later … changes nothing");
  - it times staleness from the rumor `ms`, not from arrival;
  - it applies no +60 s / −5 min window.

  So plan item 8 keeps grimoire's own presence reader (`voice.ts`
  `parsePresence`, `foldVoicePresence`, `newerPresence`, `presenceInWindow`)
  and adopts neither helper. Revisit if upstream item 5 lands.

### Interop with the reference implementation

The run used a local khatru relay on `127.0.0.1` and throwaway keys. No
EVENT or AUTH reached any public relay: in the browser run, every non-local
relay socket was piped to the local relay.

**CLI → grimoire.**
`src/lib/concord/interop/cli-interop.test.ts` replays the CLI session's 47
events through grimoire's own readers: 35 pass and 2 are `it.fails`. The CLI
session created a Community, four channels (public, topic, private, forum), a
Role granted to a member, a nickname, messages, a pin and a reaction. A second
member joined by invite, and a third was banned with `--refound` (epoch 0 → 1).

What grimoire reads correctly, as alice and as bob:
- the Community List (unpadded base64url values, held roots [1, 0], staff
  `control_root`);
- the invite (bootstrap relay, token, and the tombstone the Refounding left,
  correctly refused as **revoked**);
- the Control fold: all 15 editions open and verify; Role, holder, Banlist,
  metadata, channels, topics and forum view all correct;
- the Guestbook (both epochs; the banned member is dropped) and the nickname;
- general across both epochs, with the banned member's post dropped; the pin
  and the reaction;
- the Refounding: bob decodes the epoch-1 root from his 136-byte staff blob,
  and carol finds no blob;
- the private channel's 1 → 2 rotation.

Two divergences; in both, the CLI matches the spec. **Both resolved by plan
item 4a**: `rehydrateCommunity` now reads the seed's earlier Private Channel
keys (as priors, through the channel cuts) and its `control_pk`, and both
interop cases pass as plain `it`:

1. **CORD-02 §8:** grimoire's rehydrate ignores the List's `seed.channels`
   (the backfill anchor), so an earlier private-channel key held only there is
   lost and that channel's pre-rotation history and pins are unreadable.
2. **CORD-02 §2/§8:** grimoire keeps the seed's root but not its `control_pk`,
   so it addresses the epoch-0 Control Plane the old way. Impact is low,
   because only the current epoch is synced and the Refounding carried
   everything forward.

Two more observations:
- A new CLI Community uses the legacy Roster, not Roles v2, so the CLI path
  exercises grimoire's *own* legacy fold.
- **Differential:** fed the same 15 editions, grimoire's legacy fold and the
  library's `foldControl` (0.3.0 in-repo in `library-differential.test.ts`, and
  0.4.0 in a scratch run; in-repo at 0.4.0 since plan item 1) produce identical Roles, holders, Banlist, channels,
  metadata and invite links. They also agree on nicknames at 0.4.0.

**grimoire → CLI.** This used a production build of `d9cc3c5`, a fresh
Playwright profile and a throwaway key:
- **Join:** grimoire opened a fresh epoch-1 link and joined, showing the three
  public channels and correctly no private one.
  - It published its Community List where CORD-02 §8 says: the user's write
    relays and the dictionary relays. It does not publish to the Community's
    relay.
  - With every outside relay closed, Join fails with "membership could not be
    saved"; with them routed to the local relay, it succeeds.
- **Post:** the CLI (`message list`) reads grimoire's post.
- **Membership:** the CLI (`community members`) lists the grimoire user from
  its Guestbook Join.
- **Same reading on both sides:** a fresh CLI joiner on the same link also
  sees only epoch ≥ 1 history, and no nickname carried across the Refounding,
  exactly as grimoire shows.
- **Leave:** not testable. Grimoire has no leave path (row CORD-02 §8,
  re-scored n/a → missing: leaving is a member action).

**Reproducing (local only, opt-in, not in CI).** Run any storing relay on
`127.0.0.1` (khatru with `slicestore` was used). Then, for each throwaway
identity, run the CLI with Deno ≥ 2.4 from a directory with no `package.json`:
`deno run -A jsr:@applesauce/concord-cli@0.4.0 -d <dir> config set relays
ws://127.0.0.1:<port>`, `config set allow-hosts 127.0.0.1` (0.4.0 refuses
local hosts otherwise) and `signer set-key --generate`. Dump the relay (one
`REQ` with no filter) to refresh `src/lib/concord/interop/cli-0.4.0.fixture.json`.
For the browser half, serve `npm run build && npm run preview`, and route every
non-local WebSocket to the local relay (Playwright `routeWebSocket`) so that
nothing reaches a public relay.

### Scope decisions (owner, 11 Dec 2026)

"No admin, stay reader only, read-only call primitives, maybe iroh."
Audits score against this:

- **Reader/member client.** Grimoire is a reader/member client. It never:
  - delivers keys or certificates;
  - sets nicknames, timeouts, roles or bans;
  - writes a `control_wrap`, a Control edition or a rekey.

  Admin-side writer rules are **n/a, out of scope by owner decision**.
  Member actions (joining, posting, *leaving*) stay in scope.
- **Calls are read-only primitives.** In scope:
  - reading and displaying presence correctly: latest wins per author,
    staleness timed from arrival, `muted`/`deafened`/`video` tags, the 30 s
    listen window;
  - never dropping presence for a transport grimoire doesn't speak (iroh
    members are shown as "in the call elsewhere");
  - **reader-side call moderation, applied on receipt** (owner confirmed:
    "Yes, apply them on receipt"):
    - no audio played from a member lacking SPEAK;
    - no video or screen from one lacking VIDEO;
    - others ducked under PRIORITY_SPEAKER;
    - a Timeout silences its member;
    - 23314 directives honoured on receipt, with their validation,
      time-window and tie rules.

  Out of scope (n/a by owner decision): sending directives, and any
  moderation UI.
- **iroh: "maybe".** *Reading* iroh presence is in scope. *Joining* iroh calls
  (the CORD-07 §8 transport, `voice_relays`) is later/optional.

### Gap classification (re-audit at d9cc3c5)

Spec `7e4eb23` (unchanged since the audit), library 0.4.0.

- **#500 and #505:** neither changes any row's status; both harden rows
  already implemented.
- **Stale rows re-scored:**
  - CORD-03 §1 Restricted, missing → implemented (`roles-v2.ts:384`
    `channelRestricted`);
  - CORD-04 §3 permission bits, partial → implemented;
  - CORD-04 §8 sync and who-may-edit, missing → implemented, for v2 (the
    library fold judges them);
  - CORD-04 §8 READ_MESSAGE_HISTORY and CORD-06 §1 history blobs, partial →
    implemented (#499);
  - A.6 labels, missing → partial.
- **By owner decision → n/a:** CORD-01 Kind 20014 writer half,
  Write-Restricted split, CORD-02 §2 `control_root` delivery, CORD-03 §1
  Certificates, CORD-03 §5 key delivery, CORD-04 §3 `control_wrap`.
- **By the interop run → missing:** CORD-02 §8 departing keys (no leave path).

| Status | Before (#499) | After |
| --- | ---: | ---: |
| implemented | 377 | 383 |
| partial | 76 | 69 |
| missing | 47 | 43 |
| divergent | 20 | 20 |
| n/a | 58 | 63 |

132 open rows: **50 MUST, 52 SHOULD, 30 SKIP.**

| Class | in `/helpers` | in `/client` only | not in the library | Total |
| --- | ---: | ---: | ---: | ---: |
| MUST | 31 | 3 | 16 | 50 |
| SHOULD | 23 | 11 | 18 | 52 |
| SKIP | 15 | 6 | 9 | 30 |

Line numbers below are this file's at `d9cc3c5`, before this section was added
(`git show d9cc3c5:docs/concord-compliance.md`).

**MUST** (interop or security):
- **Legacy Control fold → `foldControl`** (`helpers/control.ts:636`): L823,
  L838, L845, L878, L881, L886, L887, L892, L896–L900, L906, L907, L912, L915,
  L927, L937, L938, L950, L952, L968. That is 23 rows closed by one change,
  folding legacy Communities through the library as v2 ones already are.
  *Not so:* see [Plan item 3 outcome](#plan-item-3-outcome). The rows stay
  open against grimoire's own fold.
- **Moderation hides judged per Channel** (`communityChannelPermissions`):
  L858, L1026.
- **Who may hand us a key:**
  - a Direct Invite key needs the sender's entitlement (L864, L1019);
  - a Public Channel grant's key is `community_root` (L1059).

  Not in the library.
- **Rotation adoption:**
  - omission rule for every un-outranked Grant holder (L1136, L1146;
    `rollForward`);
  - continuity across chunks (L1138; `groupRotations`);
  - public → private exception (L1139) and first key by rotation (L1141),
    `/client` only.
- **What grimoire writes:**
  - Community List unknown fields kept verbatim (L736);
  - every wrap ≤ 64 KiB (L790; `assertEnvelopeCap`);
  - `k` on reactions (L854).
- **Invite privacy:** no icon fetch before the user decides (L1097).
- **Calls:** keep presence for a transport grimoire doesn't speak, such as
  iroh (L1201). The library drops it too.
- **Reader-side call moderation, applied on receipt** (none of it in 0.4.0):
  - 23314 registered as ephemeral (L794);
  - SPEAK (L1025, L1214), VIDEO (L1215), Timeout silences (L1031 calls half,
    L1217);
  - directive form, authority, malformed, judged on arrival, time window, and
    newest per pair with ties staying muted (L1218–L1223).

**SHOULD** (what a member client is expected to have):
- **Channel display** (library): protocol `topic`/`position`/`category`/`view`
  (L826), byte-order sort (L827), name cut at 64 (L824), voice view (L825,
  L1174), unknown view and forum view (L829, L856), titled posts (L855).
- **Categories:** L828, L860–L862, L960.
- **Role mentions** (`effectiveRoleMentions`, `attentionReasons`): L857,
  L1035, L1036.
- **History across conversions and Refoundings:** L830, L844, L846, L848.
  The interop divergences 1–2 above belong here.
- **Channel permissions shown:** L1017, L1022, L1028.
- **Membership:**
  - Guestbook rules L703, L709, L713–L715;
  - L976, self-kick teardown;
  - leaving a Community (CORD-02 §8 departing keys).
- **Community List:** stock relays (L733), splitting into fragments rather
  than refusing (L761, L762).
- **Call read primitives:**
  - PRIORITY_SPEAKER ducking (L1216), not in the library;
  - presence tags: muted/deafened (L1191), video (L1192), deafened and
    endpoint (L1198);
  - timing: latest-wins tie (L1193), time from arrival (L1195), 5-min replay
    (L1197), 30 s listen (L1206);
  - answering newcomers (L1199).
- **Rekey UX:** L1123, L1130, L1157.
- **Housekeeping:**
  - channel-delete cleanup (L842), bounded re-fetch (L969);
  - nicknames everywhere (L1052);
  - untagged Direct Invite (L1095), banned refusal for a held Community
    (L1099);
  - background purge (L1236), timer notices (L1240).

**SKIP:**
- lenient reads only (L651, L652, L735, L992, L1109);
- `wrap-owner` deletions, which need the nsec (L663, L665–L667);
- spec tension, harmless as implemented (L668, L940, L983, L1121);
- umbrella rows (L786, L797, L889);
- display or storage only (L712, L742, L769, L818, L820, L999, L1008);
- MAY or niche (L727, L850);
- writes grimoire doesn't mint (L879, L1152);
- delegated to LiveKit (L1184);
- iroh joining, later (L728);
- retiring the armada 13302 write, which is the owner's call (L796).

**iroh: reading vs joining.**
- **Reading** is a parser change and one UI state, with no network work:
  - accept a `joined` that carries `transport iroh` + `endpoint` instead of
    `identity` (L1201; `voice.ts:420` drops it today, and `voice.test.ts:177`
    pins that);
  - validate the 64-hex endpoint (L1198);
  - show the member as in the call elsewhere.
- **Joining** is a new QUIC transport stack (CORD-07 §8, `voice_relays`
  L728): later/optional.

### Recommendation and migration plan

Not 100%. Take the library for the **pure protocol layer and the legacy
fold**. Keep grimoire's pools, storage, AUTH, Locked/sealed-history reader,
stricter access-plane reader and calls. Each PR below is independently
mergeable, in order, library-first:

| # | PR | Closes | Lines (≈) | Risk |
| --- | --- | --- | --- | --- |
| 1 | **Done (#518).** Bump `@applesauce/concord` to 0.4.0 (exact pin); re-run `roles-v2.test.ts`, `main.eager-imports.test.ts`, the interop tests, bundle check | — | ±10 | low |
| 2 | Pure codecs from `/helpers`: `derive`, `stream` open/wrap, `invite`, `direct-invite`, `pins`, `disappearing`, `dissolution`, `control-address`, `kinds`, `rumor`, keeping grimoire's signatures as adapters | L790 (`assertEnvelopeCap`) | −2,000 / +300 | medium (crypto paths; covered by A.6 vectors and the interop fixture) |
| 3 | **Not adopted** (see [Plan item 3 outcome](#plan-item-3-outcome)). Was: legacy Communities folded by `foldControl`, with grimoire guards for library items 1–4; drop the legacy fold, `edition.ts`, `version.ts`, most of `roles.ts` | none; the differential suite gained readings 20–26 | +470 (tests), 0 production | **high**: authority for every existing Community. The library's legacy mode regresses Refounded Communities and ordinary delegation |
| 4 | **4a done (#527), 4b done.** Community List and rekey via the library (`community-list` codec, `groupRotations`, `rollForward`), reading `seed` keys and `control_pk` | L736, L1136, L1138, L1146, interop divergences 1–2, L761/L762, L733 | −1,000 / +250 | medium-high (key adoption) |
| 5 | Member write hygiene and key entitlement: `k` on reactions, invite icon only after consent, Direct Invite and Grant key entitlement (own code) | L854, L1097, L864, L1019, L1059 | +250 | low-medium |
| 6 | Leave a Community: Guestbook Leave (3306), List tombstone, local key capture; self-kick teardown and the membership rows | CORD-02 §8, L703, L709, L713–L715, L976 | +350 | low-medium |
| 7 | Channel display from the library: topic/position/category/view, Categories, forum view, role mentions (`effectiveRoleMentions`, `attentionReasons`), permissions shown | the channel, Categories and role-mention SHOULDs | +300 / −150 | low |
| 8 | Call presence read primitives and iroh *reading* | L1201, L1191–L1199, L1206 | +200 | low |
| 9 | Reader-side call moderation on receipt: 23314 as ephemeral, SPEAK/VIDEO/Timeout gates, directives judged on arrival (window, newest per pair, tie stays muted), PRIORITY_SPEAKER ducking | L794, L1025, L1031, L1214–L1223 | +500 | medium (own code; the library has none of it) |
| 10 | Later: evaluate `ConcordClient` for sync/storage | — | — | blocked on upstream seams |

Net: about −4,650 / +2,560 lines across PRs 2–4, and +1,600 of new
member-side features across PRs 5–9.

**Plan item 2 outcome.**
- **The split.** Grimoire's whole Concord stack was in the entry graph, through
  three static imports from the shell: the user menu (logout), a call window's
  title, and the `chat`/`call` argument parser. They are now loader thunks, so
  the stack, and the library it imports statically, leave the entry chunk.
  `main.eager-imports.test.ts` guards `services/concord-*`, `derive` and
  `stream`.
- **Replaced:**
  - `derive.ts`: A.1–A.5 and every coordinate. Grimoire's persisted memo and
    a 32-byte guard on each input stay. Logout also clears the library's
    group-key cache.
  - `pins.ts`: §7 proof steps 1–5 and the list form, via `verifyPinEntry` and
    `describePinList`. These are stricter in ways §7 requires.
  - `direct-invite.ts`: the NIP-59 open, via `unlockDirectInvite`. It now
    verifies the seal signature and the rumor id.
  - `invite.ts`: bundle decryption, the relay dictionary and the caps.
  - `stream.ts`: `assertEnvelopeCap` and `parseMs`. The new App. B
    serialized-event guard is grimoire's: the library has none for wraps.
- **Kept, with the reason:**
  - **`openWrap`:** the library's `decodeWrap` returns `null` without a reason,
    and has neither the wrap-author = address check, nor the write-restricted
    signature check, nor strict `ms`.
  - **The fragment decoder and `validateBundle`:** the library refuses padded
    or standard-alphabet links and non-ws relay URLs, with no CORD-05 §3 rule
    requiring that. It also drops an uppercase `control_pk`, so a split
    Community would read as legacy. Grimoire's error codes are kept as well.
  - **`dissolution`:** the library's `isDissolution` refuses a tombstone
    carrying `ms`.
  - **`control-address`:** `controlKeyFor` throws where grimoire falls back to
    read-only.
  - **`disappearing`:** fractional `expiration` is parsed differently.
  - **`kinds`:** imported by feed renderers outside the Concord stack.
  - **`rumor`:** no library equivalent.

#### Plan item 3 outcome

**Not adopted at 0.4.0. Legacy Communities keep grimoire's fold.** The owner's
call was to migrate now with local guards for readings 1–4. The migration was
built and run; the guards work, and the library's legacy mode still fails
where no guard reaches.

- **What was built.** An adapter folding a legacy plane through `foldControl`
  with four guards:
  - reading 3 as an input guard: the edition hash does not cover `vac`
    (CORD-04 §1), so an uncited Role or Grant edition was handed over citing
    its signer's own Grant head;
  - readings 2 and 4 as output guards: every Role and Grant head the library
    seated was judged again by the spec's rule, the most senior failure
    taken out of the input, and the plane folded again;
  - reading 1 by reading the Banlist head again entry by entry.
- **What it measured.** With the guards on, 51 of the 56 cases in
  `control.test.ts` passed, and 6,071 of the 6,082 in the whole suite. Two of
  the five failures were the floors API. Three were readings 23 and 24.
- **What stopped it.** Readings 20, 21 and 22 are not in any existing test,
  and each changes the Roster of a real Community:
  - 20 and 21: after a Refounding, a reader holding only the compacted heads
    loses every Grant and Role an admin last edited. Grimoire's head floors
    are session-only, so that is every session start.
  - 22: an admin handing a member the Role that member minted loses the Role
    for everyone who holds it.

  Legacy Communities are armada's. Grimoire's snapshot bootstrap and
  delegation fixpoint are ports of armada's (`bc19d1f`), so moving them to
  the library would, as far as that port is faithful, make grimoire disagree
  with the client that wrote these Communities on who holds authority.
- **Why no guard.** The library refuses these editions, and its fold is one
  closed function. The only lever a caller has is to hand the edition over as
  if the owner had signed it (an unmarked edition's hash does not cover its
  signer). Grimoire would then be the sole judge of exactly the editions that
  matter most, with the library as a pass-through: the old fold again, less
  tested. Rejected.
- **The 23 MUST rows.** The re-audit counted them as closed by this change.
  They are not: the library implements most of them behind `v2 &&` (fork
  siblings judged together, refused editions that still link, a malformed
  edition that still stands as head, the refused-settled-head fallback). Its
  legacy mode does none of that. They stay open against grimoire's own fold.
- **What unblocks it.** Upstream change 1 below, widened to readings 20–26.
  The differential file fails on the library's side the day one is fixed.
- **What waited on it.**
  - *The §4 rule that a member already on the Banlist does not head it:
    fixed after plan item 3, by folding the Banlist as a chain.* It was a
    live hole: a banned member who still held BAN and the staff key lifted
    their own ban by publishing the next Banlist version without their name.
    It needed the banner to have skipped the Grant strip a Ban is composed
    with (CORD-04 §6). A first fix (`fix/concord-held-banlist-wip`, never
    merged) kept the fall-through fold, added a held-list check and bounded
    how often it re-settled the Roster; three adversarial reviews each found
    a way round. The premise was wrong, not the patches: a fall-through has
    no list an edition is judged against (its own `prev` names one, which its
    author picks), and any bound on Rosters is a number a moderator spends
    before being banned. `foldBanlist` (`control.ts`) replaces it:
    - the replay: versions oldest first, from below the floor, each judged on
      the list the newest admitted version beneath it left (§3), never on its
      own `prev`; a member on that list never heads it, however many versions
      lie between;
    - fork siblings judged together, the seat by authority and then rumor id
      (§1), in the replay itself;
    - a non-owner edition judged on the Roster settled without what the held
      list's members signed, one Roster per distinct set, memoized and not
      capped, and holding no floor (§3 "as a reader that never held it does");
    - the head: the highest version the replay admits. `prev` links are not
      consulted. A link walk needs a start nobody else picks, and on a plane
      that begins at a compacted head there is none (review round 5: one
      edition from a key with no rank, beneath the list, stranded it);
    - ban times read off held lists only, on the Roster the final list leaves.

    Four more review rounds ran against it; the PR's review comment has the
    log. What it changes for a Community already out there, all on the legacy
    Roster:
    - a ban lifted by someone since demoted is a ban again for every reader,
      and the member's own later edition no longer stands (accepted: every
      legacy decision is unmade with its signer's authority);
    - a gap is no clean slate: a reader holding an old ban of a member and
      not its lift (kept from an older epoch, or re-served by anyone holding
      the staff key) refuses that member's later Banlist editions until an
      unbanned BAN holder publishes the next version. On the plane that is
      a banned member's made-up `prev` above their ban, and only one reading
      keeps a ban;
    - an edition from a BAN holder in good standing is seated even when the
      editions between it and the rest were never served (§1 strands it); a
      tracking reader flags the Banlist incomplete and re-reads the plane;
    - a reader that settled on a Banlist edition the Roster now refuses reads
      the list a fresh reader reads, where it read no Banlist at all;
    - a reader that settled on any entity's edition a since-banned member
      signed falls back to what stood before (§1 "the settled one included"),
      where the entity vanished for it; a re-signed copy keeps no floor;
    - `bannedAt` counts held lists only, so a sibling that lost its version,
      or a banned member's edition, no longer hides a Join.

    Not closed, and not this rule: without a Tenure, banning a moderator
    unmakes their demotions too, so a member they demoted and the owner once
    seated holds BAN again and may lift the ban. The owner's own strip is the
    remedy. And a moderator ranked at or below the banned member who writes
    the next list drops their entry (§4, per-entry rank), as before.
    `control.test.ts`, "the Banlist is folded as a chain";
    `banlist-fold-property.test.ts`.
  - *Legacy Role name cut at 64 bytes: left.* The library's legacy mode and
    grimoire's port of armada's parser both refuse an over-cap name. Cutting
    it would seat a Role, and its holders' authority, that the other legacy
    readers drop. The row stays divergent, fail-closed.
  - *Legacy Categories: left.* `vsk 15` is a marked kind, and grimoire's
    legacy parser reads no `eh`/`eb` and computes no marked hash. Armada
    files legacy Channels by `custom["armada.category"]`, which grimoire
    reads; the library's legacy mode seats owner-signed Categories only. It
    needs marked-edition parsing in the legacy fold and sidebar captures:
    its own PR.

**Plan item 4b outcome.**
- **Replaced by the library:** the 3303 parser, chunk grouping, the
  continuity check, both blob decoders, base64, the race rule, and the
  Channel roll-forward (`rollForwardChannel`: the key stepped off, its read
  cutoff, one prior per coordinate). `rekey.ts` is now an adapter from
  `OpenedEvent` plus guards 12–15 and 19 above.
- **Kept:** the watch itself (fetch, per-relay cursors, the eight-epoch
  Channel walk, join-time and strand logic, the conversion exception, the
  keyless first key) and `applyAdoption`. The library's readers and
  `rollForward` are not taken; the reasons are under "Library vs spec".
- **Behaviour changes, each with a failing-before test:** the omission rule
  reaches every un-outranked Grant holder (L1136, L1146); every chunk's
  citation is judged (L1138); one chunk carrying our blob is enough to adopt;
  a `delivery` rumor is never a rotation; a blobless Channel rotation removes
  nobody.
- **Read cutoff:** a rotation whose rumor carries no usable time puts no
  cutoff on the key it supersedes (`retirementSecond`), as the library does;
  before, a time of 0 hid everything sealed under that key.
- **Left:** the fragment split (L761, L762) is a writer-side repack, not a
  rotation read. Stock relays (L733) likewise. ~~A rotation that arrives after
  its epoch was adopted is not re-read, so the down-only heal to a lower
  sibling happens only while both are in view~~: fixed in the follow-up
  (`healHeldEpoch`, CORD-06 §3 row "same-epoch heal is down-only").
- **Lines:** see the PR. The plan's −1,000 / +250 for item 4 assumed the
  library's readers could be taken whole.

**Owner decisions still open:**
- ~~whether PR 3 waits for upstream fixes 1–4 or ships with local guards~~:
  decided (owner, 11 Dec 2026): ship with local guards. Then found not
  shippable; see the outcome above. It now waits on upstream;
- ~~when to stop writing the retired 13302 (L796)~~: decided (owner, 11 Dec
  2026): stop writing, keep reading. Done in plan item 4a, joins and leaves alike;
- whether to file the upstream list below.

**Upstream changes that would delete more** (not filed, pending the owner's
OK):
1. Fix legacy items 1–4 and 20–26 in `helpers/control.ts`. This is what
   plan item 3 waits on.
2. Export `writers.ts` and `channel-chat.ts` (`judgeChannelChat`, the
   departure fold, `routeChannelChat`), and fix judge items 5–7. This deletes
   `writers.ts` (~250).
3. Export `channel-access.ts` and the Guestbook policy fold (Nicknames,
   Timeouts), or take grimoire's stricter readings.
4. Implement Locked Channels (`rcert`, quiet spans, `seal`) and sealed
   history 3321 (~1,000 lines here).
5. Keep identity-less iroh `joined` in `parseVoicePresence`, and in
   `activeVoiceParticipants` replace only on a strictly later ms, time
   staleness from arrival, and apply the +60 s / −5 min window (CORD-07 §4).
6. Restore a custom envelope-storage seam, and accept an injected pool with a
   non-wedging AUTH hook. Without these, every "wrap" service stays.

## Security-relevant gaps, in priority order

Each item names the rows it summarizes and the PR that closes it. "Program"
means it depends on Roles v2 and is deferred to the library adoption above.

1. **Roles v2 is not folded** (CORD-04 §1–§3: `vsk 13`, `@everyone`, rank
   keys, `eh`/`eb` marked editions, unmarked `vsk 13–18` refusal). On a
   migrated Community grimoire enforces a stale legacy roster and freezes at
   the next Refounding. **Program.** Folded since the Roles v2 adoption
   (Adoption plan, slice 1).
2. **No root authentication at accept** (CORD-05 §1 genesis anchor; held
   Community's `community_root`/`control_pk`/`root_epoch` must match;
   banned or dissolved refusal; 64-byte `label`; `control_pk` shape; rumor
   `expiration` on a Direct Invite). A bundle pairing a real
   `(community_id, owner, owner_salt)` with an attacker root seats the joiner
   on attacker planes; a bundle can also move a held membership's root.
   **PR: invite acceptance.**
3. **Rekey reader** (CORD-06 §1–§3): a base rotation with no blob for the
   owner (or for a `BAN` holder the rotator cannot act on) is adopted; a
   zero-blob or undecryptable-at-our-locator rotation is read as our
   removal; a base blob wider than 136 bytes is rejected (forking this client
   off at that epoch); `newepoch = prevepoch + 1` and address binding are
   unchecked; `sever` is never read, so a malformed one is accepted; a
   chunk-count extension is dropped. **PR: rekey hardening.** Closed by #469,
   and for every Grant holder the rotator cannot act on by plan item 4b.
4. **Banlist and roster hardening on the legacy Roster** (CORD-04 §1–§4):
   no per-entry "signer strictly outranks the banned member" check; no
   500-entry cap; a Role may carry bits its signer lacks (escalation); a
   Grant naming one unknown Role is dropped whole, so the member's old
   higher Grant stands; a ban removes every Control edition its target ever
   signed (Tenure would keep them). **PR: banlist/roster**, Tenure itself is
   program.
5. **Restricted and Locked Channels are absent** (CORD-03 §1): no writer
   addresses, certificates, ledger, held posts, take-backs; `wepoch` is not
   checked, so a writer's rumor re-wrapped under the read key stands at the
   read address. `wepoch` refusal is a small reader fix; the rest is
   program. **PR: chat reader (wepoch, future-dated hold, optional rumor
   id).**
6. **Sealed private-channel metadata is rejected as malformed** (CORD-03
   §2): a sealed `deleted: true` never folds, so a deleted Private Channel
   keeps rendering; a public→private conversion is not recognised and
   grimoire keeps posting to the root plane. Needs the seal, `prev` and
   `creator` logic; **program** (ships with Roles v2 in the library).
   On Roles v2 the library now opens seals with the held channel keys
   (slice 3): renames apply, a sealed tombstone stops rendering, a
   conversion makes a keyless member stop posting to the root plane, and
   the rekey walk fetches the key a conversion hands out.
7. **Channel permissions, Timeouts, Nicknames** (CORD-04 §8, §10;
   CORD-02 §5): `vsk 14`/`17` ignored; 3314/3315 refused at ingest; posts
   lacking SEND_MESSAGES are not collapsed; reactions lacking
   ADD_REACTIONS are counted. **Program.**
8. **Community List writer** (CORD-02 §8): writes `seed` equal to
   `current`, a `community_id` inside the embedded snapshot, no `rev`,
   `channels` in insertion order, dead entries (`added_at ≤ removed_at`)
   re-published, the 65,536 ceiling measured in UTF-16 units. Byte-identical
   serialization across devices is what the canonical-bytes tiebreak rests
   on. **PR: list writer.**
9. **Guestbook** (CORD-02 §5, CORD-04 §6): a joiner with no recorded
   refounder honors no snapshot (spec: the earliest from the owner or a
   `BAN` holder, lower npub on a tie); a Kick from a `BAN`-only holder is
   dropped (it is how a lifted Ban writes the departure); a lost or
   snapshot-omitted Join is never restored. **PR: guestbook.**
10. **Future-dated messages render at once** (CORD-03 §3): a message dated
    ahead sits under everyone's timeline until its time; only the unread
    badge is bounded. **PR: chat reader.**
11. **Invite link tombstone not terminal** (CORD-05 §2): only the newest
    kind 33301 event is read, so an older `vsk 9` beside a newer live bundle
    is ignored; the fetch filters on `#d` the spec says not to trust.
    **PR: invite link.**
12. ~~**Call moderation absent** (CORD-07 §4, §7)~~: fixed by plan items 8
    and 9. Presence: a `joined` on a transport grimoire doesn't speak is
    shown as "in the call elsewhere", and staleness is timed from arrival.
    Moderation: SPEAK/VIDEO/PRIORITY_SPEAKER and Timeouts are applied on
    receipt, and 23314 directives are judged on arrival (Roles v2 for the
    channel bits; a legacy Roster's are unknown, never a deny).
13. ~~**Pins ignore deletes and local edits** (CORD-04 §7)~~: fixed — a
    deleted pin hides, a local Edit shows and marks it, and moderation
    suppression reaches the entry.
14. **Deletions** (CORD-01): the wrap's `p` key is random and discarded, so
    a member cannot delete their own ciphertext from relays
    (`concord/wrap-owner` not derived); no check that a relay rejects
    giftwrap deletions by author.
15. ~~**Dissolution does not halt subscriptions** (CORD-02 §9)~~: fixed —
    a dissolved Community leaves the wire, stops sweeping, and honors
    nothing dated past its tombstone but a self-delete.

## Backward compatibility

Every fix above is reader-side or tightens a writer rule the spec already
mandates, so a Community created under an older spec revision still opens:
legacy (pre-split) Control epochs stay readable (`control-address.ts`), a
72-byte base blob is still honored, the retired kind 13302 List is still read
(and, since plan item 4, never written: owner decision; a member holding
only one migrates it into fragment `"0"` on their next join or leave), and the legacy Roster keeps folding until a
Community activates Roles v2. The one place the spec changed a wire format
with a migration rule, the Community List's base64url spelling, is already
handled both ways (`community-list.ts:149-186`).

## Method

Eight audits, one per CORD document (CORD-04 split at §6), each extracting
every normative sentence from the spec file and locating the enforcing code
by reading it, not its comments. Statuses were then spot-checked by the
author of this document. The spec's own test vectors were run through
`derive.ts` (all pass); the edition-hash vector was reproduced by hand.

The tables follow. Line numbers refer to `main` at `bb70958`.

## CORD-01 Private Streams

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| Intro | "Participants sign NIP-59 giftwrap events with the shared key and publish them to relays" | rule | implemented | `src/lib/concord/stream.ts:182-190` | `wrapSeal` signs with `stream.sk` via `finalizeEvent`. |
| Intro | "query the stream by its public key: `{kinds:[1059], authors:[<stream pubkey>]}`" | rule | implemented | `src/lib/concord/wire-spec.ts:135,157`; `src/lib/concord/plane-sync.ts:671` | Filters are exactly `{kinds:[KIND_WRAP], authors:[...]}`. |
| Intro | "Joining a stream means receiving the private key, typically via an invite link" | rule | implemented | `src/services/concord-join.ts:343-371`; `src/lib/concord/invite.ts` | Key arrives in the invite bundle; group key derived from it. |
| Stream Event | Wrap is kind 1059 with "fixed author" = stream pubkey, "ephemeral `p` tag" | rule | implemented | writer `stream.ts:176-189`; reader `stream.ts:282-293` | Writer tags `[["p", randomPk]]`; reader checks `wrap.pubkey === stream.pk`. |
| Stream Event | Wrap "NIP-44-encrypted under the stream conversation key (self-ECDH …), never the `p`-tagged key" | rule | implemented | `stream.ts:185` (encrypt), `:313` (decrypt); `src/lib/concord/derive.ts:257` | `convKey = getConversationKey(sk, pk)` of the stream's own key. |
| Stream Event | "The seal is kind 20013 (encrypted) or 20014 (plaintext), not kind 13" | rule | implemented | writer `stream.ts:143-157`; reader `stream.ts:320-322` | Type-restricted parameter on `sealRumor`. |
| Stream Event | Seal carries "real author's signature"; rumor `pubkey` is the real author | rule | implemented | `stream.ts:152-157` (signer signs seal); `:328`, `:346-351` | One signer round-trip, on the seal. |
| Stream Event | "`created_at` is not altered or tweaked" | rule | implemented | `stream.ts:117` (rumor), `:156` (seal), `:187` (wrap) | Seconds only; sub-second rides the `ms` tag. |
| Stream Event | "A reader drops a stream event at the first failure, in order" | rule | implemented | `stream.ts:282-361` | Check order matches the spec's order exactly. |
| Stream Event | Drop 1: "the wrap is kind `1059` or `21059` with `pubkey` the stream address" | rule | implemented | `stream.ts:282-293` | — |
| Stream Event | Drop 2: "on a Write-Restricted Stream, the wrap's signature verifies" | rule | implemented | `stream.ts:298-309`; `src/lib/concord/control-address.ts:83` | `restricted: true` set only on the split Control Plane view; missing `sig` also refused. |
| Stream Event | Drop 3: "the wrap decrypts" | rule | implemented | `stream.ts:311-319` | — |
| Stream Event | Drop 4: "the seal is kind `20013` or `20014`" | rule | implemented | `stream.ts:320-322` | — |
| Stream Event | Drop 5: "the seal's signature verifies" | rule | implemented | `stream.ts:328-330`; `src/lib/concord/verify-cache.ts:50-76` | Memo recomputes the id from this copy before trusting the cache. |
| Stream Event | Drop 6: "the rumor's `pubkey` equals the seal's" | rule | implemented | `stream.ts:346-351` | — |
| Stream Event | Drop 7: "a rumor id, *if carried*, equals the id recomputed from its fields" | rule | implemented | `src/lib/concord/stream.ts:354-371` (`openWrap`) | Id recomputed always; absent accepted, mismatch dropped (#471); `stream.test.ts` "accepts a rumor carrying no id". |
| Encrypted vs plaintext | Kind 20013: "the rumor is NIP-44-encrypted inside the already-encrypted wrap" | rule | implemented | writer `stream.ts:149-150`; reader `stream.ts:335-336` | — |
| Encrypted vs plaintext | Kind 20014: "the seal's `content` holds the rumor's serialized JSON string verbatim" | rule | n/a | reader `stream.ts:337-338`; writer `stream.ts:151` | Reader implemented; grimoire never publishes a plaintext seal (writer path exists, used only by tests). Out of scope by owner decision (11 Dec 2026): admin/minting writer side. |
| Encrypted vs plaintext | "a re-wrap MUST carry the exact bytes forward, never re-serialize them" | MUST | n/a | `stream.ts:383-394` | `rewrapSeal` forwards the seal's `content` string untouched, but no production code calls it (grimoire never compacts). |
| Encrypted vs plaintext | "Which form applies is a fixed property of the protocol … never a per-message choice" | rule | implemented | `src/lib/concord/chat.ts:120-122`; `src/services/concord-rumor-store.ts:277-282`; `edition.ts:161-166`; `rekey.ts:196-200`; `guestbook.ts:158`; `dissolution.ts:55-60` | Writers hard-code 20013 (`send.ts:219`, `concord-join.ts:368`, `concord-presence.ts:258`); the `kinds.ts:214` "NOTHING ENFORCES THIS YET" comment is stale. |
| Encoding | "Hex is lowercase … 64 lowercase hex characters" | rule | partial | writer `derive.ts:62` (`bytesToHex`), `stream.ts:177`; reader `derive.ts:65-70` | `hex32` accepts uppercase (`/i`) and lowercases it; equality checks (`stream.ts:288,439`) are strict. |
| Encoding | "Decimal strings are canonical … a reader refuses any other spelling" | rule | partial | `stream.ts:254-260` (`ms`); `src/lib/concord/edition.ts:43`; `stream.ts:445` (epoch) | `expiration` and `timer` tags are parsed with lenient `Number()` (`disappearing.ts:63,101`), deliberately for armada parity. |
| Encoding | "An encrypted application document may choose its own encoding" (Community List only) | MAY | implemented | `src/lib/concord/community-list.ts:149-174`; `src/lib/concord/join.ts:103-160` | Reader accepts hex and base64url; writer spells base64url on kind 33302 (CORD-02 §8 rows). |
| Encoding | "Pubkeys are x-only hex, never bech32" | rule | implemented | `stream.ts:177` (`getPublicKey`), `:288`; `concord-adapter.ts:975` | No `nip19` decode anywhere in `src/lib/concord` or `src/services/concord-*`. |
| Encoding | "Tag values are strings … decimal form with no leading zeros: `"4"`, never `4`" | rule | implemented | `stream.ts:118,180,408`; `src/lib/concord/send.ts:72,77,201,209` | All numeric tag values pass through `String()`/`toString()`. |
| Encoding | "Empty content is `""`, never `null` and never omitted" | rule | implemented | `src/lib/chat/adapters/concord-adapter.ts:840`; `stream.ts:120-126` | Deletes send `content: ""`; `buildRumor` types content as `string`. |
| Encoding | "`created_at` is unix seconds, untweaked. Sub-second ordering rides a tag" | rule | implemented | `stream.ts:117-118`, `:245-262` | `["ms", 0..999]`, strict decimal. |
| Binding | "MAY bind them: commit the context as tags inside the signed rumor, and check them against the coordinate whose key opened the wrap" | MAY | implemented | `stream.ts:402-451`; `send.ts:190`; `chat.ts:123`; `src/services/concord-presence.ts:193` | Duplicate binding tags are refused rather than disambiguated (`stream.ts:413-427`). |
| Write-Restricted | "MAY split them: the stream keypair … held by a narrower set of writers, … content encrypted under … a *second* shared key" | MAY | n/a | `control-address.ts:71-85` | Read side implemented (address = `control_pk`, convKey from root); grimoire never signs a control wrap, so the writer side is unexercised. Out of scope by owner decision (11 Dec 2026): admin/minting writer side. |
| Write-Restricted | "A reader then needs only the writers' *pubkey* to subscribe, verify the wrap signatures, and decrypt, but cannot mint a wrap" | rule | implemented | `control-address.ts:62-66,84`; `stream.ts:298-309` | `sk` present only when the held `controlRoot` derives to the held address. |
| Write-Restricted | "a valid wrap proves only that *some* writer published it"; seal authority scheme unchanged | rule | implemented | `src/lib/concord/control.ts:353` (`citationSatisfied`); `edition.ts:150-166` | Edition authority is checked on the seal author's citation, not the wrap. |
| Deletions | "relays should reject giftwrap deletions by author" | SHOULD | n/a | — | Relay-side rule; grimoire runs no relay. |
| Deletions | "Clients should use at least one relay that rejects giftwrap deletions" | SHOULD | missing | `src/services/concord-publish.ts:117-125`; `concord-join.ts:370` | Relays come from the bundle/community verbatim; no NIP-11 or policy probe exists. |
| Deletions | "Users delete their content in a stream by sending giftwrapped kind 5 deletion events" | rule | implemented | `concord-adapter.ts:820-851`; `send.ts:200-202` | Self-delete only; reader applies self or authorized-moderator deletes (`chat.ts:473-490,594-615`). |
| Deletions | "They can also delete their own giftwraps by `p` tag … if the client saved the ephemeral key" | MAY | missing | `stream.ts:176`; `send.ts:221-225` | Ephemeral `sk` is generated and discarded; no bare kind-5 by `p` is ever built. |
| Deletions | "A client holding the author's secret key SHOULD derive that key (`concord/wrap-owner`)" | SHOULD | missing | `stream.ts:176` | No `wrap-owner` label anywhere in `src/`; `p` is random. Grimoire's signers (NIP-07/46) usually expose no secret, so only nsec accounts could ever derive it. |
| Deletions | "A client checks a derived key against the wrap's `p` tag before deleting with it" | rule | missing | — | Follows from the two rows above. |
| Deletions | "clients SHOULD give them an `expiration` (NIP-40) …" | SHOULD | divergent | `send.ts:208-209`; `src/lib/concord/disappearing.ts:43-46,86` | Kind 5 is in `NEVER_EXPIRING_CHAT_KINDS`, so no deletion ever gets an expiration; grimoire follows CORD-08 §2, which contradicts this SHOULD (a spec-internal tension). |
| Deletions | "A deletion that is the only thing hiding a stored giftwrap, such as a moderator's, gets none" | rule | implemented | `disappearing.ts:86` | Vacuously: grimoire never stamps any deletion, and never issues moderator deletes. |
| Removing Participants | "Removing a participant requires a new stream" | rule | n/a | `src/services/concord-rekey-watch.ts:4-7` | Grimoire never rotates or kicks; it only adopts rotations others publish. |
| Removing Participants | "upgrading an existing chatroom to a new stream and merging events from both into one view" | MAY | implemented | `src/lib/concord/types.ts:247`; `chat.ts:107-113,129-131`; `concord-rekey-watch.ts`; `src/services/concord-adoptions.ts:1-12` | A channel holds every epoch's stream; wraps are opened by matching `wrap.pubkey`, retired epochs cut off at `retiredAt`. |

## CORD-02 Communities

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| §1 | `community_id = sha256("concord/community" ‖ owner_xonly ‖ owner_salt)` | rule | implemented | `src/lib/concord/derive.ts:613` (library `communityId`) | Plain SHA-256, not hkdf; spec vector reproduces. |
| §1 | `owner_salt` travels in invites, "letting any member recompute the community_id and confirm the founder" | rule | implemented | `src/lib/concord/invite.ts:111-122`, `src/lib/concord/community-list.ts:697-700` | Bundle and List entry both fail closed on mismatch. |
| §1 | Genesis is "exactly two owner-signed editions" (metadata + `general`) at epoch 0 | rule | n/a | `src/lib/concord/control.ts:5-7` | Grimoire never creates a Community; reader does not validate genesis shape. |
| §1 | Roles v2 activated right after genesis, first `@everyone` lists `#general` | rule | n/a | — | Creator-side; grimoire folds no vsk 13 at all (see App. B). |
| §2 | `community_root` is a separate key "deliberately not derived from the community_id" | rule | implemented | `src/lib/concord/community-list.ts:703-704` | Root read from join material, never derived. |
| §2 | Every member holds `control_pk` "delivered in invites, synced in the Community List, handed forward by base rekey blobs" | rule | implemented | `src/lib/concord/invite.ts:58`, `community-list.ts:67,710`, `src/lib/concord/rekey.ts:144-145` | All three delivery paths read. |
| §2 | Only `control_root` holders can mint a verifying wrap; "forgery fails the wrap signature and is dropped" | MUST | implemented | `src/lib/concord/stream.ts:298-309`, `src/lib/concord/control-address.ts:83` | `restricted: true` forces wrap-signature verification on split epochs. |
| §2 | Possession of `control_root` "is a spam gate, never authority"; editions judged by sealed actor's rank | rule | implemented | `src/lib/concord/control.ts:804-813` | Roster gate applied to every edition regardless of wrap signer. |
| §2 | `control_root` delivered in Grant, "synced across its holder's own devices in the Community List" | rule | n/a | `src/lib/concord/community-list.ts:74,745-752`, `src/services/concord-join.ts` | Read and preserved; Grant-delivered `controlWrap` not ingested into the List (grimoire never promotes). Out of scope by owner decision (11 Dec 2026): admin/minting writer side. |
| §3 | Epoch is a `u64` counter bumped only on Rekey | rule | implemented | `src/lib/concord/derive.ts:78-86` | `bigint` throughout; `u64be` big-endian. |
| §4 | `group_key`: seed = hkdf, sk = scalar_normalize, pk = xonly | rule | implemented | `src/lib/concord/derive.ts:234` (library `deriveGroupKeyDefault`) | Spec vectors reproduce for every label grimoire derives. |
| §4 | Plane events live at `{"kinds":[1059],"authors":[pk]}` | rule | implemented | `src/lib/concord/plane-sync.ts:671-672,938-941` | Control and Guestbook sweeps filter exactly so. |
| §4 | True time is `created_at*1000 + ms`; every comparison uses this basis | rule | implemented | `src/lib/concord/stream.ts:245-262,369` | `OpenedEvent.ms` used by coalesce, feed, fold tiebreaks. |
| §4 | First `ms` tag "MUST be a decimal in 0..999 without leading zeros"; else malformed and dropped; valueless tag malformed | MUST | implemented | `src/lib/concord/stream.ts:253-260` | Strict regex; throws → wrap dropped. |
| §4 | Absent `ms` means 0 | rule | implemented | `src/lib/concord/stream.ts:247` | — |
| §4 | Control editions and kind 3303 "carry none" | rule | n/a | `src/lib/concord/edition.ts:104` | Grimoire writes neither; builder passes `ms: null`. |
| §5 | Control Plane: `control_pk` from `control_root`, `control_conv_key` from `community_root` | rule | implemented | `src/lib/concord/control-address.ts:49,62-66,71-77` | Address held, conv key derived from root. |
| §5 | Reader "subscribes by control_pk — held, never derived", checks wrap signature, decrypts with conv key | rule | implemented | `src/lib/concord/control-address.ts:71-86`, `src/lib/concord/stream.ts:298-313` | — |
| §5 | "A verifying wrap proves only that a control_root holder published it"; seal actor + Roster sole authority | rule | implemented | `src/lib/concord/control.ts:804-813` | — |
| §5 | Legacy epochs: client "MUST retain" `concord/control` pk/sk as address+signer for pre-split epochs | MUST | implemented | `src/lib/concord/control-address.ts:50-53`, `src/lib/concord/derive.ts:381-394` | Legacy branch when `controlPk` absent; test `control-address.test.ts:35-47`. |
| §5 | Chat Plane: `channel_pk = group_key("concord/channel", channel_key, channel_id, epoch)` | rule | implemented | `src/lib/concord/derive.ts:362-370` | — |
| §5 | `guestbook_pk = group_key("concord/guestbook", community_root, community_id, epoch)` | rule | implemented | `src/lib/concord/derive.ts:421-434`, `guestbook.ts:40-44` | Swept across every held epoch. |
| §5 | Guestbook carries Joins, Leaves, Kicks, **Timeouts (3314)**, **Nicknames (3315)** | rule | implemented | `src/lib/concord/kinds.ts` (`PLANE_RULES`) | 3314 and 3315 admitted, stored and read (`timeouts.test.ts`, `nicknames.test.ts`) |
| §5 | Coalesce flat: "latest Join, Leave, or Kick wins" per npub | rule | implemented | `src/lib/concord/guestbook.ts:129-223` | — |
| §5 | Kick honored only if signer holds `KICK`, "or BAN for the departure a lifted Ban writes", and outranks target | rule | implemented | `src/services/concord-members.ts:77-93` (`coalesceOptions`) | KICK or BAN via `canActOnMember`, strict outrank kept (#465); `concord-members.test.ts` "honors a kick from a BAN holder". |
| §5 | Observed authors: "every valid event a client decrypts names its real author" → observably present | rule | implemented | `src/services/concord-rumor-store.ts:451` (`observedAuthors`) | Walks every Chat Plane rumor via `[communityId+channel]` (#465); `concord-members.test.ts` "counts EVERY chat-plane kind". |
| §5 | Observation counts forward: newer than latest Leave/Kick/Ban "and newer than a Refounding whose snapshot omitted them" | rule | partial | `src/lib/concord/guestbook.ts:335-350` | Leave/Kick/Ban handled; the refounding-omission floor is not. |
| §5 | Complete Memberlist = coalesced ∪ observed − Banlist | rule | implemented | `src/lib/concord/guestbook.ts:322-352`, `concord-members.ts:94-99` | — |
| §5 | Entry "more than one hour ahead of the receiver's clock is dropped outright" | rule | implemented | `src/lib/concord/guestbook.ts:35,155,263` | Also cursor clamp at `plane-sync.ts:871`. |
| §5 | `ms` outside 0..999 "is malformed and its entry is dropped, not interpreted" | rule | implemented | `src/lib/concord/stream.ts:253-260` | — |
| §5 | Ties: self-signed/authorized Kick beats snapshot, then lower rumor id (inner event's) | rule | implemented | `src/lib/concord/guestbook.ts:139-147` | `rumorId` is the inner id. |
| §5 | Snapshot is secondhand: seeds state; any self-signed entry "at or after its timestamp supersedes it" | rule | implemented | `src/lib/concord/guestbook.ts:145,211-217` | — |
| §5 | Snapshot "honored only from the npub whose Refounding minted that epoch" | rule | partial | `src/lib/concord/guestbook.ts:56-65,201` | Set of refounders across held epochs, not per-epoch exact (acknowledged residual). |
| §5 | Joiner "honors the earliest snapshot in the epoch from an npub its fold lets rotate the base, the owner or a holder of BAN, the lower npub breaking a tie" | rule | implemented | `src/lib/concord/guestbook.ts:85` (`snapshotAuthorities`); `concord-members.ts:65-68` (`mayRotateBase`) | Earliest snapshot by owner/unbanned BAN holder, lower npub tie (#465); pick spans joiner epochs; `guestbook.test.ts`, `concord-members.test.ts`. |
| §5 | "A reader that adopted the rotation keeps the Rotator it verified" | rule | implemented | `src/services/concord-rekey-watch.ts:463`, `community-list.ts:706-708` | Refounder persisted per held root. |
| §5 | Snapshot lists present members only, chunks at 400, one id + one timestamp, `i`/`n` 1-based | rule | partial | `src/lib/concord/guestbook.ts:200-219` | Chunks consumed independently (as spec allows) but `snap` tag never parsed or validated. |
| §5 | Member absent from epoch's snapshot "publishes a fresh Join, self-signed and unsuppressable" | rule | missing | `src/services/concord-join.ts:351-372` | Join written only at invite accept; no own-state check after epoch adoption. |
| §5 | Lost Join restored once, "SHOULD be dated by the plane rather than the clock" | SHOULD | missing | — | No lost-Join detection or restoration. |
| §5 | "never publishes a Join while one of its own stands, and retries one by re-sending the same signed event" | rule | partial | `src/services/concord-join.ts:673` | Plan item 6: accepting an invite writes no Join while the member's own coalesced Guestbook state is a Join (`guestbook: "standing"`); a held member who was kicked, or whose Join never landed, writes one (`concord-join.test.ts`). A failed Join is reported, not retried with the same signed event. |
| §5 | Join `invite` tag "always three elements, "" when unlabelled" | rule | implemented | `src/lib/concord/join.ts:191-198` | — |
| §5 | Join/Leave kind 3306, content is the verb | rule | implemented | `src/lib/concord/join.ts:201`, `guestbook.ts:162-169`, `src/services/concord-leave.ts:60` (`publishGuestbookLeave`) | Plan item 6: a self-signed Leave ("leave", no tags) at the current epoch's Guestbook, from the community row's "Leave community" (`concord-leave.test.ts`). |
| §5 | Kick 3309 names `p` target and cites `vac` Grant | rule | implemented | `src/lib/concord/guestbook.ts:185-198`, `edition.ts:66-79` | Reader only. |
| §5 | Control seals "MUST be plaintext (kind 20014)" | MUST | implemented | `src/lib/concord/kinds.ts:221`, `concord-rumor-store.ts:278-283`, `edition.ts:161-166` | Enforced at ingest and parse. |
| §5 | Chat, Guestbook, rekey seals "MUST be encrypted (kind 20013)" | MUST | implemented | `src/lib/concord/chat.ts:120`, `guestbook.ts:158-159`, `rekey.ts:195-200`, `send.ts:219`, `concord-join.ts:368` | Writer and reader sides. |
| §5 | Channel access plane and writer addresses' seals MUST be encrypted | MUST | implemented | `access-plane.ts` (`parseWriterDelivery`); `chat.ts` (`openWriterWrap`) | Reader side: a delivery under a plaintext seal is refused (`access-plane.test.ts`); writer-address wraps open only as encrypted seals. Grimoire writes neither plane yet. |
| §6 | Metadata entity at `vsk 0`, gated by `MANAGE_METADATA` | rule | implemented | `src/lib/concord/control.ts:804-813` | — |
| §6 | `name` caps at 64 bytes, `description` at 10000 bytes UTF-8 | rule | implemented | `src/lib/concord/control.ts:816-828`, `types.ts:26-28` | Oversize edition refused as malformed (see CORD-04 §1 "links but applies nothing" divergence). |
| §6 | Icon/banner: fetch blob, decrypt, "verifies the hash, so a swapped blob fails closed" | rule | implemented | `src/lib/concord/image.ts:157-160` | — |
| §6 | "A reader uses the first 5 distinct entries of any relay list and ignores the rest" | rule | implemented | `src/lib/concord/types.ts:35-49`, `control.ts:838`, `community-list.ts:799`, `invite.ts:100` | — |
| §6 | Bundle/edition "MUST stay usable when its relay list is trimmed" | MUST | n/a | — | Writer rule; grimoire writes no metadata or bundles. |
| §6 | Client "may optionally rebroadcast old events to a newly adopted relay" | MAY | missing | — | No rebroadcast. |
| §6 | `voice_relays`: at most 8 `https://` URLs ≤256 bytes; reader "takes the first 8 entries that fit" | rule | missing | — | Field unread anywhere; grimoire has no peer-to-peer calls. |
| §6 | `message_expiration` optional timer | rule | implemented | `src/lib/concord/disappearing.ts:37`, `types.ts:97` | — |
| §6 | Editor "MUST round-trip fields it doesn't understand" in `custom`/top-level | MUST | n/a | `src/lib/concord/types.ts:99-101` | Grimoire never edits metadata; types keep unknowns. |
| §7 | Invite delivers id, salt, root, current `control_pk`, channel keys | rule | implemented | `src/lib/concord/invite.ts:48-72,111-122` | Read side; Direct Invite also read. |
| §8 | Community List is kind 33302 addressable, `d` = fragment index in decimal | rule | implemented | `src/services/concord-communities.ts:134-138,150-176`, `concord-join.ts:219` | — |
| §8 | Published to "own write relays and the stock dictionary relays", read from both | rule | partial | `src/services/concord-communities.ts:146-148,155-156`, `concord-join.ts:253` | Outbox relays only; stock relays neither read nor written (documented). |
| §8 | Every named 32-byte value is unpadded base64url, 43 chars, at any depth; writer writes only that | MUST | implemented | `src/lib/concord/join.ts:95-144,157-182` | 33302 written base64url; 13302 no longer written (plan item 4). |
| §8 | Reader reads any other spelling as malformed "except 64 lowercase hex" | rule | partial | `src/lib/concord/community-list.ts:151-186` | Accepts uppercase hex (`/i`) and non-canonical trailing bits (`atob` lenient). |
| §8 | Unknown field "keeps its author's encoding verbatim and is never decoded" | MUST | implemented | `src/lib/concord/community-list.ts` (`canonJoinMaterial`, `ext32`), `src/lib/concord/join.ts` (`encodeMaterial`) | Plan item 4: the armada extensions `refounder`, `held_roots[]`, `priors[]` and `channel_cuts[]` keep their author's spelling on read and write. They are decoded only at use, so a base64url cut still floors its channel (`community-list.test.ts`, `join-writer.test.ts`). |
| §8 | "Do not case-fold these" | rule | implemented | `src/lib/concord/community-list.ts:172-174` | Only hex branch lower-cases. |
| §8 | Join material subset; "never the icon… never the link fields" | rule | implemented | `src/lib/concord/join.ts:44-67` | — |
| §8 | Embedded snapshot "carries no community_id (it inherits the entry's)" — required omission | MUST | implemented | `src/lib/concord/join.ts:315` (`shapeEntryForFragment`) | Deleted on 33302 writes (#470); `join-writer.test.ts` "omits the embedded snapshots' community_id". |
| §8 | `seed` absent "whenever it equals current — byte equality" — required omission | MUST | implemented | `src/lib/concord/join.ts:315-324` (`shapeEntryForFragment`) | Omitted on canonical-byte equality (#470); `join-writer.test.ts` "omits ... a seed equal to current". |
| §8 | Writer "MUST overwrite" seed's cosmetic fields (`name`, `relays`, channel names) from `current` | MUST | implemented | `src/lib/concord/join.ts:280-295` (`shapeEntryForFragment`) | Name, relays, channel names copied from current before comparing (#470); `join-writer.test.ts` "overwrites the seed's cosmetic fields". |
| §8 | `channels` entry `{id,key,epoch,name}`; `key` absent for known-not-held and reader "MUST accept such an entry" | MUST | partial | `src/lib/concord/community-list.ts:787-796,355-358` | Merge preserves it; `rehydrateCommunity` skips it (no runtime channel) — entry survives in document. |
| §8 | seed keeps lower epoch, current higher; within epoch higher `rev` wins, then lowest canonical bytes | rule | implemented | `src/lib/concord/community-list.ts:368` (`pickSnapshot`) | Epoch, then `rev`, rank, canonical bytes (#470); `community-list.test.ts` "mergeCommunityLists and revisions". |
| §8 | Canonical bytes: keys sorted bytewise, no whitespace, 32-byte values as lowercase hex, `community_id` present | rule | implemented | `src/lib/concord/community-list.ts:325` (`canonicalSnapshotBytes`) | Inherited `community_id` injected, hex spelling, UTF-8 key order (#470); `community-list.test.ts` "canonicalSnapshotBytes". |
| §8 | "An absent seed reads as equal to current" | rule | implemented | `src/lib/concord/community-list.ts:481-485` | — |
| §8 | Foreign key material enters only through accept gates | rule | implemented | `src/lib/concord/invite.ts:111-122`, `concord-join.ts:291-296` | Bundle validated before `entryFromBundle` (but see CORD-05 §1 held-match row). |
| §8 | `rev`: absent = 0, 0 never written, >2^53−1 reads as 0 | rule | implemented | `src/lib/concord/community-list.ts:351` (`revOf`); `src/lib/concord/join.ts:174-204` | Absent/invalid/unsafe read as 0; fresh entry writes none (#470); `community-list.test.ts` "revOf", `join-writer.test.ts`. |
| §8 | Writer changing a snapshot sets `rev` one past what it read; keeps it when unchanged | MUST | implemented | `src/lib/concord/join.ts:204` (`reviseEntry`); `src/services/concord-join.ts:142` (`planWrites`) | Bumped past highest read, kept when unchanged (#470); `concord-join.test.ts` "bumps rev", "keeps the rev". |
| §8 | Writer "MUST build its snapshot from what it read": carry forward keys, `control_root`, unknown fields, higher channel epochs | MUST | implemented | `src/lib/concord/community-list.ts:428-516`, `concord-join.ts:171-178` | Merge unions channels/held_roots/unknowns; `control_root` carried via spread. |
| §8 | Writer writes `channels` "ordered by the raw 32 bytes of each id" | MUST | implemented | `src/lib/concord/community-list.ts:401` (`sortChannelsByIdBytes`); `join.ts:331` | Byte order on write and union (#470); `join-writer.test.ts` "writes channels ordered by id bytes". |
| §8 | Tombstone: newest of `added_at`/`removed_at` wins; one tombstone per Community at later `removed_at`; permanent | rule | implemented | `src/lib/concord/community-list.ts:565-571,622-627`; `src/services/concord-join.ts:252` (`planLeave`) | Plan item 6: leaving writes one tombstone per Community (an earlier one replaced at the later `removed_at`, its unknown fields kept), read-modify-write, only the documents holding it (the newest fragment when none does), the retired entry dropped, dated past the entry's `added_at`; only a write that drops the entry is exempt from the ceiling (§8 "a write that strictly shrinks"). The tombstone is written before the Guestbook Leave, so a failed write announces nothing. |
| §8 | Client "MUST omit an entry whose added_at does not exceed its Community's removed_at" | MUST | implemented | `src/lib/concord/join.ts:354-362` (`serializeCommunityList`) | 33302 fragments drop retired entries, tombstone kept; 13302 untouched (#470); `join-writer.test.ts`, `concord-join.test.ts` "drops a retired entry". |
| §8 | SHOULD capture departing Community's keys locally before tombstoning | SHOULD | implemented | `src/services/concord-leave.ts:83` (`leaveCommunity`, `departedKey`) | Plan item 6: the entry as the List holds it (seed and current) is kept in `concordKv` before the tombstone is written; the logout wipe takes it. The owner and a staffer holding the `control_root` are refused (the entry is that key's only home). Nothing reads it back yet (a re-join backfill from it is future work); decrypted messages are wiped on leave. |
| §8 | `frags` declared in every fragment; newest governs, "at equal age the larger value wins" | rule | implemented | `src/services/concord-communities.ts:283-292` | Writer carries fragment's own `frags` via `extras` (`community-list.ts:553`). |
| §8 | Complete List = fragment at every index below `frags`; index ≥ `frags` out of range | rule | implemented | `src/services/concord-communities.ts:294-300` | — |
| §8 | Reader "unions the fragments"; same `community_id` merges to one membership | rule | implemented | `src/lib/concord/community-list.ts:534-574` | — |
| §8 | Scoped write rewrites only the fragment holding the membership | rule | implemented | `src/services/concord-join.ts:155-180` | Holding fragment, else newest (lowest index on tie). |
| §8 | Repack "MUST NOT proceed without the complete List" | MUST | n/a | `src/services/concord-join.ts:244-248` | Grimoire never repacks; refuses instead. |
| §8 | Every write is read-modify-write: "MUST union its own state into the newest copy… MUST NOT publish a fragment built from local state alone" | MUST | implemented | `src/services/concord-communities.ts:409-451`, `concord-join.ts:298-318` | Fresh fetch unioned with mirrored floor; unreadable slot aborts. |
| §8 | Repack lowering `frags` "MUST empty the fragments it drops" | MUST | n/a | — | No repack. |
| §8 | Client "MUST verify that the fully encoded event… does not exceed 65,536 bytes" and "MUST start a new fragment rather than exceed it" | MUST | partial | `src/services/concord-join.ts:275-277` | Now measured in UTF-8 bytes (#470); still refuses rather than starting a new fragment. `concord-join.test.ts` "measures the ceiling in bytes". |
| §8 | SHOULD pack to target comfortably under ceiling (ref. 56 KiB) | SHOULD | missing | `src/lib/concord/join.ts:35` | `LIST_TARGET_BYTES` defined, never used. |
| §8 | Strictly-shrinking write exempt from ceiling | rule | n/a | — | Grimoire only ever adds. |
| §8 | `created_at` "strictly greater than that fragment's previous value" | MUST | implemented | `src/services/concord-join.ts:223-227` | `max(now, prev+1)`. |
| §8 | "MUST NOT republish from a copy older than the newest it has seen for that index" | MUST | implemented | `src/services/concord-communities.ts:409-451`, `concord-join.ts:147,178` | Fresh ∪ mirrored; `replaces` = newest. |
| §8 | Relay tie-break at equal `created_at` is lowest id | rule | implemented | `src/services/concord-communities.ts:166-172` | Mirrors relay behaviour when picking newest copy. |
| §8 | "MUST round-trip unknown fields verbatim" on fragment, entry, snapshot, tombstone, every `channels` entry | MUST | implemented | `src/lib/concord/community-list.ts:265-272,428-516`, `join.ts:161-181` | `structuredClone` + spread; test `community-list.test.ts:72,389,511`. |
| §8 | "MUST NOT shed unknown fields to fit the ceiling" | MUST | implemented | `src/services/concord-join.ts:239-248` | Refuses rather than sheds. |
| §8 | Fragment-level unknowns: reader unions, lowest index wins; writer "serializes them all onto fragment 0" | rule | partial | `src/lib/concord/community-list.ts:550-553`, `concord-communities.ts:303-306` | Reader side done; writer carries only the rewritten fragment's own extras, never consolidates onto fragment 0. |
| §9 | `dissolved_pk = group_key("concord/dissolved", community_id, 0…0)` | rule | implemented | `src/lib/concord/derive.ts:494-497` | Spec vector reproduces. |
| §9 | Presence of one valid owner-signed edition is the state; "only the owner's signature counts" | rule | implemented | `src/lib/concord/dissolution.ts:52`, `concord-dissolution.ts:93-143` | Verified against committed owner. |
| §9 | Tombstone: kind 3308, `vsk 10`, plaintext seal | rule | implemented | `src/lib/concord/dissolution.ts:55-67` | — |
| §9 | On sight client seals: "read-only, subscriptions halted" | rule | implemented | `useConcordWire.ts` (`buildWireInputs`); `concord-state.ts` (`syncCommunityState`); `concord-members.ts` (`syncRoster`); `concord-call.ts` (`joinCall`); `ConcordViewer.tsx`; `chat.ts` (`dissolvedAtMs`); `concord-dissolution-halt.test.ts`, `chat.test.ts` | A dissolved Community leaves the wire (no control, Guestbook or channel REQ; the grave rings its control scope so a running wire rebuilds without it), its Control and Guestbook sweeps stop, call presence is neither watched nor announced, and the composer reads "This community has been dissolved; it accepts nothing new." History still pages in from relays (its stream keys stay registered, so a NIP-42 relay is answered after a relaunch), with no ceiling at the grave so a self-delete wrapped after it arrives; the timeline and search honor nothing dated after it (posts, edits, reactions, moderator deletes) but a member's delete of their own message. Channel unread badges still count rows the live wire stored between the grave and its discovery, until the channel is read. |
| §9 | Seal one-way; terminal memo | rule | implemented | `src/services/concord-dissolution.ts:43-67,97-99` | Persisted to Dexie, never re-derived. |
| §9 | "a Refounding cannot cross a tombstone (no epoch advance past it is honored)" | rule | implemented | `src/services/concord-rekey-watch.ts:329-333,513-517` | Both base and channel watches. |
| §9 | Kick after tombstone refused, before honored (ordering) | rule | implemented | `src/services/concord-members.ts:55-60` | — |
| §9 | Carve-out: member's delete of own past message "always honored, even post-seal" | rule | implemented | `src/lib/chat/adapters/concord-adapter.ts:991-997` | Kind 5 exempt from gate. |
| §9 | Verifier "MUST check" `eid` equals this Community's id | MUST | implemented | `src/lib/concord/dissolution.ts:62-67` | Strict equality with `bytesToHex(communityId)`. |
| §9 | "MUST refuse… including the all-zero placeholder" | MUST | implemented | `src/lib/concord/dissolution.ts:62-67`, test `dissolution.test.ts:87` | Equality check rejects zeros; explicit test. |
| A.1 | `info = utf8(label) ‖ 0x00 ‖ id[32] ‖ epoch_be[8]?`; salt empty; len 32 | rule | implemented | library `concordHkdf`, via `src/lib/concord/derive.ts:234,463-491,532-611` | — |
| A.1 | Epoch is the only omittable field; `id` always 32 bytes (zeros where none) | rule | implemented | `src/lib/concord/derive.ts:96-108,496,556` | Test `derive.test.ts:211-228`. |
| A.2 | `conv_key = nip44_conversation_key(sk, pk)` | rule | implemented | `src/lib/concord/derive.ts:234` (library `deriveGroupKeyDefault`) | Computed with the key as x(sk²·G), equal to the self-ECDH; a persisted row without it still fills lazily. |
| A.3 | scalar_normalize: append counter byte starting at 0 on invalid scalar | rule | implemented | `src/lib/concord/derive.ts:234` (library `deriveGroupKeyDefault`) | — |
| A.5 | `prevcommit = sha256("concord/epoch-key-commitment" ‖ prev_epoch_be ‖ prev_key)` | rule | implemented | `src/lib/concord/derive.ts:641` (library `epochKeyCommitment`) | Vector reproduces. |
| A.6 | Labels implemented: channel, control, control-signer, rekey-pseudonym, base-rekey-pseudonym, recipient-pseudonym, guestbook, voice-signer/media/sender, dissolved, grant, banlist, pins, invite-links, invite-key | rule | implemented | `src/lib/concord/derive.ts:29-44` | All reproduce spec vectors (`derive-spec-vectors.test.ts`). |
| A.6 | Labels absent: `everyone`, `acl`, `sync`, `writers`, `tenure`, `edition-binding`, `channel-writer`, `channel-access`, `wrap-owner` | rule | partial | `src/lib/concord/derive.ts:16-18` | `channel-writer` is now derived (`writerGroupKey`, vector pinned) and `everyone` since #476; the library derives the Roles v2 ones. No derivation functions for the rest; the features they coordinate (CORD-03 §1/§5, CORD-04 §2/§8/§9, CORD-01 deletions) are not implemented. Re-audit d9cc3c5: `channel-writer`, `channel-access`, `everyone` derived; `acl/sync/writers/tenure/edition-binding/wrap-owner` still absent. |
| A.6 | Coordinate rows take raw A.1 output; address/signer/group rows take A.2 | rule | implemented | `src/lib/concord/derive.ts:534-595` vs `362-529` | — |
| App. A | Test vectors table (30 vectors) | rule | implemented | `src/lib/concord/derive-spec-vectors.test.ts` | The 21 vectors grimoire can derive are pinned; the 9 for absent labels were computed through raw A.1/A.2 during the audit and match. |
| App. B | NIP-44 65,535-byte cap "MUST enforce at every layer" | MUST | implemented | `src/lib/concord/stream.ts:83-96` (library `assertEnvelopeCap`) | Seal and wrap encryption both checked. |
| App. B | Every published event incl. outer wrap "MUST also serialize to at most 65,536 bytes" | MUST | implemented | `src/lib/concord/stream.ts:79,198-209` (`wrapSeal`); `src/services/concord-join.ts:233-234` | Plan item 2: every wrap is measured after signing and refused over 65,536 UTF-8 bytes (`stream.test.ts` "the serialized event cap"); the Community List as before. |
| App. B | "no version tag, anywhere" | rule | implemented | `src/lib/concord/stream.ts:178-181`, `edition.ts:16-17` | Wrap tags are `p` (+ NIP-40 `expiration`). |
| App. B | Durable kinds table (9, 1111, 7, 5, 1740, 3302, 3303, 3306, 3308, 3309, 3310, 3312) | rule | implemented | `src/lib/concord/kinds.ts:31-135` | 3314, 3315, 3320, 3321 absent (see §5 row). |
| App. B | Retired numbers never reused | rule | implemented | `src/lib/concord/kinds.ts:9-10,169-170` | — |
| App. B | Ephemeral: 21059 wrap; 23311, 23313, 23314 rumors | rule | implemented | `src/lib/concord/kinds.ts:22,108,110,115`, `concord-ephemeral.ts:111`; `concord-presence.ts:311,365` | 23314 registered and read off the 21059 wrap only; never stored (plan item 9) |
| App. B | Direct Invite: kind 3313 in kind-13 seal, `["k","3313"]` outer tag | rule | implemented | `src/lib/concord/direct-invite.ts:9-16`, `concord-invites.ts:143` | — |
| App. B | 33301 bundle, 33302 List, 13303 Invite List, 13302 retired | rule | implemented | `src/lib/concord/kinds.ts:140-160`; `src/services/concord-join.ts` (`planWrites`, 33302 only); `src/services/concord-communities.ts` (13302 still read) | Resolved by owner decision (plan item 4): 13302 is read and unioned, never written; a member holding only a 13302 List migrates it into fragment `"0"` on their next join (`concord-join.test.ts` "CORD-02 §8, owner decision"). |
| App. B | vsk registry 0–18 | rule | partial | `src/lib/concord/kinds.ts:164-185` | vsk 13 (Roles v2), 14, 15, 16, 17, 18 unregistered; fold reads vsk 1 only (`control.ts:744`). |

## CORD-03 Channels

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| §1 | Public `channel_pk = group_key("concord/channel", community_root, channel_id, root_epoch)` | rule | implemented | `derive.ts:29,362-376`; `channels.ts:247-251` | One stream per held root epoch, newest first. |
| §1 | Private `channel_pk = group_key("concord/channel", channel_key, channel_id, channel_epoch)` | rule | implemented | `channels.ts:253-265,289-308` | Current key + retained priors; `retiredAt` cutoff is grimoire-specific (`chat.ts:124-131`). |
| §1 Restricted | Channel is restricted when `@everyone … (−deny) ∪ allow` lacks SEND_MESSAGES | rule | implemented | `roles.ts:19-31` | No SEND_MESSAGES bit, no `@everyone`, no overwrites → "restricted" cannot be computed. Re-audit d9cc3c5: `roles-v2.ts:384` `channelRestricted` (#478/#497). |
| §1 Restricted | `writer_pk = group_key("concord/channel-writer", writer_secret, channel_id, writer_epoch)`; conv_key = read key | MUST | implemented | `derive.ts` (`writerGroupKey`); `channels.ts` (`writerAddressesOf`); `chat.ts` (`openWriterWrap`); `restricted-read.test.ts` | Reader: every address the ledger names is fetched (`concord-channel-sync.ts`) and the live one subscribed (`wire-spec.ts`), never AUTHed as; a wrap there must carry the writer key's signature and opens under a held read key. Spec vector A.6 `channel-writer` pinned. Writing there: not yet (#482 guard). |
| §1 Restricted | Writer secret delivered on access plane at writer scope, tagged `["writer", pk]`; adopt only if it derives to the ledger's address and Roster lets them post | MUST | implemented | `access-plane.ts` (`parseWriterDelivery`, `judgeWriterDelivery`); `concord-writer-keys.ts` (`watchWriterDeliveries`); `access-plane.test.ts`, `concord-writer-keys.test.ts` | Adopted for the ledger's live writer entry only, minted under the current root: the secret must derive to exactly its address and the `writer` tag; the reader must be an unbanned member who manages the Channel, or whom the Roster lets post (SEND_MESSAGES, unknown permissions are no grant) and no `stop` names; at a certifier epoch a non-manager takes it only with its certificate. Deliverer must be the epoch's minter or a manager (spec-reading 12). Kept in `concordWriterKeys`. |
| §1 Certificates | Every writer-address post carries `["wcert", sig]` (kind 3320 preimage, `concord/writer-cert`); reader checks offline; "malformed one counts as none" | MUST | implemented | `writers.ts` (`verifyWriterCertificate`, `readWriterCertificate`); `writers.test.ts` | First `wcert` decides, lowercase only; the spec vector (d, certifier, event id, signature) is pinned. An epoch naming no certifier is judged on its window alone. Writer side: every write grimoire sends at a writer address carries its certificate, and none is sent without one where the epoch names a certifier (`planWriterRoute`). |
| §1 Certificates | Certifier secret at certifier scope; manager certifies without new epoch; leaver drops writer/certifier secrets | MUST | n/a | `access-plane.ts` (`judgeWriterDelivery`); `concord-writer-keys.ts` (`pruneWriterKeys`, `clearWriterKeys`); `concord-communities.ts` (`replaceVault`, `clearCommunities`) | A manager adopts the certifier secret at the certifier scope when it is the ledger's certifier (`getPublicKey(secret)`); `cert`/`rcert` taken only when that certifier signed them for this reader. Every writer and certifier secret goes when the Community leaves the list, and on logout. Certifying others is writer side (not done). Out of scope by owner decision (11 Dec 2026): certifying others is admin writing; the reader half stays in §1 What stands. |
| §1 Ledger | Writers ledger is vsk 18 at `writers_locator`; shape `{channel, ledger[], retired[]}`; ≤64 entries, epochs strictly rising, one entry appended per edition verbatim | rule | implemented | `roles-v2.ts` (library `foldControl`, `writersViewOf`) | Folded by `@applesauce/concord` on Roles v2; projected onto a plain `WritersView` that persists with the fold, so a cached fold routes and judges the same. Legacy Communities keep no ledger. |
| §1 Ledger | Malformation list (`channel` 64 hex & matches coordinate, integer bounds, x-only points, `at` non-decreasing, retired 4/5 elems, stop-after-open…) | rule | implemented | `roles-v2.ts` (library fold) | The library refuses a malformed edition and keeps the held head; the projection re-checks every field it copies and skips an unreadable ledger rather than failing the fold. |
| §1 Ledger | Windows: writer/`open` hold from `at` to next; `stop` moves nothing, voids one member's cert from `at` (`from` optional) | rule | implemented | library `pathWindows`; `writers.ts` (`judgeWrite`) | Stops carried per window, including ones surviving a retirement. |
| §1 Judging | Entry within 10 min of edition `created_at`; `by` = signer; judge whole chain; longest-history root, lower rumor id tiebreak; refuse >1h future; keep held head | rule | implemented | `roles-v2.ts` (library `foldWritersLedger`) | Library fold; the tracking floor is session-only, like grimoire's own head floors. |
| §1 Minting / Moving / Restricting / Stops / Fresh epochs / Serving / Backstops / Residuals | Minter dating rules, MANAGE_CHANNELS, read-memberlist-then-publish, `["mint", part, parts]`, stop lines, fresh-epoch triggers, serve-only-from-minter/manager, rank-staggered backstops, rate limits | MUST/SHOULD | n/a | — | Writer-only; the reader-side consequences (what stands, take-backs, departures) are the rows below — all missing. |
| §1 What moves | Reactions, deletions, voice presence/directives stay at the read address; everything else (typing incl.) moves to the writer address | rule | implemented | `writer-send.ts` (`planWriterRoute`); `concord-writer-send.ts` (`routeWriterWrite`); `concord-adapter.ts` (`prepareSend`, `composerGate$`); `concord-outbox.ts`; `writer-send.test.ts`, `concord-adapter.test.ts`, `concord-outbox.test.ts` | While the ledger's newest moving entry is a writer entry, every write that moves (posts, replies, edits, zap announcements; in a Locked window reactions and deletions too) goes to the live writer address: signed by the writer key adopted from the access plane, encrypted under the read key, committing `wepoch` and the certificate that covers its kind (`wcert`, a manager's own minted with the certifier it holds, or in a Locked window `rcert` when its rights cover it). Before anything is signed, grimoire's own judge (`writerJudgmentOf` + `judgeWrite`, the reader's facts) must stand the write; otherwise it is refused with the reason, never sent to be held. Queued messages drain the same way, kept with a backoff while no key stands. The composer shows only once a post would stand; its notice says why not (no key yet, no certificate, react-only) and lifts live when a key arrives or the ledger moves. Reactions and deletions outside a Locked window stay at the read address. Typing: grimoire sends none. Private zaps stay withheld in such channels (a zap is paid before its announcement is judged). Voice presence in a Locked window: calls stay disabled (`announcesPresenceAt`). |
| §1 Locked | Locked when `@everyone` also lacks ADD_REACTIONS and CONNECT; `"locked": true` on writer entry; `rcert` scoped certificates cover reaction/presence/deletion, never a post | rule | implemented | `roles-v2.ts` (`writersViewOf`); `writers.ts` (`verifyScopedCertificate`, `readScopedCertificate`, `certified`, `judgeWrite`); `writers-locked.test.ts`, `restricted-read.test.ts` | Reader side. `locked` is read off the head's own entries only, so a retired window keeps none. In a Locked window everything moves: at the writer address a whole certificate covers every write, a scoped one a reaction on ADD_REACTIONS, presence and directives on CONNECT, a deletion always, never a post, edit or signal; at the read address a reaction, deletion or presence is judged as a post there (owner, manager, the grace by the kind's own bit). A certified reaction counts whatever ADD_REACTIONS the Roster now reads. First `rcert` decides; rights past 8 bytes are malformed. Spec vector (rights 131072) pinned. Deciding to Lock is the manager's (writer side, n/a). |
| §1 Sealed history | Kind 3321 seal pages (`{ids, range, next}` ≤300 ids), ledger `seal {page, read, until, run, count}`; below `until` a reader pages by id | rule | implemented | `sealed-history.ts` (`readSealPageBody`, `openSealPage`, `sealChainOf`, `sealedRumorIds`); `concord-sealed-history.ts` (`walkSealedHistory`); `concord-channel-sync.ts`; `writers.ts` (`judgeWrite`); `sealed-history.test.ts`, `sealed-history-read.test.ts` | Below `until` the read address is read by id, never by date: the first page is fetched by event id as the plane of the read epoch it names (every held plane at that epoch tried), its id recomputed, its wrap signature, binding, kind, signer (owner or MANAGE_CHANNELS) and body checked; its listed wraps are fetched, kept only when their id hashes and they ride the page's plane, and opened past the decode memo. The next page opens only once the reader scrolls past the range before (≤4 pages a scroll, ≤256 a chain). A by-date read stops at the seal's second; whatever it, or a live arrival, brings from below `until` is set aside unless the chain names it. A page that's missing, malformed, oversized, signed by someone who can't vouch, or a cycle ends the walk: what lies past it stays hidden. The walk is session-only, like the head floors. |
| §1 Quiet spans | Don't subscribe to read address while live window is Locked; anything dated inside a quiet span "dropped unopened, unkept and unflagged" except owner/MANAGE_CHANNELS | rule | partial | `writers.ts` (`quietSpans`, `inQuietSpan`, `readUntilBelowQuiet`); `wire-spec.ts`; `concord-channel-sync.ts`; `channels.ts` (`readQuiet`) | Spans run from ten minutes into each run of consecutive Locked windows (a fresh epoch continues one, an `open` ends it) to the first unlocked window, plus the seal's run. The read address isn't subscribed while the live window is Locked, and a by-date page that would start inside a span resumes below it. Anything there is dropped at every fold, unflagged, but a post by the owner or a present unbanned manager. Missing: a wrap that still arrives there (paging across a span's lower second) is opened and stored before the fold drops it. |
| §1 What stands | Judge each post on arrival against ledger, Roster, memberlist; writer-address posts need window + cert + no stop + present; owner/manager/10-min grace exceptions | rule | implemented | `writers.ts` (`judgeWrite`, `departureCuts`); `chat.ts` (`writerJudge`, `foldTimeline`); `writers.test.ts`, `restricted-read.test.ts` | Judged on every fold of the timeline and of local search: windows, root cutovers, certificates, stops, departures (a Leave while it lasts, a Kick for the rest of its epoch), owner/manager (a manager away is none), the ten-minute grace (only while restricted). Outside writer windows the read address is judged as an open Channel (§8 collapse). The open community's channel badges, notifications and reply previews count a row only where the ledger stands behind it, at either address (`concord-writer-judge.ts`, the timeline's own wiring with the Guestbook's departures; the reader's own posts always preview); a Channel without a ledger skips writer-address rows as before. The other communities' totals are judged the same way (`communityUnread` with each Channel's judge), and refold from the stored editions whenever a write can move their Control fold (`controlWriteTouches`), so they follow the ledger rather than the fold read when the sidebar first rendered. Observed presence is judged by the same ledger (a held post is no sign of membership). Locked windows, scoped certificates and quiet spans: rows above. |
| §1 Held posts | Post that doesn't stand is held apart (≤500 wraps / 4 MiB / 50 per author; 16 MiB per Community), re-judged on fold moves, manager sees flag | rule | partial | `chat.ts` (`foldTimeline`, `HELD_CHANNEL_CAP`, `HELD_AUTHOR_CAP`); `ChatViewer.tsx` | Not shown, and judged again on every fold, so it joins the history once it stands. A reader who manages the Channel (the owner, or a present unbanned MANAGE_CHANNELS holder) sees a held message or threaded reply collapsed as "held: not an authorized poster here", at most 500 per Channel and 50 per author, nearest to now first; never a search hit. The 4 MiB per Channel is counted on each held rumor's estimated wrap size (`estimatedWrapBytes`: the store keeps rumors, not wraps); once a post overflows it, everything farther from now goes too. Past a Community's 16 MiB the Channel holding the most gives up its furthest first (`communityHeldKeep`, `HELD_COMMUNITY_BYTES`; `held-budget.test.ts`), judged over each Channel's held posts as this session last folded it, so a Channel not read this session counts nothing. The budget is recorded per reader, so an account switch starts from nothing, and sign-out clears it (`resetHeldBudget`). A held post is no sign of presence at either address: the member list's observed authors skip a post each Channel's ledger holds at the read address, and count at a writer address only what it stands behind (`observedAuthors` with `presenceJudgesOf`). Missing: held rumors stay in the store (held rows still count toward a page). |
| §1 Take-backs | On new `stop`/writer entry or Guestbook departure, refetch and re-judge shown posts; "its own posts it keeps" | rule | implemented | `chat.ts` (`foldTimeline`); `concord-adapter.ts` (fold and Guestbook doorbells); `concord-rumor-store.ts` (`writeFoldedControl`); `concord-members.ts` (`syncRoster`) | An open timeline re-reads when its Community's fold is written or its Guestbook takes fresh entries, and judges every stored post again at the address it came to and the epoch it committed (B1 keeps the address). The reader's own posts are kept. The rumor is kept, so no refetch by id is needed; one no relay serves any more stays, as the spec says. |
| §1 Departures | Leave / authorized Kick opens a span away; posts at writer address during it never stand; owner always a member | rule | implemented | `writers.ts` (`foldWriterDepartures`, `departureCuts`); `concord-members.ts` (`readWriterDepartures`); `writers.test.ts`, `restricted-read.test.ts` | Ported from the library. Spans come from the stored Guestbook under the roster's own Kick (KICK or BAN, strict outrank, `vac`) and snapshot gates; a Join or an authorized snapshot chunk closes one, activity never does; ties at one millisecond follow the coalesce. Absence from the Guestbook is no departure. A Refounding's omission is read through the retired root's cutover (the fresh epoch closes the window), not the snapshot memberlist. |
| §2 | `name` string and `private` boolean required; `deleted`/`voice` booleans; `custom` object; malformed edition "still links the chain and stands as the head, and a reader applies nothing from it" | MUST | divergent | `control.ts:847-863`; fallback `control.ts:329-341,343-355` | A malformed edition is rejected as a candidate, so `pickHead` adopts the next-lower authorized edition (re-applying old content). Non-boolean `private` reads as public (`control.ts:890`). |
| §2 | "A reader cuts a `name` past 64 bytes to the last whole character within 64" | rule | implemented | `control.ts:1014` (`cutUtf8`, `types.ts`); v2: library fold | Item 7: cut, not refused; tests `control.test.ts` ("cuts a name past 64 bytes"), `channel-display.test.ts`. A legacy edition still needs a non-empty name (not a §2 rule). |
| §2 | `"voice": true` reserved → read as `view: "voice"` when `view` absent; editors round-trip | rule | implemented | `channels.ts:99` (`channelView`); `ConcordChannelList.tsx` (voice icon) | Item 7. Grimoire publishes no Channel editions, so round-tripping is n/a. |
| §2 | Protocol fields `topic` (≤1024 B), `position` (rank key), `category` (hex32), `view`; wrong type/form "reads as absent" | rule | implemented | `channels.ts:66-108` (`rankKeyOf`, `channelTopic`, `channelCategoryId`, `channelView`), `channels.ts:238` (`channelDisplayOf`); `concord-adapter.ts` (topic in the header) | Item 7. armada's `custom["armada.order"]`/`["armada.category"]` are read only on a Community carrying no protocol arrangement at all (`usesProtocolArrangement`, `channels.ts:191`), so an old Community keeps its sidebar. Rank-key test pinned to the library's `isRankKey` (`library-differential.test.ts`). |
| §2 | Sort: `position` byte-by-byte, absent after present, then `name` as UTF-8 bytes, then id raw bytes | rule | implemented | `channels.ts:177` (`compareSidebarOrder`), `channels.ts:275` (`sortSidebar`) | Item 7: no `localeCompare`. Local copy (the module is in the eager graph, the library is not); every pair pinned to the library's `compareSidebarOrder` (`library-differential.test.ts`). Divergence, documented: on a Community carrying no protocol arrangement at all, the armada fallback orders by `armada.order` first, then the same bytes and id. |
| §2 | Channel whose `category` names no folded Category renders uncategorized | rule | implemented | `channels.ts:238` (`channelDisplayOf`) | Item 7. Deleted, capped-out and never-folded alike; a sealed Channel this reader can't open (`metadataReadable: false`) is never filed. |
| §2 View | MUST render unknown/unimplemented `view` as `"chat"`; MUST preserve `view` on every published edition | MUST | implemented | `channels.ts:99` (`channelView`) | Item 7: `forum` and `voice` are read and shown as the row's icon; every view opens as chat, which the rule allows for a view a client doesn't implement. No editions published. |
| §2 History | `history: [[epoch, secret hex], …]` ≤128; reader derives each plane's address/conv key, auths as it, pages back across them; malformed entry "names nothing" | rule | missing | `channels.ts:224-340` | Only held roots/keys produce streams; a joiner after a Refounding never sees pre-Refounding public history. |
| §2 History | MANAGE_CHANNELS holder publishes planes while `@everyone` holds READ_MESSAGE_HISTORY | SHOULD | n/a | — | Writer-only. |
| §2 Sealed | Private Channel seals metadata: plaintext exactly `{private:true, epoch:"n", sealed}` (+`deleted`); `name` required inside; ignore other plaintext fields | rule | implemented | `roles-v2.ts` (`materialOf`, library fold); `sealed-channels.test.ts` | v2: held channel keys (current and priors) are handed to the library, which opens a seal only under its own channel epoch. A seal this client can't open lists the channel under its held name (`channels.ts`). Legacy: plain only, per the row below. |
| §2 Sealed | `prev` = hex of edition's `ep` (null on first); mismatch → unreadable (anti-replay); `creator` x-only hex | rule | implemented | `roles-v2.ts` (`materialOf`, library fold); `sealed-channels.test.ts` | Library `openChannelMetadataV2`; a replay under another predecessor is pinned unreadable. |
| §2 Sealed | Deletion re-publishes sealed content verbatim beside `"deleted": true`, exempt from `prev` check; takes only MANAGE_CHANNELS | rule | implemented | `roles-v2.ts` (`toFoldedControl`); `sealed-channels.test.ts` | v2: folded as a tombstone since #476 (deleted heads recovered), pinned here with the key held. |
| §2 Sealed | Re-seal after rekey, rank-staggered backstop; MUST NOT publish sealed edition from unread metadata | MUST | n/a | — | Writer-only. |
| §2 | Legacy Roster keeps private metadata plain | rule | implemented | `control.ts:847-895`; `roles-v2.ts` | Legacy fold reads the plain form only; v2 reads sealed through the library. |
| §2 Creation | Random 32-byte id, first edition under MANAGE_CHANNELS; Private born at epoch 1, key delivered to creator + owner | MUST | implemented | `control.ts:849-853` | Reader gate: MANAGE_CHANNELS + `vac` citation (`control.ts:853`); minting is writer-side. |
| §2 Aimed elsewhere | Edition at `community_id`, `everyone_locator`, `banlist_locator`, or an eid another vsk's authorized edition owns "folds as no Channel, removed from a reader that held it" | rule | missing | `control.ts:847`; `derive.ts:29-49` (no everyone locator) | A ghost Channel at e.g. the banlist coordinate would render. |
| §2 | Reader folds every Channel the plane defines; invite bundle carries at most 256 | rule | implemented | `invite.ts:45,93-98`; `control.ts:847`; test `invite.test.ts:80` | — |
| §2 Deletion | Terminal over the whole authorized chain, any branch; authorized judged on Roster as it stands; later edition cannot revive | rule | implemented | `control.ts:864-895`; `roles-v2.ts`; tests `control.test.ts:190,227`, `sealed-channels.test.ts` | Plain form on legacy; sealed tombstones on v2. |
| §2 Deletion | Drop from display but keep keys (a Roster change can undo it) | rule | implemented | `channels.ts:234-239`; test `channels.test.ts:228,233` | `privateChannels` untouched. |
| §2 Deletion | SHOULD drop Chat Plane store, delete own uploads nothing else uses, delete own wraps from relays, paced | SHOULD | missing | — | Rows stay in `concordRumors`; `concord-expiry.ts` handles NIP-40 only. |
| §2 Convert → Private | Rotation at `n` committing to `(n−1, community_root)` from owner/MANAGE_CHANNELS; reader holding public "takes it as private and keyless", rekey walk looks at sealed epoch | rule | implemented | `concord-rekey-watch.ts` (`keylessConversions`, `watchChannelRekeys`); `concord-adoptions.ts` (`applyAdoption`); `roles-v2.ts`; `channels.ts`; `concord-rekey-watch.test.ts`, `sealed-channels.test.ts` | v2: a sealed edition makes the channel private, so a keyless member stops listing it and stops posting to the root plane. The rekey walk then looks at each keyless sealed Channel's head epoch under every held root and adopts a complete rotation there on authority and its blob alone (CORD-06 §2: a member holding no key "has nothing to check continuity against"): owner, MANAGE_CHANNELS or BAN, unbanned, cited, `prevepoch` one below. The adoption adds the Channel to the Community. A reader holding an earlier private era's key takes the conversion exception: a rotation from the owner or a MANAGE_CHANNELS holder committing to `(prevepoch, root)` for a root it holds extends its chain (`extendsByConversion`). The root is any held one, not checked against the address it came to (the stored rotation keeps none). |
| §2 Convert → Private | Key holder reads root planes only before `public_until`; "what arrives there later stands nowhere" | rule | partial | `channels.ts:297-305` | The private view reads no root plane, so nothing after `public_until` stands; the pre-conversion history is not shown there either. `public_until` is opened (library) but unused. |
| §2 Convert → Private | Legacy Roster: reader keeps Channel public whatever a plain edition says; writer MUST NOT publish | rule | partial | `control.ts:890` | Grimoire honours a plain `private:true` even on legacy; it has no v2/legacy distinction. |
| §2 Convert → Public | `private:false` plain; reader drops key and derives from root; `history` lists private epochs | rule | partial | `channels.ts:267-285` | Switches to root for writes, still reads held private planes; `history` not read. |
| §3 | Chat events wrapped as Stream events signed by `group_key`, sealed to author (encrypted seal) | MUST | implemented | `send.ts:211-225`; `stream.ts:280-370`; `chat.ts:118-121` | Rumor pubkey must equal seal signer (`stream.test.ts:155`). |
| §3 | Load newest-first, paginate backwards, "querying every epoch pubkey they hold", plus `history` planes and every writer address | rule | partial | `concord-channel-sync.ts`; `concord-adapter.ts:1102-1104` | Per-(relay, address) REQ with `until`, read epochs and every writer address the ledger names (CORD-03 §1). `history` planes absent. |
| §3 | Hold a kind 9/1111 "dated more than a few seconds past its own clock until that time"; >1h ahead not held, stays on relays; paging steps past held | rule | implemented | `src/lib/concord/clock.ts`; `chat.ts:431` (`foldTimeline`); `concord-rumor-store.ts:309,516` | Held past +5 s, refused past +1 h, paging skips held (#471); `chat.test.ts`, `concord-rumor-store.test.ts`, `concord-adapter.test.ts`. |
| §3 | Client SHOULD keep its clock by relays' HTTP `Date` | SHOULD | missing | — | — |
| §3 | Each message MUST commit `["channel", id]` + `["epoch", n]`; receiver MUST check strict-equal against decrypting key, drop mismatch | MUST | implemented | `send.ts:189-191`; `stream.ts:401-451`; `chat.ts:122`; tests `stream.test.ts:254,273`, `send.test.ts:121` | Duplicate binding tags refused (`stream.ts:412-427`). |
| §3 | Writer-address rumor commits `["wepoch", "<n>"]`, checked strict-equal; "a reader drops a rumor carrying `wepoch` at the read address", and one carrying it twice or malformed anywhere | MUST | implemented | `src/lib/concord/stream.ts:481` (`checkWriterEpochAbsent`) | Dropped at the read address, twice or malformed first (#471); writer addresses unread. `stream.test.ts` wepoch cases. |
| §3 | Inline quote = kind 9 + `q` (rumor id); threaded reply = kind 1111 with `K/E/P` root + `k/e/p` parent, root inherited verbatim | MUST | implemented | `send.ts:61-82`; `chat.ts:208-218`; `concord-adapter.ts:1519-1548`; tests `send.test.ts:63,78,140` | — |
| §3 | Reactions, edits, deletes target by rumor id, "their `k` tag naming 9 or 1111" | MUST | implemented | `src/lib/concord/send.ts:209-213`; `concord-adapter.ts` (`sendReaction` passes `targetKind`); `chat.ts:492-531` | Plan item 5: `k` on reactions as on deletes (`send.test.ts`). Reads stay lenient and don't require `k`. |
| §3 Titled posts | `subject` MAY mark a titled post; MUST NOT exceed 256 bytes; receiver truncates for display and "MUST NOT drop the message" | MUST | partial | `chat.ts:600-612` (not dropped) | Not dropped, but no Concord-side truncation or title rendering; grimoire never sends `subject`. |
| §3 | Forum view: subject-bearing roots as feed; client without forum support renders as normal message with thread | MUST | partial | `concord-adapter.ts:1546-1548` | Thread off `E` root works; no forum presentation. |
| §3 | Role mention `["role", id]` rendered as `@`+name; at most 16 per message | rule | implemented | `role-mentions.ts` (`roleMentionsOf`, `MAX_ROLE_MENTIONS`); `role-mention-transformer.ts`; `RichText/RoleMention.tsx`; `concord-adapter.ts` | Item 7b: `@name` renders as a mention in the Role's colour, muted when it notifies nobody. Only the first 16 distinct ids count, unresolved ones included. Tests: `role-mentions.test.ts`. Grimoire writes no role mentions. |
| §3 Moderation | MANAGE_MESSAGES *in the Channel*, strictly outranking author, kind 5 with `e`/`k` + `vac`; honored "judged against the Roster as it stands"; undone if later stripped | MUST | partial | `chat.ts:284-300`; `chat.ts:578-596` | Strict outrank + `vac` + re-judged every fold. But `effectivePermissions` (`roles.ts:280-285`) unions roles of every scope, so a MANAGE_MESSAGES role scoped to channel A hides messages in channel B. Grimoire never issues hides. |
| §3 Moderation | Hide is "a reader's courtesy, never an erasure" | rule | implemented | `chat.ts:405-418,578-596` | Rows kept; tombstone surfaced via `removed`. |
| §4 | Category = Control entity vsk 15 at random `category_id`, `{name ≤64 cut, position rank key}`, `deleted` terminal, ≤100 lowest ids, aimed-elsewhere rule, round-trip | rule | partial | `roles-v2.ts:829` (library `foldControl` `state.categories`); `control.ts` (`FoldedControl.categories`) | Item 7: Roles v2 Communities fold Categories through the library (name cut, rank key, tombstone wins, 100 lowest ids). Legacy Communities fold none, so their Channels render uncategorized; folding them waits on item 3 (legacy fold through the library). No round-trip: grimoire writes no Category. |
| §4 | Categories sort as Channels do; uncategorized first; show a Category only while viewer sees ≥1 of its Channels | rule | implemented | `channels.ts:275` (`sortSidebar`), `channels.ts:323` (`groupChannelsByCategory`); `ConcordChannelList.tsx` | Item 7: Category order is the fold's (`position`, name bytes, id); tests `channels.test.ts`, `channel-display.test.ts`. |
| §4 | Deleting a Category unfiles Channels, ACL stays; new public Channel inside syncs | rule | partial | `channels.ts:238`; `channel-display.test.ts` | Item 7: a deleted Category leaves the fold and its Channels render uncategorized. The ACL and sync half is the library's permission fold (v2); not separately tested here. |
| §5 | Key goes to exactly members whose resolved permissions hold VIEW_CHANNEL | rule | n/a | `access-plane.ts` (`readerEntitled`); `concord-read-keys.ts`; `channel-access.ts:62-72` | Roles v2: a delivered read key is taken only by a reader holding VIEW_CHANNEL (and READ_MESSAGE_HISTORY) at the Channel by its own fold, a sealed Channel read as a lower bound (`channelPermissionsOf` `creatorUnknown`). Legacy Communities: entitlement is still a Role scoped to the Channel. Grimoire delivers no key (writer duty). Out of scope by owner decision (11 Dec 2026): delivering keys is admin writing. |
| §5 Delivery | Path 1: Direct Invite bundle carries newly entitled keys | rule | implemented | `src/lib/concord/access-plane.ts:690` (`judgeBundleGrant`), `src/lib/concord/bundle-grants.ts:49` (`entitledBundle`), `src/services/concord-join.ts:496-528` | Plan item 5. Each grant judged before it is kept, by the anchor read's fold on a new join and the stored fold (`foldStoredControl`) on a catch-up: Roles v2 needs the reader entitled (VIEW_CHANNEL + READ_MESSAGE_HISTORY, as for the access plane) and a Direct Invite's sender the owner or an unbanned holder (VIEW_CHANNEL there, or MANAGE_CHANNELS); a link has no deliverer, so only the reader is judged. The Channel must be private and live by the fold, and the epoch a safe integer at most 1024 past the held one and not below the sealed edition's. A fold that can't judge (no genesis metadata, or a Roles v2 fold that threw and fell back to legacy) refuses every private grant; a catch-up on such a stored fold is deferred. On a legacy Roster (no per-Channel permissions; the CLI 0.4.0's Communities) only a banned sender or a public/deleted Channel is refused. Guestbook departures are not read at accept time. Refused grants are dropped, the join stands, and the UI says how many (`access-plane-read.test.ts`, `bundle-grants.test.ts` on a Roles v2 fold, `concord-join.test.ts`, `cli-interop.test.ts`). |
| §5 Delivery | Path 2: access plane `group_key("concord/channel-access", root, channel_id, root_epoch)`, kind 3303 `["delivery","access"]`, one blob per recipient | rule | implemented | `derive.ts` (`accessGroupKey`); `access-plane.ts`; `concord-writer-keys.ts`; `concord-read-keys.ts` | The plane is derived (spec vector A.6 pinned) and read for every delivery form: writer, certifier, read key (Channel scope) and read-only history, each located by `recipient-pseudonym` under the deliverer's key. Grimoire delivers nothing (writer duty). |
| §5 Delivery | Adopt only if own fold says entitled, deliverer "holds the key's Channel and hasn't banned", epoch ≤1024 past held; "a delivery is never a rotation" | rule | implemented | `access-plane.ts` (`judgeReadDelivery`, `readDelivererCanServe`, `readEpochAdmissible`, `parseReadDelivery`); `concord-read-keys.ts`; `concord-rekey-watch.ts:570-585`; `access-plane-read.test.ts`, `concord-read-keys.test.ts` | A read key is taken only by a reader its fold entitles (VIEW_CHANNEL with READ_MESSAGE_HISTORY), from the owner or an unbanned present member holding VIEW_CHANNEL there or MANAGE_CHANNELS (checked before the decrypt), at an epoch above the held one, ≤1024 past it, ≤1 past what the walk reached (held or sealed edition's epoch), not below the sealed edition's, above any cut. A delivery is never read as a rotation: one carrying `prevepoch`, `prevcommit`, `chunk` or `sever` is refused outright, and nothing it omits removes anyone. Readings 13–18 above. |
| §5 Read Message History | Read-only blobs `["delivery","history"]`, history scope, 104-byte form, only from an entitled deliverer; without the bit history starts at access | rule | implemented | `access-plane.ts` (`parseHistoryDelivery`, `decodeHistoryBlob`, `judgeHistoryDelivery`); `concord-read-keys.ts` (`storeHistory`); `concord-adoptions.ts` (`applyAdoption`); `channels.ts` (`historyStreamsOf`); `access-plane-history.test.ts`, `concord-history-keys.test.ts` | Reader side: an earlier epoch's address and conversation key, from a deliverer the fold lets hold the Channel, for a reader holding READ_MESSAGE_HISTORY and the Channel's key, below its epoch; kept and read as a stream with no secret, never AUTHed as, never a write coordinate. A reader without the bit looks for none (and takes no delivered key, row above). Readings 19–22. |
| §5 Revocation | Loser of VIEW_CHANNEL cut by rekey; MUST NOT publish a change you can't key; outranking backstop rotates | MUST | implemented | `concord-rekey-watch.ts:654-672`; `concord-adoptions.ts:220-229`; tests `concord-adoptions.test.ts:302,311`, `rekey-watch.test.ts:547` | Reader-side cut; exclusion only honoured from a rotator who strictly outranks the member (CORD-06). Writer duties n/a. |

## CORD-04 Roles, §1–§5

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| §1 | Edition carries `entity`, `version` "starting at 1, only ever climbs", `prev`, `content` | MUST | implemented | `src/lib/concord/edition.ts:149-212` | Parsed from `vsk`/`eid`/`ev`/`ep` tags |
| §1 | Kind 3308 rumor with "plaintext seal (kind 20014)" | MUST | implemented | `edition.ts:150,161-166`; `src/services/concord-rumor-store.ts:277-281` | Encrypted-seal edition refused at parse and at ingest |
| §1 | `vac` is "a sync floor, not the verdict"; rank resolved "against its current refuse-downgrade roster" | MUST | implemented | `src/lib/concord/control.ts:341-378,798-799` | Gates always read the current folded roster |
| §1 | Writer emits tags "in the order shown: vsk, eid, ev, ep, vac, eh, eb, and no others" | MUST | n/a | `edition.ts:92-98` | Builder emits spec order minus eh/eb; never called in production |
| §1 | Reader "refuses an edition carrying any of the seven twice" | MUST | partial | `edition.ts:168-178` | Checks 5 of 7; duplicate `eh`/`eb` not refused |
| §1 | Refuse `eh "2"` with no `eb`; refuse "any other eh"; `eb` without `eh` reads unmarked | MUST | partial | `src/lib/concord/roles-v2.ts` | v2: the library's parser enforces it; the legacy fold never reads `eh`/`eb` (no legacy edition carries them) |
| §1 | `ev` "canonical decimal (digits only, no leading zero)" | MUST | implemented | `edition.ts:43-48,186-188` | Regex `^(0|[1-9][0-9]*)$` |
| §1 | `"0"` "parses but never anchors a chain" | MUST | partial | `src/lib/concord/version.ts:135-136`; `control.ts:268-274` | Not anchored, but with no floor the walk starts at v0 and `headCandidates` still pushes it first |
| §1 | Ids/hashes "written in lowercase hex and read in either case" | MUST | implemented | `edition.ts:34,137-140`; `derive.ts:65-70` | — |
| §1 | `vac` with <4 values, non-64-hex id/hash or non-canonical version "reads as absent" | MUST | implemented | `edition.ts:66-79` | — |
| §1 | Edition hash = sha256 over `len64(label)‖label‖eid‖ver_be‖prev-flag‖prev‖len64(content)‖content`, label `vector-community/v1/edition` | MUST | implemented | `version.ts:23,38-73` | Reproduces spec vector `3c1d4111…` (now pinned in `version.test.ts`) |
| §1 | `content` "hashed as the exact bytes on the wire, never re-serialized" | MUST | implemented | `edition.ts:192-197` | `TextEncoder().encode(opened.content)` |
| §1 | Role/Grant/Banlist edition whose content doesn't parse "is never a head and links nothing" | MUST | partial | `control.ts:744-780,226-300` | Filtered from candidates, but `headCandidates` chain-walks the unfiltered list so the next edition still links through it |
| §1 | Metadata/Channel edition breaking its form "still links and stands as the head, and applies nothing" | MUST | divergent | `control.ts:805-833,848-865` | Malformed edition fails the gate and is skipped; an older version becomes head instead |
| §1 | Coordinates table: Role=`role_id`, Grant/Banlist/Pins/Registry derived | MUST | implemented | `derive.ts:534-567`; `control.ts:751-754,769-779,900,954,999` | — |
| §1 | Coordinates for @everyone, ACL, Tenure, Channel sync, Writers ledger, Category | MUST | partial | `src/lib/concord/roles-v2.ts` | v2: the library folds all six; grimoire consumes `@everyone`, the Writers ledger, and (item 7) Categories — ACL, sync and Tenure results are not consumed yet |
| §1 | Fold "taking the highest version whose chain is intact", "refuse to downgrade" | MUST | implemented | `version.ts:113-161`; `control.ts:257-274,283-291` | — |
| §1 | Intact walk goes "through editions the Roster refuses, which still link" | MUST | implemented | `control.ts:226-300` | Chain walk precedes gating |
| §1 | Same-version tiebreak "authority first, then the lower rumor id, never the author-settable timestamp" | MUST | partial | `control.ts:469-483` (roles/grants); `version.ts:124`, `control.ts:294-297` (others) | Authority-first for Roles/Grants and, since the held-Banlist fix, the Banlist (`foldBanlist`); metadata/channel/pins use id alone |
| §1 | "An edition whose signer isn't authorized is dropped" | MUST | implemented | `control.ts:303-314,504-520,560-577` | — |
| §1 | Marked editions: `SHA-256(signing_bytes ‖ "concord/edition-signer" ‖ signer)`; refuse `eb` bound to another Community | MUST | implemented | `src/lib/concord/roles-v2.ts` | v2 fold; marked vector `462cc81a…` pinned in `roles-v2.test.ts`; a v2 citation resolves against the marked head hash |
| §1 | Refuse "an unmarked edition of a kind no older client wrote (vsk 13 to 18)" | MUST | implemented | `src/lib/concord/roles-v2.ts` | v2 fold refuses it (`roles-v2.test.ts`); the legacy fold never folds vsk 13–18 |
| §1 | Settled edition withheld: client "never judges past" it, "refetches" | MUST | partial | `control.ts:257-291`; `src/services/concord-state.ts:74-77,157-164,236-241` | Floor is session-only; `incomplete` re-arms a full sweep |
| §1 | While withheld "only the owner's rival qualifies" for Role/Grant | MUST | partial | `src/lib/concord/roles-v2.ts` | v2: library continuity (`previous`), session-only; legacy fold unchanged |
| §1 | Refusing to downgrade: when Roster refuses the settled edition, fall back to predecessor "only on evidence a relay can't shape", else "stays the client's head, kept rather than dropped" | MUST | divergent | `control.ts:287`; `concord-state.ts:53-62` | Refused settled head yields *nothing*; below-floor predecessors excluded; entity silently drops out |
| §1 | Ban "takes its target's editions out of the chain, except those a Tenure lists" | MUST | partial | `control.ts:659-685` | Two-pass exclusion implemented; no Tenure exception (see §4) |
| §1 | "A Grant to a banned member is settled as absent outright" | MUST | partial | `src/lib/concord/roles-v2.ts` | v2: mapped Roster drops a banned member's Grant; legacy unchanged |
| §1 | Refounding: "fresh joiner" accepts highest authority-verified head; "tracking client" fails closed on dangling `prev` | MUST | implemented | `version.ts:169-191`; `control.ts:236-274`; `concord-state.ts:133-143` | Snapshot arm + floor |
| §2 | Role (vsk 13) fields: `rank`, `permissions` string, `color`, `display`, `mentionable`, `deleted` | MUST | implemented | `src/lib/concord/roles-v2.ts` | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §2 | "`deleted: true` makes an edition a deletion"; terminal, frees slot | MUST | implemented | `src/lib/concord/roles-v2.ts` | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §2 | @everyone entity: `permissions` required, `legacy` optional, "can't be deleted", no rank | MUST | implemented | `roles-v2.ts`; `src/lib/concord/roles.ts` (`everyone`) | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §2 | Grant: `member` required, `role_ids` reads `[]` when absent, optional `control_wrap` string | MUST | implemented | `roles.ts:224-249` | — |
| §2 | "A field of the wrong type … makes the content unparseable" | MUST | partial | `roles.ts:230-240` | Non-string `role_ids` entries and non-string `control_wrap` are dropped, not refused |
| §2 | Role name ≤64 bytes: writer refuses, "a reader cuts one past the cap" | MUST | divergent | `roles.ts:167-169` | Reader refuses (returns undefined) instead of truncating |
| §2 | Member holds ≤64 Roles; reader "judges only the first 64 entries of role_ids, in array order" | MUST | implemented | `roles.ts:73,230-234` | — |
| §2 | ≤100 live Roles: "the 100 lowest role_ids among the Roles not deleted", after authority | MUST | implemented | `control.ts:600-607` | No deletion concept, so "not deleted" is moot |
| §2 | Role `role_id` "MUST equal its eid" | MUST | implemented | `control.ts:751-754` | — |
| §2 | Grant coordinate must be `grant_locator(community_id, member)` | MUST | implemented | `control.ts:769-779` | — |
| §2 | Every id "32 bytes in hex, written lowercase and read in either case" | MUST | partial | `roles.ts:144,175,227,242` vs `:230-234` | `role_id`/`member` validated+lowercased; `role_ids` entries neither hex-checked nor lowercased, so uppercase ids never resolve |
| §2 | Roles "MAY carry fields this revision doesn't define … MUST round-trip" | MUST | n/a | — | Writer-only; reader drops unknowns (never writes back) |
| §2 | Roster "owner-rooted … an entry that doesn't trace to the owner is not authority" | MUST | implemented | `control.ts:403-609` | Fixpoint from owner |
| §2 | Legacy vsk-1 Role "requires role_id, name, position, permissions and scope"; "none may claim position 0" | MUST | partial | `roles.ts:141-186` | `position≥1` enforced; `name` and `scope` optional (default `""`/server) |
| §2 | Legacy Admin id `sha256("vector/v2/role/admin/" ‖ community_id hex)` | MUST | n/a | — | Minting is writer-side; no reader obligation |
| §2 | Community "on Roles v2 when its owner publishes @everyone"; "once a client settles on @everyone it stays moved" | MUST | implemented | `src/lib/concord/roles-v2.ts` | Owner-rooted activation, forged `@everyone` ignored, tracking reader stays moved (`roles-v2.test.ts`) |
| §2 | After activation "clients fold Roles from vsk 13 alone, vsk 1 … stands for nothing" | MUST | implemented | `src/lib/concord/roles-v2.ts` | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §2 | Grants "keep their coordinate while their role_ids resolve against vsk 13" | MUST | implemented | `src/lib/concord/roles-v2.ts` | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §2 | Migration carries Roles as "the next version of the Role's own chain" | SHOULD | n/a | — | Writer-side; reader groups by `(vsk,eid)` so the continuation is invisible |
| §2 | Flag day: non-implementing client "drops every action taken under authority it can't see, a Refounding included" | — | implemented | `roles-v2.ts`; `src/services/concord-rekey-watch.ts` | A v2 admin's Refounding is adopted (`concord-rekey-watch.test.ts`) |
| §2 | Legacy list: switching edition lists ≤256 channels; "unmarked Channel edition counts only for a listed Channel" | MUST | implemented | `src/lib/concord/roles-v2.ts` | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §3 | Permission bits table, "frozen" | MUST | implemented | `roles.ts:19-32` | Bits 0–6,8,9,11 named; 13–29 (channel perms, nicknames) absent as constants, though BigInt union preserves them Re-audit d9cc3c5: bits 0–29 named at `roles.ts:19-49`. |
| §3 | Effective permissions = "union of @everyone and their Roles' bits" | MUST | implemented | `src/lib/concord/roles.ts` (`effectivePermissions`) | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §3 | @everyone switching defaults (VIEW_CHANNEL…CHANGE_NICKNAME) | MUST | n/a | — | Writer-side: a reader honors whatever the switching edition carries |
| §3 | "There is no all-powerful bit" | MUST | implemented | `roles.ts:39-49` | — |
| §3 | `permissions` decimal string; reader accepts string "ASCII digits only, leading zeros allowed, at most 2^64−1" or JSON integer | MUST | partial | `roles.ts:148-157` | No 2^64−1 ceiling; a finite float/negative number is truncated into a (possibly negative) BigInt |
| §3 | Bits "judged over all 64, reserved and retired ones included" | MUST | implemented | `roles.ts:76-78,281-286` | BigInt arithmetic |
| §3 | `rank` is a rank key "1 to 32 bytes over 0-9A-Za-z … never ending in 0", lower is higher | MUST | implemented | `src/lib/concord/roles-v2.ts` | Rank keys map to dense positions (order and equality preserved); tested |
| §3 | Owner outranks every Role; "roleless member is effectively last"; rank = "lowest rank among their Roles" | MUST | implemented | `roles.ts:346-352,385-415` | — |
| §3 | Peers "neither acts on the other"; display tie "by the lower role_id" | MUST | implemented | `roles.ts:112-114,385-394` | — |
| §3 | Rank move re-signs affected Grants; "a client refuses the move when its user couldn't" | MUST | n/a | — | Writer-side |
| §3 | Hard rule: "required bit **and** strictly outrank its target"; "no edition may claim a rank at or above its own signer" | MUST | implemented | `roles.ts:418-454`; `control.ts:504-512` | — |
| §3 | Role edition judged "above both the rank it claims and the rank it replaces" | MUST | implemented | `control.ts:504-520` | — |
| §3 | Grant judged "above every Role it hands out and above its member as the previous Grant left them" | MUST | implemented | `control.ts:560-577` | — |
| §3 | "A Grant naming a Role that resolves to nothing still stands, handing out the rest" | MUST | implemented | `src/lib/concord/roles-v2.ts`; `control.ts:570-615` | Legacy `allKnown` gate removed (#467); `control.test.ts` "still stands, handing out the rest"; v2 in `roles-v2.test.ts`. |
| §3 | Fork siblings "judged together, at the strictest rank claimed or replaced by any of them" | MUST | partial | `src/lib/concord/roles-v2.ts` | v2: library fold; legacy missing |
| §3 | Each version acts on what the newest admitted version below it left, "replayed from the oldest version a reader holds" | MUST | partial | `control.ts:316-339,499-519,555-575` | Ascending `standing` replay implemented, but below-floor versions are pre-filtered (`:287`) |
| §3 | "A Role carries only bits its signer holds"; owner exempt | MUST | implemented | `src/lib/concord/roles-v2.ts`; `control.ts:520-550` (`permissionsAbove`) | Legacy half: bits judged through Roles above touched rank (#467); `control.test.ts` "refuses a Role carrying a bit its signer lacks". |
| §3 | Grant "never to the signer themselves or to the owner, but for the owner's own" | MUST | partial | `control.ts:453-461` (self) | Self-grant dropped; non-owner Grant naming the owner not refused (harmless: owner rank never read from Roles) |
| §3 | Owner's Roles "for display alone"; owner "outranks every Role all the same" | MUST | implemented | `roles.ts:374-394`; `src/services/concord-members.ts:193` | Owner always admin |
| §3 | Staff = six bits (MANAGE_ROLES, MANAGE_CHANNELS, MANAGE_METADATA, BAN, CREATE_INVITE, PIN_MESSAGES) + owner | MUST | implemented | `roles.ts:62-68,336-343` | — |
| §3 | Staff "judged on effective permissions, @everyone included" | MUST | implemented | `src/lib/concord/roles.ts` (`isStaff`) | v2: `@applesauce/concord` fold via `roles-v2.ts`, tested in `roles-v2.test.ts` |
| §3 | `control_wrap`: NIP-44 pairwise, plaintext padded base64 of `epoch_be[8]‖control_root[32]`; recipient tries served editions newest-first, checks epoch and `control_pk` | MUST | n/a | `roles.ts:201-213`; `src/lib/concord/types.ts:191-202`; `control-address.ts:54-66` | Round-tripped only; `controlRoot` comes solely from the Community List, so a staffer promoted via Grant can't NIP-42 the plane here Out of scope by owner decision (11 Dec 2026): grimoire writes no `control_wrap`. |
| §3 | "a wrap empty or longer than 1024 characters is ignored" | MUST | implemented | `roles.ts:222,235-240` | — |
| §4 | Banlist "honored only if its signer holds BAN" | MUST | implemented | `control.ts` (`holdsBan` in `foldBanlist`) | Judged on the Roster settled without what the held list's members signed. |
| §4 | Content "isn't an array of strings is no Banlist edition … never reads as an empty list" | MUST | implemented | `src/lib/concord/control.ts` (`foldBanlist`) | Non-string element makes it no edition, never a head and linking nothing; predecessor stands (#467); `control.test.ts` "reads a content that isn't an array of strings". |
| §4 | "Each entry stands only if its signer may ban that member, strictly outranking them" | MUST | implemented | `src/lib/concord/control.ts:1028-1040` (`standingEntries`) | Per-entry `outranksMember`, also for `bannedAt` (#467); `control.test.ts` "stands each entry only if its signer strictly outranks". |
| §4 | Reader "keeps the first 500 entries that stand" | MUST | implemented | `src/lib/concord/control.ts:1036`; `types.ts:37` (`MAX_BANLIST_ENTRIES`) | Cap counts standing entries only (#467); `control.test.ts` "keeps the first 500 entries that STAND". |
| §4 | "a member already on the held Banlist heads it only on a sealed standing" | MUST | implemented | `src/lib/concord/control.ts` (`foldBanlist`) | Legacy: no sealed standing exists, so never. The Banlist is replayed oldest version first, from below the floor; each edition is judged on the list the newest admitted version beneath it left and on the floorless Roster without what that list's members signed; siblings seat by authority; the head is the highest admitted version (no `prev` walk, see the outcome). `control.test.ts` ("a member already on the held Banlist", "the Banlist is folded as a chain"); `banlist-fold-property.test.ts`; `legacy-fold-differential.test.ts`. v2: the library's walk. See [Plan item 3 outcome](#plan-item-3-outcome) for the outcome changes. |
| §4 | "drops **every** event a banned npub publishes" — chat, Guestbook, Control | MUST | implemented | `control.ts:669-685`; `concord-members.ts:73,94-99`; `concord-rekey-watch.ts:357,581` | — |
| §4 | Ban "does not reach back into the decisions they made" — Tenure-sealed Channels, Roles, Grants, bans "outlive that moderator's ban" | MUST | divergent | `control.ts:674-680` | Pass 2 excludes *all* editions by the banned npub: banning a former admin erases every Channel/Role/Grant they authored |
| §4 | Banned moderator's Kicks "count as members again" | MUST | implemented | `concord-members.ts:55-73` | Via `canActOnMember` against post-ban roster + `banned` option |
| §4 | Coordinate `banlist_locator(community_id)`, vsk 4, list replaced entire | MUST | implemented | `derive.ts:554-557`; `control.ts:900-901` | — |
| §4 | Writer "refuses an edit that would not fit"; bulk-ban, rate-limit, re-heal | SHOULD | n/a | — | Writer-only |
| §5 | 1. "Verifies the seal, learning the actor's real npub" | MUST | implemented | `src/lib/concord/stream.ts:328,346,365` | Seal sig verified; rumor pubkey must equal seal pubkey |
| §5 | 2–3. Fold Roster; actor "holds the action's required bit **and** strictly outranks its target, traced to the owner" | MUST | implemented | `control.ts:403-609`; `roles.ts:437-454`; `concord-members.ts:62-68` | — |
| §5 | Write gate "plays no part"; "honored or dropped on its actor alone" | MUST | implemented | `control.ts` (all gates use `p.author`); `stream.ts:298-306` | Restricted wrap sig verified only as spam gate |
| §5 | Non-owner Metadata, Channel, Pin List, Banlist edition "MUST cite, and an uncited one is never the head" | MUST | implemented | `control.ts:811,854,905,976` | — |
| §5 | Non-owner Category and Writers ledger edition MUST cite | MUST | missing | — | Entities not folded |
| §5 | Strip Grant (no resolving Role) "MUST cite" | MUST | implemented | `src/lib/concord/control.ts:605-609` | Note only: strip requires `citedOk`, others rank-or-cited (#467); `control.test.ts` "a strip — role_ids resolving to no Role — MUST cite". |
| §5 | "Any other Role, @everyone, Grant or Tenure edition MAY omit vac and is then judged on rank alone" | MUST | implemented | `src/lib/concord/roles-v2.ts`; `control.ts:452-455` (`rankedOrCited`) | Legacy uncited Role/Grant seated on rank (#467); `control.test.ts` "seats an UNCITED Role/Grant"; Tenure unfolded (§9). |
| §5 | Overwrite and sync editions "judged without reading vac at all" | MUST | n/a | — | §8 entities, not folded |
| §5 | Citation "first value MUST be grant_locator(community_id, signer)" | MUST | implemented | `control.ts:364-365` | — |
| §5 | Block-until-synced: not honored "until it has synced that Grant to at least the cited version" | MUST | implemented | `control.ts:366-377` | — |
| §5 | Exact cited version "requires the hash to match"; mismatch "parks exactly like an unsynced one" | MUST | implemented | `control.ts:372-374` | — |
| §5 | Head "past the cited version takes the citation as satisfied without the hash" | MUST | implemented | `control.ts:369` | — |
| §5 | "An edition a Tenure lists stands without its citation" | MUST | missing | — | No Tenure |
| §5 | "Reads never block, only enforcement does"; clients "bound their re-fetching" | SHOULD | partial | `concord-state.ts:196-209,236-241` | Stored state paints immediately; `incomplete` re-reads the whole plane every sweep with no bound |

## CORD-04 Roles, §6–§10

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| §6 | Role Removal: strip revokes authority; "pending `vac` citations die with the revoked Grant" | MUST | implemented | `src/lib/concord/control.ts:353-366` (`citationSatisfied`) | Citation resolved against settled heads |
| §6 | Cooperative Kick: authorized KICK marks target departed; "a compliant client tears the Community down locally" | SHOULD | partial | `src/lib/concord/guestbook.ts:185-197`; `src/services/concord-members.ts:59` (`selfKicked`), `src/hooks/useConcord.ts:362` (`useSelfKicked`) | Plan item 6: an honoured Kick naming the reader shows a banner offering "Leave community" (the same leave). Teardown waits for the member's confirmation rather than running on its own: conservative, since it writes to every device's List. |
| §6 | Cryptographic Removal: Ban + Refounding / private rekey | rule | n/a | `src/lib/concord/rekey.ts` | CORD-06 rows |
| §6 | Composition: "Kick is Role Removal then the directive"; Ban = Banlist, strip, Refounding | MUST | n/a | — | Grimoire publishes no Kick/Ban |
| §6 | "a Kick from a holder of neither KICK nor BAN is dropped" | MUST | implemented | `src/services/concord-members.ts:77-93` | KICK or BAN accepted, both need strict outrank (#465); `concord-members.test.ts` drops a MANAGE_MESSAGES holder's kick. |
| §6 | "a Ban from a non-BAN holder is dropped" | MUST | implemented | `src/lib/concord/control.ts:902-912` | `isAuthorized(BAN)` + `vac` |
| §6 | Reduction writes Tenure in same action; refuse if "hasn't folded every Control head" | MUST | n/a | — | No Control writes |
| §6 | Lift writes "a Kick dated at the Ban (`created_at` of newest Banlist edition naming the member, `ms` `"0"`)" | MUST | n/a | — | Writer-side; reader side next rows |
| §6 | Post-lift: pre-ban Join must not count; "A Join after the Ban outranks the Kick" | MUST | partial | `src/lib/concord/control.ts:920-940` (`bannedAt`); `src/lib/concord/guestbook.ts:335-349` | Reader-side heuristic reaches the same roster; not via the lift-Kick |
| §6 | "A Kick from a `BAN` holder is honored as one from a `KICK` holder is" (7c64a24) | MUST | implemented | `src/services/concord-members.ts:77-93` | Lift-Kick from a BAN-only lifter now lands (#465); `concord-members.test.ts` "honors a kick from a BAN holder". |
| §7 | Pinning "gated by `PIN_MESSAGES`" and "authorized like any edition (§5, `vac` included)" | MUST | implemented | `src/lib/concord/control.ts:961-979` | `isAuthorizedIn` (legacy channel-scoped roles) + `citationOk` |
| §7 | One Pin List per Channel, vsk 11 at `pins_locator(community_id, channel_id)`; foreign coordinate ignored | MUST | implemented | `src/lib/concord/derive.ts:543-550`; `control.ts:948-963` | |
| §7 | Replaced entire; unpin is next edition; "no deletion event"; re-heal on collision | MUST | implemented | `control.ts:964-978` (`pickHead`) | Re-heal is writer-only |
| §7 | Writer "MUST NOT build an edition from a list it could not read"; "withhold the write, not the render" | MUST | implemented | `src/hooks/useConcordPins.ts:42,54`; `src/components/ConcordPinsBar.tsx:36-45` | Render side: unavailable ≠ empty is kept apart; writer side n/a |
| §7 | Two self-describing forms; "A reader accepts either form regardless of its metadata fold" | MUST | implemented | `src/lib/concord/pins.ts:158` (library `describePinList`) | Sealed `epoch` must be a canonical u64 decimal since plan item 2. |
| §7 | Writer MUST use form matching folded type; private→public "MUST NOT be mechanically re-formed" | MUST | n/a | — | Writer-only |
| §7 | After rekey / Banlist collateral, holders MAY/SHOULD republish list | SHOULD | n/a | — | Writer-only |
| §7 | `keys` "76 bytes lowercase hex, read in lowercase only" | MUST | implemented | `src/lib/concord/pins.ts:107` (library `verifyPinEntry`) | Plan item 2: uppercase refused (`pins-strict.test.ts`). |
| §7 | Step 1: `seal.kind == 20013`, verify signature; seal pubkey is proven author | MUST | implemented | `pins.ts:107` (library `verifyPinEntry`) | Library re-verifies per read (≤ 25 per list) |
| §7 | Step 2: parse NIP-44 v2 payload, "checks its MAC with `hmac_key`" | MUST | implemented | `pins.ts:107` (library `verifyPinEntry`) | Constant-time compare |
| §7 | Step 3: decrypt with chacha key/nonce, unpad, parse rumor | MUST | implemented | `pins.ts:107` (library `verifyPinEntry`) | |
| §7 | Step 4: rumor pubkey equals seal's; kind `9` or `1111`; `["channel", id]` "strict-equal to this list's Channel, absence failing" | MUST | implemented | `pins.ts:107` | Strict-equal since plan item 2 (library `verifyPinEntry`; `pins-strict.test.ts`) |
| §7 | Step 5: "Recomputes the rumor's id… an embedded `id` is never trusted"; identity for dedupe | MUST | implemented | `pins.ts:107` (library `verifyPinEntry`) | |
| §7 | Any failure → entry dropped, edition folds normally; misshapen entry "dropped alone" | MUST | implemented | `pins.ts:244-247,361-373` | |
| §7 | `wrap` "MUST treat it as untrusted"; jump-to-context only for members able to derive epoch; "fresh joiner… hides the affordance" | MUST / SHOULD | partial | `pins.ts:257` (unused); `src/components/ConcordViewer.tsx:376-379`; `ConcordPinsBar.tsx:106-111` | Jump by rumorId from local store (safe); affordance always shown |
| §7 | "A client that can apply an Edit locally MUST do so" | MUST | implemented | `src/lib/concord/pins.ts` (`amendPins`); `concord-rumor-store.ts` (`readPinAmendments`); `useConcordPins.ts`; `pins-amend.test.ts` | The author's newest Edit this client holds on the Chat plane (by `ms`, lower id on a tie) replaces the pin's text when newer than its proof; re-read whenever the channel's store rings |
| §7 | Curator SHOULD republish with `edit` bundle; MUST NOT republish text in another form | SHOULD/MUST | n/a | — | Writer-only |
| §7 | "A client holding an Edit newer than the entry's proof MUST mark the pin as edited" | MUST | implemented | `pins.ts` (`amendPins`); `ConcordPinsBar.tsx` | Marked `edited` (local), the tooltip saying it was edited after pinning; a bundle's Edit counts at its whole second, so only a strictly newer local Edit replaces it |
| §7 | `edit` bundle: same 5 steps, kind `3302`; "proven author MUST equal the original's"; `e` MUST name recomputed id | MUST | implemented | `pins.ts:107` (library `verifyPinEntry`) | |
| §7 | At most ONE bundle, newest; SHOULD offer refresh only when holding newer | SHOULD | n/a | `pins.ts:93` | Reader reads one |
| §7 | Limits "25 entries" and "32,768 bytes of `content`" | MUST | implemented | `pins.ts:78-79` | |
| §7 | Violating edition "NOT refused from the fold"; "every reader MUST treat its content as an empty list" | MUST | implemented | `pins.ts:306-308,331,351`; `control.ts:964` | Byte cap on exact carried bytes |
| §7 | SHOULD surface remaining budget instead of bare count | SHOULD | n/a | — | No pin composer |
| §7 | SHOULD bound backlog; "SHOULD cache entry verification by entry identity" | SHOULD | partial | `pins.ts:186`, `src/lib/concord/verify-cache.ts`; `useConcordPins.ts:39` | Sig cached; MAC+decrypt redone per content change |
| §7 | Self-delete (kind 5, `e` = recomputed id, pubkey = proven author): "reader holding the delete MUST hide the entry immediately" | MUST | implemented | `pins.ts` (`amendPins`); `readPinAmendments`; `pins-amend.test.ts` | Hidden on the next read, and the hook re-reads when the delete lands in the store; honored past a dissolution (CORD-02 §9) |
| §7 | PIN_MESSAGES holders MUST ensure head drops entry; staggered omission edition | MUST | n/a | — | Writer-only |
| §7 | "moderation suppression SHOULD extend to the pin entry" | SHOULD | implemented | `pins.ts` (`amendPins`); `useConcordPins.ts` | A banned author's pin and one an authorized moderator deleted (`chatModerationOf().canDelete`, `vac` included) are hidden |
| §8 | Overwrite entity vsk 14 at `acl_locator(community_id, scope, kind, target)`; `scope/target/allow/deny` | MUST | implemented | `roles-v2.ts` (library fold) | v2: folded by `@applesauce/concord`; resolved per Channel (`channel-permissions.test.ts`) |
| §8 | Reader ignores overwrite missing fields, wrong coordinate, non-standing Role, banned member, owner; keeps settled when unserved | MUST | implemented | `roles-v2.ts` (library fold) | v2: library's `parseChannelOverwrite` and fold; not re-tested here |
| §8 | Sync entity vsk 17 at `sync_locator`; bad `sync` reads as absent | MUST | implemented | `roles-v2.ts` (library fold) | v2: library fold |
| §8 | Mask `134209568`; "reader clears every other bit… before judging"; writer MUST NOT set | MUST | implemented | `roles-v2.ts` (library fold) | v2: library masks at parse (`CHANNEL_OVERWRITE_MASK`) |
| §8 | Resolution algorithm (S → @everyone → private −VIEW → roles → creator → member → ∅) | MUST | implemented | `src/lib/concord/chat.ts` (`chatModerationOf`); `roles-v2.ts` (`channelPermissionsOf`) | v2: library `communityChannelPermissions`; tested (`channel-permissions.test.ts`); legacy n/a |
| §8 | "Private Channel is closed to `@everyone`"; opens to "nobody but the owner and its creator until let in" | MUST | divergent | `src/lib/concord/channel-access.ts:62-72`; `concord-members.ts:178-191` | Audience = channel-scoped Role holders + observed key holders |
| §8 | Sealed metadata `creator` let in while holding `MANAGE_CHANNELS` | MUST | implemented | `roles-v2.ts` (`channelPermissionsOf`, `materialOf`) | v2: judged once the seal is opened with a held key; an unopened seal judges nothing (`sealed-channels.test.ts`). |
| §8 | Reader takes key "from a deliverer its fold entitles or one holding `MANAGE_CHANNELS`" | MUST | implemented | `src/services/concord-rekey-watch.ts:573-585`; `src/lib/concord/access-plane.ts` (`readDelivererCanServe`, `judgeBundleGrant`) | Rekeys, access-plane deliveries and, since plan item 5, invite bundles (CORD-03 §5 rows; legacy Roster caveat there). |
| §8 | Sync semantics: category overwrites win; signer must write every touched overwrite; banned signer refused unless Tenure | MUST | implemented | — | Re-audit d9cc3c5: v2 only; the library fold judges sync, consumed at `roles-v2.ts:389`. Legacy has no vsk 17. |
| §8 | Who may edit: `MANAGE_ROLES` by downward support above target; nobody writes one for owner | MUST | implemented | — | Re-audit d9cc3c5: v2 only; library `authorizeChannelOverwrite` inside `foldControl`, consumed at `roles-v2.ts:390`. |
| §8 | VIEW_CHANNEL/CONNECT: private "key possession"; public "an honest client hides it" | MUST | partial | `src/lib/concord/channels.ts:218-330` | Private = key held (ok); no public-channel hide |
| §8 | READ_MESSAGE_HISTORY: "earlier epochs' read keys handed over at delivery" | rule | implemented | `types.ts:123-135` (priors) | Key-possession only; no history deliveries Re-audit d9cc3c5: #499 history deliveries (`access-plane.ts:736,824`). |
| §8 | Open channel: reader "collapses, never drops, a post whose author lacks SEND_MESSAGES" | MUST | implemented | `src/lib/concord/chat.ts` (`chatModerationOf`); `roles-v2.ts` (`channelPermissionsOf`); `ChatViewer.tsx` | v2: collapsed row with Show (`channel-permissions.test.ts`) |
| §8 | SPEAK/VIDEO/PRIORITY_SPEAKER "enforced by every receiver in the call" | MUST | implemented | `src/lib/concord/call-moderation.ts:228-264`; `src/services/call-room.ts:211-250` | v2: Channel-resolved bits (`channelPermissionsOf`); legacy: unknown, never a deny (plan item 9) |
| §8 | MANAGE_MESSAGES: "reader judging a moderation hide… in that Channel" | MUST | partial | `chat.ts:287-296` | Judged server-wide (`canActOnMember` + `vac`), no overwrites |
| §8 | "reader doesn't count, show or list a reaction whose author lacks ADD_REACTIONS"; ignored, never deleted (06c8c3e) | MUST | implemented | `src/lib/concord/chat.ts` (`chatModerationOf`); `roles-v2.ts` (`channelPermissionsOf`) | v2: not tallied (`channel-permissions.test.ts`) |
| §8 | SEND_IN_THREADS/ATTACH_FILES/SEND/REACT: "honest client doesn't offer what its user lacks" | MUST | partial | `src/lib/chat/adapters/concord-adapter.ts` (`prepareSend`) | v2: a post or reaction the user lacks is refused before signing; SEND_IN_THREADS/ATTACH_FILES not offered-gated |
| §8 | Timeout: kind 3314 Guestbook rumor, `""`, one `p`, one `until`, `vac`; signer `MODERATE_MEMBERS` server-wide, unbanned, strict outrank | MUST | implemented | `src/lib/concord/roles-v2.ts` (`timeoutsOf`) | v2: signer MODERATE_MEMBERS via the library's `vacVerifier`, strict outrank, unbanned (`timeouts.test.ts`) |
| §8 | `until` ≤ 28 days past rumor time (clamped); 1h horizon drop; newest by `ms` per target, lower id tiebreak | MUST | implemented | `src/lib/concord/roles-v2.ts` (`timeoutsOf`) | Clamped; 1h horizon; newest by ms, lower id (`timeouts.test.ts`) |
| §8 | While running: collapse posts dated/edited in window; stop offering composition/edits/reactions; call "unable to speak or show video" | MUST | implemented | `src/lib/concord/chat.ts` (`timedOut`); `concord-adapter.ts` (`prepareSend`); `concord-call.ts:739-803` | Posts collapsed, own posts/edits/reactions refused; in a call the member is not played or shown, and our own mic/camera are refused while ours runs (plan item 9) |
| §8 | Exactly one `p`/`until`, u64 decimal; malformed/repeated/owner-naming dropped; past `until` lifts, writer lifts with `"0"` | MUST | implemented | `src/lib/concord/roles-v2.ts` (`timeoutsOf`) | Malformed, repeated or owner-naming dropped; `until` 0 lifts (`timeouts.test.ts`) |
| §8 | Timeout "judged against the Roster as it stands" | MUST | implemented | `src/lib/concord/roles-v2.ts` (`timeoutsOf`) | Folded against the current library state each read |
| §8 | Refounder re-issues running Timeouts dated as first issued | MUST | n/a | — | Refounder-side |
| §8 | Mentions: `["role", id]` tags; notify when Role `mentionable` or author holds MENTION_EVERYONE; "otherwise… plain text" | MUST | implemented | `role-mentions.ts` (`roleMentionContextOf`, `roleMentionsReader`, `roleMentionJudgeOf`); `useConcordNotifier.ts`; `useConcordUnread.ts` / `concord-rumor-store.ts` (`roleMention`); `ChatViewer.tsx` (row highlight) | Item 7b. The notification, the unread `@` badge and the row highlight answer the same question. v2 `mentionable` is carried onto the Roster (`roles-v2.ts`). A legacy Role has no `mentionable`, so only a MENTION_EVERYONE holder pings it. The notifying ids are pinned to the library's `effectiveRoleMentions` (`role-mentions.test.ts`). The per-Community total badge counts them too (`communityUnread`). MENTION_EVERYONE is judged server-wide only, so a legacy Role scoped to one Channel grants nothing. The row highlight judges the current text (an edited message), as the library's "current eligibility" does; notifications and badges judge the original row. |
| §8 | Tag counts only beside "`@` followed by the Role's current name byte for byte"; 64 lowercase hex; first 16 distinct; holder must hold Role; banned author pings nobody; Edit pings nobody | MUST | implemented | `role-mentions.ts` (`roleMentionsOf`, `heldRolesOf`) | Item 7b: no case folding; uppercase hex is ignored; an Edit (3302) carries none; a banned author's mention renders but pings nobody; the reader's own messages never ping them. |
| §9 | Tenure entity vsk 16 at `tenure_locator(community_id, member, sealer)`; ignore if coordinate names another sealer | MUST | implemented | `roles-v2.ts` (library fold) | v2: library fold; coordinate pinned to A.6 vector |
| §9 | Listed editions "judged as if their author held `permissions` through a Role at `rank`"; lends nothing at/above rank; `vac` need not resolve | MUST | implemented | `roles-v2.ts` (library fold) | v2: a banned admin's sealed Channel stands (`channel-permissions.test.ts`) |
| §9 | Tenure only on Roles v2; "marked"; "an unmarked one is ignored" | MUST | implemented | `roles-v2.ts` (library fold) | v2: library fold |
| §9 | Who writes / what it lists / can't seal whole / accumulation (16 entries, 512 heads) | MUST | n/a | — | Writer-side; reader caps (drop bad rank/heads, first 16/512) also missing |
| §9 | Tenure is a Control head; tracked like Roles/Grants | MUST | implemented | `roles-v2.ts` (library fold) | v2: library continuity |
| §9 | "A ban drops the member's Chat-plane and Guestbook events but not their sealed decisions" | MUST | implemented | `roles-v2.ts` (library fold) | v2: tested (`channel-permissions.test.ts`); legacy fold has no Tenure |
| §9 | Compaction carries every Tenure head | MUST | n/a | — | Refounder-side |
| §10 | Nickname: kind 3315 Guestbook rumor; content = name, `""` clears; exactly one `p` else dropped | MUST | implemented | `src/lib/concord/roles-v2.ts` (`nicknamesOf`) | Exactly one `p` public key, `""` clears (`nicknames.test.ts`) |
| §10 | Own takes `CHANGE_NICKNAME` (@everyone's included), `vac` unread; "legacy Roster… every member may name themselves" | MUST | implemented | `src/lib/concord/roles-v2.ts` (`nicknamesOf`) | v2: library `refoundAuthority(CHANGE_NICKNAME)`; legacy: every member names themselves (`nicknames.test.ts`) |
| §10 | Others' takes `MANAGE_NICKNAMES` + strict outrank + `vac`; "Nobody names the owner but the owner" | MUST | implemented | `src/lib/concord/roles-v2.ts` (`nicknamesOf`) | v2: library `vacVerifier(MANAGE_NICKNAMES)`, strict outrank, cited; never the owner (`nicknames.test.ts`) |
| §10 | Writer trims, refuses >32 scalars or `Cc`; reader "drops one holding a control character and cuts one past 32" | MUST | implemented | `src/lib/concord/roles-v2.ts` (`nicknamesOf`) | Reader half: `Cc` drops, cut to 32 scalars; writer n/a (no Nickname UI) (`nicknames.test.ts`) |
| §10 | Newest by `ms` per target among permitted signers, lower id tiebreak; 1h horizon; "a banned signer's names nobody" | MUST | implemented | `src/lib/concord/roles-v2.ts` (`nicknamesOf`) | Newest by ms among permitted signers, lower id; horizon; banned signer names nobody (`nicknames.test.ts`) |
| §10 | Judged against Roster as it stands; own stops showing on losing `CHANGE_NICKNAME` | MUST | implemented | `src/lib/concord/roles-v2.ts` (`nicknamesOf`) | Re-judged at every channel open against the current fold (`nicknames.test.ts`) |
| §10 | "While a Timeout of theirs runs… a member's own Nicknames name nobody"; writer refuses | MUST | implemented | `src/lib/concord/roles-v2.ts` (`nicknamesOf`) | Reader half: own Nicknames ignored while a Timeout runs (the library's fold lacks this) (`nicknames.test.ts`) |
| §10 | Refounding: "only the live epoch's Nicknames count"; Refounder/member re-issue | MUST | implemented | `concord-rumor-store.ts` (`queryLiveGuestbook`, `writeOpened`); `concord-adapter.ts`; `concord-live-guestbook.test.ts` | After a Refounding, Nicknames and Timeouts (CORD-04 §8: "the rest lapse for anyone reading only the new one") are folded only from rumors that arrived at the live epoch's Guestbook address, recorded per address as the Control snapshot sets are; a re-issued rumor, identical in both epochs, counts. Membership still reads every held epoch. The Guestbook cursor moved to `v3` so one full re-read records arrival for rows stored before. Re-issue is writer-side (n/a) |
| §10 | Client shows Nickname wherever the Community names them, profile name beside on lookup | MUST | partial | `src/components/nostr/NicknameProvider.tsx`; `UserName.tsx` | Shown inside the community's chat view (messages, members, mentions), profile name and key on hover; sidebar and notifications show profile names |

## CORD-05 Invites

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| §1 | `community_id, owner, owner_salt, community_root, root_epoch, name` "are required"; `channels`/`relays` "may be absent" | MUST | implemented | `src/lib/concord/invite.ts:114-145` (`validateBundle`) | All six shape-checked for links and Direct Invites (#468); `invite.test.ts` field-shape cases. |
| §1 | "A Public Channel's grant carries the `community_root` itself as `key`, which is how a reader tells it from a Private one" | rule | implemented | `src/lib/concord/access-plane.ts:690` (`judgeBundleGrant` → `public`); `src/lib/concord/invite.ts:522` (`inviteStanding`); `src/components/ConcordInvitesPanel.tsx` | Plan item 5: a public grant is never written as a private key at join, never counts as a catch-up, and the invite row doesn't list it as private. Residual: a Community List written by another client with a public grant in `channels` still rehydrates it verbatim (`community-list.ts`, plan item 4's codec). |
| §1 | "A `control_pk` that isn't 64 hex characters reads as absent" | MUST | implemented | `src/lib/concord/invite.ts:147-158` (`validateBundle`) | Malformed `control_pk` deleted before persisting, so never written to the List (#468); `invite.test.ts`. |
| §1 | `control_pk` absent "= a legacy, pre-split Community: fold Control at the legacy address" | MUST | implemented | `src/lib/concord/control-address.ts:47-55` | |
| §1 | Owner proof: bundle "whose `owner` and `owner_salt` fail to reproduce the `community_id` is refused" | MUST | implemented | `src/lib/concord/invite.ts:113-120`, `src/lib/concord/derive.ts:618-630` | Applied to link bundles (`invite.ts:166`) and Direct Invites (`direct-invite.ts:104`). |
| §1 | Genesis anchor: "before persisting a join, a client MUST verify that the owner's genesis metadata edition ... opens under the delivered keys" | MUST | implemented | `src/services/concord-join.ts:339` (`authenticateRoot`); `src/lib/concord/join.ts:70` (`hasGenesisAnchor`) | Plane read under delivered keys before any write (#468); `join.test.ts`, `concord-join.test.ts` "authenticating the root". |
| §1 | Epoch>0 anchor is "the Community-bound metadata head plus at least one owner-signed edition, both opened under the delivered keys" | MUST | implemented | `src/lib/concord/join.ts:70` (`hasGenesisAnchor`) | Bound metadata edition plus an owner edition (#468); `join.test.ts` "at epoch > 0", `concord-join.test.ts` "on a rotated plane". |
| §1 | "an empty or unreachable plane defers the join, never waves it through" | MUST | implemented | `src/services/concord-join.ts:339-400` (`authenticateRoot`) | Incomplete read reports unreachable, complete read without anchor refuses (#468); `concord-join.test.ts` "defers", "writes NOTHING". |
| §1 | Held Community: "`community_root`, `control_pk`, and `root_epoch` MUST match the held entry, or the bundle is refused" | MUST | implemented | `src/lib/concord/invite.ts:477` (`bundleMatchesHeld`); `src/services/concord-join.ts:452` | Any epoch/root/control_pk difference refused, no catch-up (#468); `concord-join.test.ts` "refuses a bundle whose base differs", `invite.test.ts`. |
| §1 | A matching bundle "may vend Channel keys the member lacks" | MAY | implemented | `src/lib/concord/invite.ts:394-407`, `src/lib/concord/community-list.ts:464-470` | Channel union + cut floors. |
| §1 | "reject a bundle carrying more than a sane channel count (Vector's ceiling is 256)" | MUST | implemented | `src/lib/concord/invite.ts:45,94-99` | |
| §1 | "keep the first 5 distinct `relays`" | MUST | implemented | `src/lib/concord/invite.ts:100`, `src/lib/concord/types.ts:23,35-48` | |
| §1 | Joiner echoes `creator_npub` and `label` in the Guestbook Join | rule | implemented | `src/lib/concord/join.ts:191-198`, `src/services/concord-join.ts:361-365` | |
| §1 | "a joiner echoes a longer label [than 64 bytes], or a `creator_npub` that isn't a 64-hex key, as absent" | MUST | implemented | `src/lib/concord/invite.ts:160-177` (`validateBundle`); `src/lib/concord/join.ts:102` (`inviteLabel`) | Over-64-byte label and non-hex `creator_npub` read as absent (#468, #470); `join-writer.test.ts` label-cap cases. |
| §1 | Fitting the event: creator "drops public grants, last first, until it fits" | SHOULD | n/a | — | Writer-only; grimoire mints no bundles (`invite.ts:21-22`). |
| §1 | "An invite bundle is passive ... Nothing joins, subscribes, or announces presence until the user explicitly accepts" | MUST | implemented | `src/services/concord-invites.ts:193-235`, `src/components/ConcordViewer.tsx:507-515,553` | Link open = fetch+decrypt only; join only on click. (Icon fetch caveat under §6.) |
| §2 | naddr is "`(kind 33301, link_signer, "")`" — bare, empty `d`; base is cosmetic, naddr+fragment "verbatim" | MUST | implemented | `src/lib/concord/invite.ts:294-315,325-353` | Accepts any base and bare `naddr#fragment`. |
| §2 | `bundle_key = hkdf(token, "concord/invite-key")` "A.1 with id 0…0 and no epoch"; used directly as NIP-44 conversation key | MUST | implemented | `src/lib/concord/derive.ts:44,593-595`, `src/lib/concord/invite.ts:158` | Spec vector passes (`derive-spec-vectors.test.ts`). |
| §2 | Bundle event: kind 33301, signed by `link_signer`, `["vsk","6"]` live | MUST | implemented | `src/lib/concord/invite.ts:141-154`, `src/lib/concord/kinds.ts:140,184` | Verifies kind, author, signature, vsk. |
| §2 | "a fetcher filters by `kinds` and `authors` and checks the empty `d` itself" | MUST | implemented | `src/services/concord-invites.ts:226-260` (`openInviteLink`); `src/lib/concord/invite.ts:204` (`isBundleCoordinateEvent`) | No `#d`, limit 20, store bypassed, `d === ""` checked (#466); `concord-invites.test.ts` "filters by kinds and authors only". |
| §2 | "A revocation tombstone is terminal: one seen at any `created_at` revokes the link" (vsk 9) | MUST | implemented | `src/services/concord-invites.ts:262-265` | Any vsk 9 among coordinate events revokes (#466); `concord-invites.test.ts` "treats an older tombstone beside a newer live bundle as terminal". |
| §2 | Minting a fresh link signer; re-posting refreshes; retire by tombstone; retiring last link flips Private | rule | n/a | — | Writer-only. |
| §2 | "Clients can check whether a link is still live by looking for a tombstone" | MAY | implemented | `src/lib/concord/invite.ts:148-151` | Only at open time; no standing check. |
| §3 | Stock dictionary ids 1–4 (jskitty, asia.vectorapp, ditto, dreamith) | MUST | implemented | `src/lib/concord/invite.ts:182-192` | |
| §3 | Fragment `[version][flags][relays?][token:16]` base64url, no padding | MUST | implemented | `src/lib/concord/invite.ts:197-278` | |
| §3 | `version` "is `4`, and a decoder refuses any other value" | MUST | implemented | `src/lib/concord/invite.ts:43,224-238` | |
| §3 | Bit 0 of `flags` selects stock set; "other bits are written 0 and ignored" | MUST | implemented | `src/lib/concord/invite.ts:195,239-243` | |
| §3 | `count` byte "at most 3 (a decoder refuses more)" | MUST | implemented | `src/lib/concord/invite.ts:41,246-249` | |
| §3 | Entry lead byte: 1..254 dict id; 0 wss-implied `[len][host]`; 255 verbatim `[len][url]` | MUST | implemented | `src/lib/concord/invite.ts:253-267` | |
| §3 | "A decoder skips a dictionary id it doesn't know" | MUST | implemented | `src/lib/concord/invite.ts:254-260` | |
| §3 | "refuses bytes left over after the token" | MUST | implemented | `src/lib/concord/invite.ts:271-276` | |
| §4 | Invite List kind 13303, NIP-44 to self; merge rules, read-merge-write, `created_at` strictly greater, expiry drop, ceiling refusal | MUST | n/a | `src/lib/concord/kinds.ts:160` (constant only, unused) | Writer-only: grimoire mints no links so holds no Invite List. |
| §5 | Registry `vsk 8` "honored only while its author holds `CREATE_INVITE`", coordinate bound to creator, content = signer pubkeys | MUST | implemented | `src/lib/concord/control.ts:982-1017`, `src/lib/concord/kinds.ts:171` | Also checks eid == creator's own locator and 64-hex entries. |
| §5 | Aggregate set "is the Public/Private source of truth: non-empty means ... Public, empty means Private" | MUST | implemented | `src/components/ConcordViewer.tsx:296-311,1617-1640` | Undefined until fold lands. |
| §5 | "A Registry edit accompanies every mint and every retire" | MUST | n/a | — | Writer-only. |
| §6 | Direct Invite = "standard NIP-59 giftwrap ... kind `13` seal", rumor kind 3313, content = bundle JSON | MUST | implemented | `src/lib/concord/direct-invite.ts:81` (library `unlockDirectInvite`), `src/lib/concord/kinds.ts:128` | Plan item 2: the seal signature and the rumor id are now verified, and each layer capped (`direct-invite.test.ts`). |
| §6 | Recipient "looks up exactly their invites, `{"kinds":[1059], "#p":["<me>"], "#k":["3313"]}`" | rule | implemented | `src/services/concord-invites.ts:140-151` | Bounded to 60 fetched / 20 unwrapped. |
| §6 | "a client decrypting its general giftwrap inbox honors an untagged invite all the same"; tag is "a hint and never authority" | MUST | partial | `src/lib/concord/direct-invite.ts:95` (rumor kind is authority), `src/services/dm-store.ts:42,114-115` | Rumor kind decides for tagged wraps, but the NIP-17 inbox rejects every non-DM rumor kind, so an untagged 3313 is dropped there. |
| §6 | Bundle "validates exactly as a fetched one": owner proof, genesis anchor, held base may not move, §1 bounds, `expires_at` | MUST | implemented | `src/lib/concord/direct-invite.ts:104` (`validateBundle`); `src/services/concord-join.ts:419` (`joinFromInvite`) | Direct Invites share validation, anchor and held-match gates (#468); `concord-join.test.ts` "authenticating the root". |
| §6 | "Nothing — no relay connection, no icon fetch, no Join — happens before the user decides" | MUST | implemented | `src/components/ConcordInvitesPanel.tsx:200` | Plan item 5: the invite row shows the name's initial and never fetches `bundle.icon` (`ConcordInvitesPanel.test.tsx`); the icon appears once joined. The sender's name is an ordinary profile lookup (`UserName`), which names no Community. |
| §6 | Shelf life "the earlier of the bundle's `expires_at` and a NIP-40 `expiration` on the rumor" | MUST | implemented | `src/services/concord-invites.ts:181-191` (`readDirectInvites`) | Rumor NIP-40 `expiration` folded into `expires_at` by min (#468). |
| §6 | "A recipient refuses a Direct Invite to a Community that has banned it, or that it holds as dissolved" | MUST | implemented | `src/services/concord-join.ts:399,438,496-505` (`authenticateRoot`, `dissolvedAt`, `foldStoredControl`) | Dissolved and Banlist refusals on a new join (#468); since plan item 5 a held Community's catch-up bundle is refused too when the stored fold's Banlist names the reader. `concord-join.test.ts`. |
| §6 | Can't be revoked; appears in no Registry; no permission gates it | rule | n/a | — | Sender-side / definitional. |
| §6 | Outer `["k","3313"]` on wrap; NIP-40 mirrored onto wrap; delivery to recipient's 10050, else sender's write relays | MUST/MAY | n/a | — | Sender-only; grimoire never sends. Scanner mirrors the target: 10050 → NIP-65 read → stock set (`src/services/concord-invites.ts:73-106`). |
| §6 | "a client SHOULD publish a `10050` list so invites find it" | SHOULD | implemented | `src/components/settings/RelayListsSettings.tsx:86` | User-driven editor; not automatic. |

## CORD-06 Rekeys and Refoundings

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| §1 | 3303 "delivering the fresh key to up to 80 participants… 60 for a base rotation" | MUST | n/a | — | Grimoire mints nothing: `concord-publish.ts`/`send.ts` have zero rekey/3303 references |
| §1 | "a reader accepts 120" blobs per base event | SHOULD | partial | `src/lib/concord/rekey.ts:224-232` | No cap at all — accepts any array length. Lenient, not unsafe |
| §1 | `id32(Scope)` is `channel_id`, or all-zero for `community_root` | MUST | implemented | `src/lib/concord/rekey.ts:59-70` | `ZERO32`, `ROOT_SCOPE_HEX`, `rekeyScopeId` |
| §1 | "Scope binds to the blob's ciphertext… never be replayed against another" | MUST | implemented | `rekey.ts:99-103`, `rekey.ts:139-141` | Tested: channel↔channel splice (`rekey.test.ts:119`), base→channel splice (`concord-rekey-watch.test.ts:767`) |
| §1 | Rekey rides kind 1059 → encrypted seal 20013 → rumor 3303; rotator = seal signer | MUST | implemented | `rekey.ts:192-200`; `src/lib/concord/kinds.ts:226`; `src/lib/concord/stream.ts:328-365` | Plaintext seal refused; rumor.pubkey must equal seal.pubkey |
| §1 | Channel blob "is 72 bytes: scope_id ‖ epoch_be ‖ new_key" | MUST | implemented | `rekey.ts:91-105` | |
| §1 | Base blob 104 (member) / 136 (staff); "72-byte base blob is a legacy… honored" | MUST | implemented | `rekey.ts:129-154` | |
| §1 | Base blob "wider than 136… reads the root from its frozen 72-byte prefix, control_pk from 72..104, control_root… only when it derives… never forks an older client" | MUST | implemented | `src/lib/concord/rekey.ts:97` (`decodeWrappedBaseKey`) | Frozen 72/104/136 prefix read, `control_root` omitted unless it derives (#469); `rekey.test.ts` "reads a blob wider than 136". |
| §1 | "Any other width is malformed and the blob is dropped" | MUST | implemented | `rekey.ts:96-98`, `134-138` | Correct for <72 and non-aligned widths |
| §1 | "verifies both [scope and epoch] against the event's tags before accepting the key" | MUST | implemented | `rekey.ts:99-103, 139-141`; `concord-rekey-watch.ts:427-431, 629-633` | Epoch passed is the set's `newEpoch` |
| §1 | Staff "requires that new_control_root derive to exactly new_control_pk" | MUST | implemented | `rekey.ts:146-152` | Refused whole; tested `rekey.test.ts:176` |
| §1 | Wrap key = NIP-44 conv key rotator↔recipient, one `nip44_decrypt` | MUST | implemented | `concord-rekey-watch.ts:426, 628`; `:80-82` (`PairwiseDecryptor`) | |
| §1 | Writer/certifier scopes (72-byte) and history scope (104-byte) blobs | MUST | implemented | `access-plane.ts` (`deliveryScopeId`, `decodeDeliveredSecret`) | Writer and certifier blobs: exactly 72 canonical bytes, scope and epoch checked against the tags, so neither splices in as the other or as a read key. History (104-byte) blobs not read. Re-audit d9cc3c5: #499 reads the 104-byte history form. |
| §1 | "Deliveries are not rotations… doesn't advance an epoch, and nothing it omits removes anyone" | MUST | implemented | `src/lib/concord/rekey.ts:161` (`parseRekey`, the library's `parseRekeyResult`) | Plan item 4b: a 3303 carrying a `delivery` tag is refused as a rotation whatever else it carries, so it never groups into a set (`rekey.test.ts` "never reads a delivery as a rotation"). Deliveries are read on the access plane (`access-plane.ts`). |
| §1 | "MUST treat a 3303 whose delivery form, or blob width, it doesn't understand as carrying no removal verdict" | MUST | implemented | `src/services/concord-rekey-watch.ts:336` (`openMine`) | Base path catch no longer marks exclusion (#469); `concord-rekey-watch.test.ts` "treats a blob width it doesn't understand". |
| §2 | Receiver "either visibly removes them or switches to the new keys" | MUST | partial | `concord-adoptions.ts:226-229` (channel cut hides room); `concord-rekey-watch.ts:472-480` (base) | Base exclusion writes `excludedAtEpoch`, read by nothing else. The reader is now told: the watch reports a complete, honored base rotation above the held epoch that it can't or won't adopt (`RekeyWatchResult.leftOut`: no blob for us after our join, a blob that won't open, or refused under the omission rule), and the Community's view shows a notice, dismissible per Community and epoch (`concord-left-out.ts`, `LeftOutBanner`). Never on an incomplete set, on a fold that still owes an edition (`incomplete`), or before a round has judged one. Still partial: the Community is not made read-only or torn down. `concord-rekey-watch.test.ts` "a rotation that left this device out"; `concord-left-out.test.ts`. |
| §2 | Filter `kinds:[1059], authors:[next channel-epoch addresses under held roots, next base address]` | MUST | implemented | `concord-rekey-watch.ts:220-226, 335-336, 532-546` | Poll (2 min, `useConcordRekey.ts:30`), not a standing REQ; channel lookahead 1..8 epochs |
| §2 | Channel rotation "under every root it has held since it last advanced that Channel" (Refounding seals under prior root) | MUST | implemented | `concord-rekey-watch.ts:532-546, 767-777`; `concord-adoptions.ts:202-209` | Base runs first, channels derive from every `heldRoots` entry |
| §2 | `locator = hkdf(rotator_xonly ‖ recipient_xonly, "concord/recipient-pseudonym", scope_id, epoch)` | MUST | implemented | `src/lib/concord/derive.ts:575-590`; `rekey.ts:379-399` | Spec vector passes |
| §2 | "must validate the rekey came from a role-authorized administrator before accepting" | MUST | implemented | `concord-rekey-watch.ts:354-366, 573-586` | Roster = current epoch's full Control fold (vsk 1 Roles only — see CORD-04 §2) |
| §2 | Chunks `["chunk", i, n]` 1-based, correlated by rotator+scope+newepoch+prevcommit | MUST | implemented | `rekey.ts:216-223, 275-302` | Default `1/1` when tag absent (lenient) |
| §2 | Rotator "MAY extend a rotation… chunks numbered past the original n declaring the new total; a reader unions every chunk's blobs, including two chunks claiming one index… complete… up to the largest n" | MUST | implemented | `src/lib/concord/rekey.ts:256` (`groupRotations`, a guard over the library's) | Blobs unioned across chunks, complete at largest `n` (#469); `rekey.test.ts` "lets a rotator EXTEND", "unions the blobs". |
| §2 | "If any chunk contains your locator and its blob opens… shift; no other chunk is needed" | MUST | implemented | `src/services/concord-rekey-watch.ts:417` (`watchBaseRekey`), `:685` (`watchChannelRekeys`) | Plan item 4b: adoption no longer waits for every chunk; only a removal does. A non-owner base rotation must still show a blob for everyone it may not leave out among the chunks held. `concord-rekey-watch.test.ts` "one chunk is enough to adopt, never to remove". Two blobs at our locator: the lowest key that decodes. |
| §2 | Removed "only once you hold all n chunks and none contains your locator… only by a Rotator that… strictly outranks you" | MUST | implemented | `concord-rekey-watch.ts:356-357, 389-397, 684-696`; `roles.ts:405-415` | |
| §2 | "A missing chunk is never a removal… refetches until the set is complete" | MUST | implemented | `rekey.ts:298-300`; `concord-rekey-watch.ts:170-245` | Tested `concord-rekey-watch.test.ts:436` |
| §2 | "A rotation carrying no blob removes nobody" | MUST | implemented | `src/services/concord-rekey-watch.ts:417`, `:685` | Blobless rotation skipped on the base (#469) and, since plan item 4b, on a Channel; `concord-rekey-watch.test.ts` "reads a rotation carrying NO blob as removing nobody". |
| §2 | "a blob at your locator that won't open is never a removal" | MUST | implemented | `src/services/concord-rekey-watch.ts:336` (`openMine`) | Base walk mirrors channel walk (#469); `concord-rekey-watch.test.ts` "never reads a blob at our locator that won't OPEN". |
| §2 | "non-owner rotation without a vac, or citing a Grant not yet synced, waits" | MUST | implemented | `src/lib/concord/control.ts:353-378`; `concord-rekey-watch.ts:364-366, 586` | Filtered before both adoption and exclusion → neither verdict |
| §2 | "non-owner base rotation with no blob for the owner, or for a Grant holder its Rotator can't act on with BAN, is neither adopted nor read as a removal by anyone" | MUST | implemented | `src/services/concord-rekey-watch.ts:377` (`omitsAnUntouchable`) | Plan item 4b: the owner and every Grant holder the Rotator does not strictly outrank, whatever bits they hold; the Rotator itself and the banned are skipped. Legacy and Roles v2 alike (the library checks v2 only). `concord-rekey-watch.test.ts` "the omission rule reaches every Grant holder". A complete rotation refused here is reported as `leftOut` and shown as a notice (row "either visibly removes them or switches to the new keys"). Limit: a v2 Grant whose support is suspended maps to no Role (`roles-v2.ts` `rosterOf`), so its holder reads as outranked. |
| §2 | Continuity: commitment over held key "equal the event's prevcommit"; higher prevepoch = gap; else fork, reject | MUST | implemented | `rekey.ts:311-323`; `concord-rekey-watch.ts:367, 625` | Channel: 8-epoch lookahead walks the gap |
| §2 | "all chunks of one rotation carrying identical continuity fields" | MUST | implemented | `src/lib/concord/rekey.ts:256` (`groupRotations`), `:161` (`parseRekey`); `src/services/concord-rekey-watch.ts:321` (`cited`) | Plan item 4b: `newepoch` and `prevcommit` are the correlation key, `prevepoch` is pinned to `newepoch − 1` at parse, and a set the library flags `prev-epoch` is neither adopted nor a removal (`consistent`). Every chunk's `vac` is kept and each must be satisfied; the first chunk's is no longer taken for all. `concord-rekey-watch.test.ts` "every chunk's citation and continuity". |
| §2 | Exception: Channel rotation committing to `(prevepoch, root)` = Public Channel made private, "extends the chain for a holder of an earlier private era's key" | MUST | partial | `src/services/concord-rekey-watch.ts:652` (`extendsByConversion`) | Re-scored in plan item 4b (stale since #493): honored from the owner or a `MANAGE_CHANNELS` holder. The root may be ANY root this reader holds, not only the one the rotation was addressed under: a stored round keeps no address. `concord-rekey-watch.test.ts` "extends an earlier private era's key". |
| §2 | "`newepoch` MUST be `prevepoch + 1` and the epoch the address was derived for, and a reader drops any other" | MUST | implemented | `src/lib/concord/rekey.ts:161` (`parseRekey`, a guard over the library's); `src/services/concord-rekey-watch.ts:221` (`fetchRounds`) | Both checks (#469); `rekey.test.ts` "refuses a newepoch that is not prevepoch + 1", `concord-rekey-watch.test.ts` address binding. |
| §2 | "A member holding no key for the scope yet… adopts on authority and the blob's binding alone" | MUST | partial | `src/services/concord-rekey-watch.ts:618` (`keylessConversions`), `:685` (`watchChannelRekeys`) | Re-scored in plan item 4b (stale since #493): a Channel a Roles v2 fold shows sealed and keyless is watched at the sealed edition's epoch and adopted on authority and binding. A legacy Community names no epoch for a Channel never held, so nothing is watched there. |
| §3 | Refounder duties: compaction fold settles, root roll, republish at new Control address, channel rekeys under prior root, writer epochs, Timeouts, Guestbook seed | MUST | n/a | — | Grimoire never Refounds |
| §3 | Base blobs carry the new control pair; "converging on a base rotation converges both" | MUST | implemented | `concord-rekey-watch.ts:437-443, 462-478`; `concord-adoptions.ts:195-201` | Pair is the blob's, never inherited (tested `concord-adoptions.test.ts:243`) |
| §3 | "Channel Rekey requires MANAGE_CHANNELS or BAN… from the owner or an unbanned holder of either" | MUST | implemented | `concord-rekey-watch.ts:573-585` | |
| §3 | "A Refounding requires BAN" | MUST | implemented | `concord-rekey-watch.ts:358-361` | |
| §3 | "Rotator must strictly outrank every removed target" | MUST | implemented | `src/services/concord-rekey-watch.ts:377` (`omitsAnUntouchable`); `:417`, `:685` (own removal) | Plan item 4b: checked for the owner, every Grant holder (base), and this account (base and Channel). A roleless member left out cannot be told from someone who never joined, so nothing is judged for them. |
| §3 | "verifies the seal's real npub against its folded Roster… cites the Grant it acts under (vac)… just-demoted admin's rotation is never honored" | MUST | implemented | `stream.ts:346, 365`; `control.ts:353-378`; `src/lib/concord/edition.ts:66-79` | Tested `concord-rekey-watch.test.ts:1005-1039` |
| §3 | "Holding a key is never authority" | MUST | implemented | `concord-rekey-watch.ts:351-361` | Banned rotator dropped outright |
| §3 | Rotation duties: re-seal Pin List/metadata; "MUST NOT re-seal what it couldn't read"; MAY backstop | MUST | n/a | — | Writer-only |
| §3 | Refounding "resumable, not atomic"; state acquired before first publish | rule | n/a | — | Writer-only |
| §3 | Race: "lexicographically lowest new base key wins — the control_root pair rides the winner's blobs, never compared" | MUST | implemented | `rekey.ts:374-376`; `concord-rekey-watch.ts:434-443`; `concord-adoptions.ts:139-183` | Channel race: `concord-rekey-watch.ts:633` |
| §3 | Converging client "adopts all the sibling's rotation carries… its control pair, its sever mark and its Rotator as the epoch's snapshot authority" | MUST | partial | `concord-adoptions.ts:147-175, 278-291`; `guestbook.ts:56` | Control pair and refounder follow the winner, a late sibling's included (`healHeldEpoch` records it ahead of the root it supersedes); the read cutoff on the root both stepped off stays as first adopted; every losing sibling stays held; the snapshot authority at an epoch held twice is the winner's (`guestbook.ts` `snapshotAuthorities`); `sever` not tracked at all |
| §3 | "A client MAY keep the losing fork's key" | MAY | implemented | `concord-adoptions.ts:176-181` | Both roots held |
| §3 | "same-epoch heal is down-only — a held epoch re-converges solely to a strictly lower sibling" | MUST | implemented | `src/services/concord-rekey-watch.ts` (`healHeldEpoch`); `concord-adoptions.ts` (`applyAdoption`) | Was implemented only while both siblings were in view: the watch read `rootEpoch + 1` alone, so a sibling arriving after its epoch was adopted was never read. Now the held epoch's address (under the root held at `rootEpoch − 1`) is re-read on every poll, in full once per session and relay, and a strictly lower sibling is adopted after the same checks as a first adoption: authority and citation on the fold held now, continuity, the omission rule, the blob's binding. The held epoch settles before the next one is looked at. Limits: a sibling carrying no blob for this reader changes nothing; a member who joined at the held epoch holds no root below it and can't re-read. `concord-rekey-watch.test.ts` "a sibling rotation that arrives after its epoch was adopted". |
| §3 | Rotator "MUST mint the split" on any base rotation | MUST | n/a | — | Writer-only |
| §3 | "A reader honors a 72-byte base blob at any epoch, folding that epoch's Control at the legacy address" | MUST | implemented | `rekey.ts:143`; `concord-adoptions.ts:195-200`; `src/lib/concord/control-address.ts:49-53` | |
| §3 | "SHOULD warn when that downgrades a split Community" | SHOULD | missing | `concord-adoptions.ts:199` | A legacy blob after a split epoch silently clears `controlPk`; no warning anywhere |
| §3 | Client "SHOULD offer staff a deliberate upgrade Refounding" | SHOULD | n/a | — | Writer-only |
| §3 | Stale client reads base blob leniently (prefix) rather than enforcing width | MUST | implemented | `src/lib/concord/rekey.ts:97` (`decodeWrappedBaseKey`) | Duplicate of the >136 row, fixed (#469); `rekey.test.ts` "reads a blob wider than 136". |
| §3 | Rotator "MUST NOT mirror editions to the new epoch's legacy-derived address" | MUST | n/a | — | Grimoire publishes no Control editions |
| §3 | `["sever","1"]` — "Its only value is 1… any other value, or the tag twice, is malformed and refused" | MUST | implemented | `src/lib/concord/rekey.ts:161` (`parseRekey`, the library's `parseRekeyResult`) | Other value or tag twice refuses the chunk (#469); `rekey.test.ts` "refuses a sever with any value but 1". |
| §3 | Sever "means nothing on a Channel scope"; read from "any chunk applies it to the whole rotation" | MUST | implemented | `src/lib/concord/rekey.ts:161,256` (`parseRekey`, `groupRotations`) | Channel scope parses `false`; any chunk's sever applies (#469); `rekey.test.ts` "reads a sever on a Channel scope", "from ANY chunk". |
| §3 | Adopting client "SHOULD publish a revocation tombstone… MUST NOT refresh such a link into the new epoch"; links at/after epoch untouched | SHOULD/MUST | n/a | — | Grimoire creates no invite links and holds no Invite List |
| §3 | "`sever` confers no authority: it rides a rotation the receiver has already judged in full" | MUST | n/a | — | Holds trivially since sever is ignored |

## CORD-07 Audio/Video and CORD-08 Disappearing Messages

| Section | Rule (≤25 words, quote key spec phrase) | Level | Status | Grimoire (file:line) | Note |
|---|---|---|---|---|---|
| 07 §1 | `voice_key = group_key("concord/voice-signer", channel_secret, channel_id, epoch)` | MUST | implemented | `src/lib/concord/derive.ts:36,445-453` | Spec vector passes |
| 07 §1 | `voice_media_key = hkdf(channel_secret, "concord/voice-media", channel_id, epoch)` | MUST | implemented | `src/lib/concord/derive.ts:37,459-470` | Spec vector passes |
| 07 §1 | `voice_key.pk` "is the SFU room name", `voice_key.sk signs token grants`; "never a stream address" | MUST | implemented | `src/lib/concord/voice.ts:155-170,204` | `voice.test.ts:126,469` |
| 07 §1 | Keys "rotate exactly when the Channel's key does… clients rejoin the new room" | MUST | implemented | `src/lib/concord/call-sync.ts:89-94`; `src/services/concord-call.ts:705-760` | Rejoin on epoch/room change |
| 07 §1 | Channel MAY present as voice Channel (`"view": "voice"`) | MAY | missing | — | No `view` handling |
| 07 §1 | P2P: dial only members with VIEW_CHANNEL and CONNECT; brokered: "CONNECT is advisory" | SHOULD | n/a | `src/lib/concord/roles.ts:19-32` | No CONNECT bit exists; no p2p |
| 07 §2 | "Both endpoints MUST be served over TLS" | MUST | implemented | `src/lib/concord/voice.ts:81,118-125` | Client refuses non-https origin |
| 07 §2 | Grant: kind 27235 signed with `voice_key.sk`, sent as `Authorization: Concord <base64(event)>`, never touches a relay | MUST | implemented | `src/lib/concord/voice.ts:155-170,207` | `voice.test.ts:126` |
| 07 §2 | Tags `u`, `method GET`, "MUST carry a nonce tag of 32 fresh random bytes" | MUST | implemented | `src/lib/concord/voice.ts:160-163` | `voice.test.ts:137` |
| 07 §2 | `created_at` within ±60s | MUST | implemented | `src/lib/concord/voice.ts:165` | Client stamps now; check is broker-side |
| 07 §2 | Replay set ≥240s; random identity "≥128 bits of fresh entropy"; abuse by rate limits | MUST | n/a | `src/lib/concord/voice.ts:308,417` | Broker duties; client only bounds identity length |
| 07 §3 | "media MUST be end-to-end encrypted"; no plaintext fallback | MUST | implemented | `src/services/concord-call.ts:187-189,205-213,419` | Refuses to join without insertable streams |
| 07 §3 | `sender_key = hkdf(voice_media_key, "concord/voice-sender", sha256(utf8(identity)))`, epoch omitted | MUST | implemented | `src/lib/concord/derive.ts:38,482-491`; `concord-call.ts:385,494` | Spec vector passes |
| 07 §3 | AES-256-GCM, "keying stays strictly per-sender" | MUST | implemented | `src/services/concord-call.ts:160-167` | `sharedKey:false`, `keySize:256` |
| 07 §3 | "an IV MUST never repeat under one derived frame key" | MUST | partial | `src/services/concord-call.ts:164-165` | Delegated to livekit-client frame cryptor; not verifiable in repo |
| 07 §3 | "every client in a room MUST use the same media layer" | MUST | implemented | `src/services/concord-call.ts:150-158,329-333` | LiveKit e2ee worker, armada-identical options |
| 07 §3 | Receiver "derives each publisher's key from the identity the SFU presents" | MUST | implemented | `src/services/concord-call.ts:475-498` | Pre-warms from presence too |
| 07 §4 | Presence rides ephemeral 21059 wrap at Channel address, sealed 20013, with channel/epoch binding | MUST | implemented | `src/services/concord-presence.ts:189-196,242-265`; `kinds.ts:22,24` | `concord-presence.test.ts:177,306` |
| 07 §4 | Kind 23313, content `joined`/`left`; `identity` and `broker` on joined only | MUST | implemented | `src/lib/concord/voice.ts:287-298,407-441` | `voice.test.ts:153-237` |
| 07 §4 | "On join and every 30 seconds thereafter, publish a joined" | MUST | implemented | `src/services/concord-call.ts:503-516`; `voice.ts:42,58-60` | Jittered 24–30s |
| 07 §4 | "On leave, best-effort publish a left" | SHOULD | implemented | `src/services/concord-call.ts:110,680-692` | 4s bound |
| 07 §4 | joined MAY carry `["muted"]`/`["deafened"]`, "re-sent the moment either changes"; "Deafened implies muted" | MAY/MUST | implemented | `src/lib/concord/voice.ts:510-513`; `CallStage.tsx:174-201` | Read and shown (reader half, item 8). Grimoire announces neither: a MAY, and it has no deafen; `voice.test.ts` "muted, deafened and video tags" |
| 07 §4 | `["video","screen"]` / `["video","camera"]` while sharing | MAY | implemented | `src/lib/concord/voice.ts:514-521`; `CallStage.tsx:174-201` | Read and shown, from outside the call too; grimoire doesn't announce its own (MAY) |
| 07 §4 | "Per author, the latest presence wins… one dated no later than the presence a receiver holds… changes nothing" | MUST | implemented | `src/lib/concord/voice.ts:625-630` | Strictly later ms only; equal-ms with a lower rumor id no longer replaces. `voice.test.ts` "keeps the held presence on an equal ms", `concord-presence.test.ts` "an equal-ms presence changes nothing" |
| 07 §4 | joined not followed within 90s "is stale and counts as absent" | MUST | implemented | `src/lib/concord/voice.ts:44,474`; `concord-presence.ts:44,107-110` | `voice.test.ts:316` |
| 07 §4 | "A receiver times this from when each presence *arrived*" | MUST | implemented | `src/lib/concord/voice.ts:583`; `src/services/concord-presence.ts:281` | `arrived` stamped on our clock at ingest; `concord-presence.test.ts` "shows a member whose clock runs behind" |
| 07 §4 | Drop presence "more than 60 seconds ahead of its own clock" | MUST | implemented | `src/lib/concord/voice.ts:540-542`; `src/services/concord-presence.ts:287` | `voice.test.ts` "the §4 presence window"; `concord-presence.test.ts` "drops a replay…" |
| 07 §4 | Drop presence "more than 5 minutes behind" (replay) | MUST | implemented | `src/lib/concord/voice.ts:540-542`; `src/services/concord-presence.ts:287` | Explicit check; the held memory outlives the 5 min bound so a replay can't re-assert after a `left` (`concord-presence.ts:135-149`) |
| 07 §4 | Treat `deafened` as muted; read endpoint hex; drop iroh joined with bad endpoint | MUST | implemented | `src/lib/concord/voice.ts:476-492,512` | Endpoint read in either case, normalized lowercase; `voice.test.ts` "transports grimoire doesn't speak" |
| 07 §4 | "SHOULD answer a joined from an author it didn't hold… with its own joined within a couple of seconds, jittered" | SHOULD | implemented | `src/lib/concord/voice.ts:637-663`; `src/services/concord-call.ts:588-600` | 0.5–2s jitter, one pending answer per burst; only while grimoire is in a (LiveKit) call |
| 07 §4 | Render SFU participant as member "only if exactly one author's fresh signed presence claims that identity"; contested/unclaimed unverified | MUST | implemented | `src/lib/call/roster.ts:74-80`; `voice.ts:470-488`; `concord-call.ts:486-495` | `voice.test.ts:336,358` |
| 07 §4 | "A client MUST NOT drop presence for a transport it doesn't speak" (iroh `transport`/`endpoint`/`relay` tags) | MUST | implemented | `src/lib/concord/voice.ts:476-492,589-603`; `CallStage.tsx:149-172` | Folded into `elsewhere`, shown as "in the call elsewhere", counted in the call badge; never an SFU claimant or §5 hint. Joining iroh stays later |
| 07 §5 | Join the transport live presence names; p2p "when presence names both" | MUST | n/a | — | Brokered only; see iroh row |
| 07 §5 | "If anyone is present, join their broker" | MUST | implemented | `src/lib/concord/voice.ts:515-530`; `concord-call.ts:308-311` | `voice.test.ts:377` |
| 07 §5 | Tie: smallest `sha256(voice_room[32] ‖ utf8(origin))`, RFC 6454 origin | MUST | implemented | `src/lib/concord/voice.ts:74-113` | `voice.test.ts:71-117` |
| 07 §5 | "If the room is empty, use your own preferred broker" | MUST | implemented | `src/services/concord-brokers.ts:17,42-45`; `voice.ts:524-529` | Default `https://armada.buzz` |
| 07 §5 | Joiner "SHOULD listen for one full heartbeat interval (30 seconds)" before concluding empty | SHOULD | divergent | `src/services/concord-call.ts:109-122,348-350` | 1.5s; documented trade-off kept (a SHOULD, not a MUST: "joining sooner is safe"); newcomer answers (§4) narrow the split |
| 07 §5 | "Probe the capability endpoint first and fall back if unreachable" | SHOULD | implemented | `src/lib/concord/voice.ts:177-192`; `concord-call.ts:320-327` | |
| 07 §5 | Split "heals by the same tie-break: clients… migrate to the winner" | MUST | implemented | `src/lib/concord/voice.ts:547-569`; `concord-call.ts:520-552` | `voice.test.ts:415,429` |
| 07 §5 | Hint "is untrusted input from a fellow member" | rule | implemented | `src/lib/concord/voice.ts:46,523` | Cap 3 hinted brokers; canonicalized |
| 07 §6 | Video/screenshare "under the same per-sender keying and the same presence" | MUST | implemented | `src/services/concord-call.ts:350-357`; `useRoomTracks.ts:59-61` | |
| 07 §7 | "a client can locally silence any participant" | MAY | implemented | `src/services/call-room.ts:159-183` | Per-member volume |
| 07 §7 | "clients SHOULD refuse to render tracks whose identity fails presence verification" | SHOULD | implemented | `src/services/concord-call.ts:486-495`; `CallStage.tsx:142` | Random key material + no camera tile |
| 07 §7 | Kick/Ban/Rekey "rotate the room name and the media key out from under the target" | MUST | implemented | `src/lib/concord/call-sync.ts:61-96`; `concord-call.ts:705-760` | `call-sync.test.ts:106-190` |
| 07 §7 | Receiver "doesn't play audio from a member lacking SPEAK" | MUST | implemented | `src/lib/concord/call-moderation.ts:228-243`; `src/services/call-room.ts:211-250`; `concord-call.ts:739-803` | Channel-resolved bits (`channelPermissionsOf`), mic and screen audio at 0. Roles v2 only: on a legacy Roster the bits are unknown, never a deny (CORD-04 §2: SPEAK/VIDEO came to `@everyone` at the switch). `call-moderation.test.ts`, `call-room.test.ts` |
| 07 §7 | "nor video or a screen from one lacking VIDEO" | MUST | implemented | `src/lib/concord/call-moderation.ts:228-243`; `CallStage.tsx:119,230` | Camera tile and screen spotlight not rendered; screen audio silenced too. Roles v2 only, as above |
| 07 §7 | "ducks other speakers under one holding PRIORITY_SPEAKER" | MUST | implemented | `src/lib/concord/call-moderation.ts:250-264`; `src/services/call-room.ts:211-250` | Others at ×0.25 while a verified, unsilenced holder is an active speaker (LiveKit `activeSpeakers`) |
| 07 §7 | "A member under a Timeout… can't speak or show video" | MUST | implemented | `src/lib/concord/call-moderation.ts:228-243`; `concord-call.ts:667-710` | `timeoutsOf` on the live Guestbook, re-read every heartbeat, re-applied every 5 s; our own mic/camera refused while ours runs |
| 07 §7 | Directive kind 23314 with `p`/`do`/`to`/`vac`; verbs mute/unmute/deafen/undeafen/move/disconnect | MUST | implemented | `src/lib/concord/call-moderation.ts:70-101`; `kinds.ts:115` | Reader only: grimoire sends none (owner scope) |
| 07 §7 | Bits MUTE_MEMBERS/DEAFEN_MEMBERS/MOVE_MEMBERS, held "server-wide and strictly outrank the target" | MUST | implemented | `src/lib/concord/call-moderation.ts:38-45`; `roles-v2.ts:346` (`callDirectiveAuthority`) | v2: library `refoundAuthority(state, bit, target)` (server standing, no overwrite); legacy: server-scoped Roles only + `outranksMember`. A Channel overwrite's MUTE_MEMBERS confers nothing (test) |
| 07 §7 | Drop directive carrying `p`/`do`/`to` twice, or move without `to` | MUST | implemented | `src/lib/concord/call-moderation.ts:70-101` | Also a malformed `p`/`to` or an unknown verb |
| 07 §7 | Judge on arrival by Roster; honor while target in call; muted silent, deafened hears nothing, moved/disconnected leaves | MUST | implemented | `src/services/concord-call.ts:667-803`; `call-room.ts:139-152` | Roster read before the SFU connect, on every heartbeat and on every directive (coalesced); directives held until it reads. As target: mic off and refused (muted), nothing played (deafened), call left with a notice (moved/disconnected: not auto-joined to `to`, conservative) |
| 07 §7 | Ignore directive >60s ahead / >5min behind / >10s before target's `joined` | MUST | implemented | `src/lib/concord/call-moderation.ts:108-114,141-150`; `voice.ts:548` (`stayStart`) | Stay = earlier of the opening `joined`'s date and first heard, carried across heartbeats |
| 07 §7 | "Per target, the newest directive of each pair… decides, a tie keeping them muted" | MUST | implemented | `src/lib/concord/call-moderation.ts:141-200` | Tie keeps muted/deafened in either arrival order (test) |
| 07 §7 | Moderator "re-asserts its standing directives whenever their target rejoins" | MUST | n/a | — | Grimoire issues no directives |
| 07 §8 | iroh mesh, ALPN, codecs, "MUST decode VP8", "MUST NOT open a direct path without consent" | MUST | n/a | — | No p2p transport; presence rule covered above |
| 08 §1 | `message_expiration` seconds; "Absent, 0, or malformed means off — a reader MUST NOT guess a default" | MUST | implemented | `src/lib/concord/disappearing.ts:34-40` | `disappearing.test.ts:23-33` |
| 08 §1 | Editing it is a metadata edition under MANAGE_METADATA; older client carries field "through a rename untouched" | MUST | n/a | `src/lib/concord/types.ts:97` | Grimoire never edits community metadata |
| 08 §1 | "The timer governs Chat planes only"; Control/Guestbook/Rekey/Access never expire | MUST | implemented | `src/services/concord-expiry.ts:80-82`; `concord-rumor-store.ts:317-318` | `concord-expiry.test.ts:98` |
| 08 §2 | Sender "MUST attach the NIP-40 tag to every durable Chat-plane rumor", `created_at + message_expiration` | MUST | implemented | `src/lib/concord/send.ts:205-209`; `concord-adapter.ts:1005-1013`; `concord-outbox.ts:337-346` | Every chat seal goes via `buildChatSend` |
| 08 §2 | "outer kind-1059 wrap MUST carry the same tag with the same value" | MUST | implemented | `src/lib/concord/send.ts:221-225`; `stream.ts:174-181` | `send.test.ts:219` |
| 08 §2 | Kinds 5 and 1740 "MUST NOT carry the tag" | MUST | implemented | `src/lib/concord/disappearing.ts:43-46,86` | `send.test.ts:234`; 1740 never sent |
| 08 §2 | "Ephemeral kinds… carry nothing" | MUST | implemented | `src/services/concord-presence.ts:264` | Typing not sent |
| 08 §2 | Timer change "not retroactive"; "the tag as signed always governs" | MUST | implemented | `src/lib/concord/chat.ts:459`; `concord-adapter.ts:1009-1013` | Fold at send time only |
| 08 §3 | "MUST refuse an already-expired rumor at ingest — never store it" | MUST | implemented | `src/services/concord-rumor-store.ts:313-318`; `concord-wire-ingest.ts:152-155` | `concord-rumor-store.test.ts:134` |
| 08 §3 | "MUST NOT display an expired rumor, including one stored before its expiry passed" | MUST | implemented | `src/lib/concord/chat.ts:451-459`; `concord-rumor-store.ts:673,755` | `chat.test.ts:136`; unread counts skip too |
| 08 §3 | "SHOULD physically purge expired rumors from local storage on a periodic sweep" | SHOULD | partial | `src/services/concord-expiry.ts:31,50-102`; `useConcordDissolved.ts:46` | Only runs while a Concord community is open |
| 08 §3 | "readers judge by the rumor's copy alone" | MUST | implemented | `src/lib/concord/stream.ts:355,368`; `concord-rumor-store.ts:318` | `OpenedEvent.tags` = rumor tags |
| 08 §4 | Actor "SHOULD post one notice into each Channel" after metadata edition | SHOULD | n/a | `src/lib/concord/disappearing.ts:5-7` | Grimoire never sets the timer |
| 08 §4 | Notice: kind 1740, channel binding, `["timer","<seconds>"]`, `"0"` = off | MUST | implemented | `src/lib/concord/disappearing.ts:96-103`; `kinds.ts:53` | Reader side; `disappearing.test.ts:136-148` |
| 08 §4 | "A client renders it as an inline notice row… timestamped and attributed" | SHOULD | partial | `src/lib/concord/chat.ts:450,461-470,674`; `disappearing.ts:131-139` | `timerNotices` has no consumer outside `chat.ts`; never rendered |
| 08 §4 | Display "only if its author holds MANAGE_METADATA in the fold, and drops it otherwise" | MUST | implemented | `src/lib/concord/chat.ts:296-304,461-468`; `concord-adapter.ts:1262`, `concord-search.ts:85` | No test |
| 08 §4 | "metadata fold is always the authority; a missing notice changes nothing" | MUST | implemented | `src/lib/chat/adapters/concord-adapter.ts:1013` | Timer read from fold only |
| 08 Reg. | 1740 is a Chat-plane rumor kind | rule | implemented | `src/lib/concord/kinds.ts:53`; `concord-rumor-store.ts:458` | |
