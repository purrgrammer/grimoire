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
 * - two members whose names read the same (NFKC, case-insensitive) are both
 *   shown with a short key suffix, so neither passes for the other; a name
 *   that imitates a suffixed name is suffixed in turn.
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
  const suffixed = (text: string, pubkey: string) =>
    `${text} (${pubkey.slice(0, 4)})`;
  const out = new Map<string, DisplayNickname>();
  for (const [pubkey, text] of clean) {
    const collides = (seen.get(sameness(text)) ?? 0) > 1;
    out.set(pubkey, {
      text: collides ? suffixed(text, pubkey) : text,
      collides,
    });
  }
  // A suffix is only proof if nobody can type one. A name chosen to READ like
  // another member's suffixed name ("Mod (aaaa)") collides with what is shown,
  // not with what was typed, so check the final text too: whoever shows the
  // same as someone legitimately suffixed gets their own suffix as well.
  const shown = new Map<string, string[]>();
  for (const [pubkey, d] of out) {
    const key = sameness(d.text);
    shown.set(key, [...(shown.get(key) ?? []), pubkey]);
  }
  for (const group of shown.values()) {
    if (group.length < 2) continue;
    for (const pubkey of group) {
      const d = out.get(pubkey)!;
      if (d.collides) continue; // legitimately suffixed with its own key
      out.set(pubkey, { text: suffixed(d.text, pubkey), collides: true });
    }
  }
  return (pubkey) => out.get(pubkey);
}
