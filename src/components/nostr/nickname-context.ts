import { createContext, useContext } from "react";

import type {
  DisplayNickname,
  NicknameLookup,
} from "@/lib/concord/nickname-display";

/**
 * Concord Nicknames for one community's own views (CORD-04 §10).
 *
 * Opt-in by construction: the default is `null`, and `UserName` renders a
 * nickname only when a `NicknameProvider` above it supplies one. Only the
 * Concord chat view mounts a provider, so every other window renders names
 * exactly as before, and a community's nicknames can't reach another view.
 */
export const NicknameContext = createContext<NicknameLookup | null>(null);

/** The nickname this community shows for `pubkey`, if a provider supplies one. */
export function useNickname(pubkey: string): DisplayNickname | undefined {
  return useContext(NicknameContext)?.(pubkey);
}
