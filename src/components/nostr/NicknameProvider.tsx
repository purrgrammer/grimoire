import { useMemo, type ReactNode } from "react";

import { NicknameContext } from "@/components/nostr/nickname-context";
import { buildNicknameLookup } from "@/lib/concord/nickname-display";

/** Supplies one Concord community's Nicknames to every `UserName` below. */
export function NicknameProvider({
  nicknames,
  children,
}: {
  nicknames: Record<string, string> | undefined;
  children: ReactNode;
}) {
  const lookup = useMemo(() => buildNicknameLookup(nicknames), [nicknames]);
  return (
    <NicknameContext.Provider value={lookup}>
      {children}
    </NicknameContext.Provider>
  );
}
