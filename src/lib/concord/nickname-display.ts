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
 * - two members whose names read the same, case-insensitively, are both
 *   shown with a short key suffix, so neither passes for the other.
 */

export interface DisplayNickname {
  /** The text to render, sanitized, suffixed on a collision. */
  text: string;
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
    const key = text.toLocaleLowerCase();
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  if (clean.size === 0) return null;
  const out = new Map<string, DisplayNickname>();
  for (const [pubkey, text] of clean) {
    const collides = (seen.get(text.toLocaleLowerCase()) ?? 0) > 1;
    out.set(pubkey, {
      text: collides ? `${text} (${pubkey.slice(0, 4)})` : text,
      collides,
    });
  }
  return (pubkey) => out.get(pubkey);
}
