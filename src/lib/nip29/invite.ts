/**
 * NIP-29 invite codes on a group reference: `naddr1…?invite=<code>`.
 *
 * "Since the bech32 charset doesn't include `?`, everything before the `?` is
 * still a valid identifier on its own" — so the suffix is split off before the
 * naddr is decoded, and anything in it this client does not understand is
 * ignored rather than failing the whole reference.
 */

export interface InviteReference {
  /** The reference with the suffix removed — what the decoder is given. */
  identifier: string;
  /** The code for the `code` tag of the `kind:9021` join request. */
  invite?: string;
}

export function splitInvite(input: string): InviteReference {
  const at = input.indexOf("?");
  if (at < 0) return { identifier: input };
  const identifier = input.slice(0, at);
  let invite: string | undefined;
  try {
    invite =
      new URLSearchParams(input.slice(at + 1)).get("invite") || undefined;
  } catch {
    invite = undefined;
  }
  return invite ? { identifier, invite } : { identifier };
}
