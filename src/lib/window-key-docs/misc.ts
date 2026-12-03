import type { WindowKeyDocs } from "./types";

/**
 * Documentation, tools and system windows. Keyed by appId.
 *
 * Absent on purpose: `settings` and `zap` are forms, `nsite` and `app` are
 * sandboxed frames that own their keys.
 */
export const MISC_KEY_DOCS: Record<string, WindowKeyDocs> = {
  nips: {
    items: "NIPs (also from the search field)",
    open: "Open the selected NIP",
    copy: "Copy the selected NIP's name (NIP-01)",
  },
  nip: {
    copy: "Copy the NIP's markdown",
  },
  kinds: {
    items: "kinds (also from the search field)",
    open: "Open the selected kind",
    copy: "Copy the selected kind's number",
  },
  kind: {
    copy: "Copy the kind number",
  },
  man: {
    items: "commands (in the help index)",
    open: "Open the selected command's manual",
  },
  encode: {
    copy: "Copy the encoded identifier",
  },
  decode: {
    copy: "Copy the identifier (never a private key)",
  },
  debug: {
    copy: "Copy the application state",
  },
};
