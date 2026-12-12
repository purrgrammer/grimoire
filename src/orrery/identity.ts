/** An npub, or a NIP-05 address: `name@domain` or a bare domain. */
export function looksLikeIdentity(value: string): boolean {
  const text = value.trim();
  if (/^npub1[a-z0-9]{20,}$/.test(text)) return true;
  return /^([\w.+-]+@)?[\w-]+(\.[\w-]+)+$/.test(text);
}
