import { createContext, useContext } from "react";

/**
 * The composer's live gate (`ChatProtocolAdapter.composerGate$`), for the
 * parts of an open room that must follow it (the private-zap menu item).
 *
 * A context, not a new `conversation` object: the timeline subscribes by
 * conversation identity, and replacing it whenever the gate moves would
 * drop the room's live re-reads.
 */
export const ComposerGateContext = createContext<
  { notice?: string; withholdPrivateZaps?: boolean } | undefined
>(undefined);

export function useComposerGate() {
  return useContext(ComposerGateContext);
}
