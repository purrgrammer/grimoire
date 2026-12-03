import type { WindowKeyDocs } from "./types";

/** Profiles, relays, the wallet and the list windows. Keyed by appId. */
export const LISTS_KEY_DOCS: Record<string, WindowKeyDocs> = {
  profile: {
    info: "Show the profile event's JSON",
    copy: "Copy the profile's ID (npub, or nprofile with its relays)",
  },
  relay: {
    copy: "Copy the relay's URL",
    refresh: "Fetch the relay's information document again",
  },
  conn: {
    items: "relays",
    open: "Open the selected relay",
    copy: "Copy the selected relay's URL",
  },
  spells: {
    items: "spells",
    open: "Run the selected spell",
    info: "JSON of the selected spell's event, when it has one",
    copy: "Copy the selected spell's event ID, when it is published",
  },
  spellbooks: {
    items: "spellbooks",
    open: "Load the selected spellbook",
    info: "JSON of the selected spellbook's event, when it has one",
    copy: "Copy the selected spellbook's event ID, when it is published",
  },
  wallet: {
    items: "transactions",
    open: "Open the selected transaction's details",
    info: "Selected transaction's details with its raw data",
    copy: "Copy the selected transaction's payment hash, or its invoice",
    refresh: "Refresh the balance and reload the transactions",
  },
  blossom: {
    items: "servers or files",
    open: "Open the selected file's details (file list)",
    copy: "Copy the selected server's or file's URL, else the one shown",
    refresh: "Check the servers again, or reload the file list",
  },
  apps: {
    items: "apps",
    open: "Run the selected app",
    copy: "Copy the selected app's address",
  },
};
