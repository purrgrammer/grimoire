/**
 * How a Concord Nickname (CORD-04 §10) is DISPLAYED, as opposed to folded.
 *
 * The fold (`nicknamesOf`) already applies the spec's reader rules: a control
 * character (`Cc`) drops the name, one past 32 scalar values is cut. What a
 * renderer adds is impersonation hygiene the spec leaves to the client — it
 * asks only that "who they are stays one look away":
 *
 * - invisible format characters (`Cf`: bidi overrides, zero-width joiners)
 *   are stripped, so a name can't reorder itself or pass for another by an
 *   invisible difference;
 * - whitespace runs collapse to one space and the ends are trimmed;
 * - EVERY nickname is shown with a key tag: a prefix of the member's key,
 *   rendered as its own styled element. Text inside a name can imitate
 *   text (a look-alike letter from another alphabet defeats any string
 *   comparison), but plain-text nickname content can never produce that
 *   element, so the tag is the one part of the name a member can't choose;
 * - the tag is 8 hex, always: a key ground to match it takes ~4 billion
 *   tries. It does not depend on detecting a collision, which a look-alike
 *   letter from another alphabet would evade;
 * - `collides` (NFKC, case-folded) is still reported for callers.
 */

export interface DisplayNickname {
  /** The sanitized nickname, rendered as plain text. */
  text: string;
  /** Key prefix rendered beside it as a separate element; never part of `text`. */
  tag: string;
  /** Another member of this community shows the same name. */
  collides: boolean;
}

export type NicknameLookup = (pubkey: string) => DisplayNickname | undefined;

/** Strip `Cf`, collapse whitespace, trim. */
export function sanitizeNickname(name: string): string {
  return name
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** What two names are compared by: compatibility-normalized, case-folded. */
function sameness(text: string): string {
  return text.normalize("NFKC").toLocaleLowerCase();
}

/** Build the per-community lookup a `NicknameProvider` hands to `UserName`. */
export function buildNicknameLookup(
  nicknames: Record<string, string> | undefined,
): NicknameLookup | null {
  if (!nicknames) return null;
  const clean = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const [pubkey, raw] of Object.entries(nicknames)) {
    const text = sanitizeNickname(raw);
    if (!text) continue;
    clean.set(pubkey, text);
    const key = sameness(text);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  if (clean.size === 0) return null;
  const out = new Map<string, DisplayNickname>();
  for (const [pubkey, text] of clean) {
    const collides = (seen.get(sameness(text)) ?? 0) > 1;
    out.set(pubkey, {
      text,
      // Always 8 hex (~4 billion tries to grind): collision detection can't
      // be relied on to widen it, since a look-alike letter evades it.
      tag: pubkey.slice(0, 8),
      collides,
    });
  }
  return (pubkey) => out.get(pubkey);
}
