import type { WindowKeyDocs } from "./types";

/**
 * Chat, the composer and calls. Keyed by appId.
 *
 * `chat` is one appId and three windows — a conversation, the group list and
 * the browser — so its wording covers both halves of a list window: the keys
 * act on the messages, or on the conversation list once that is the half the
 * reader clicked or focused last.
 *
 * `post` is absent on purpose: it is a composer and a relay checklist, and
 * both own their keys.
 */
export const CHAT_KEY_DOCS: Record<string, WindowKeyDocs> = {
  chat: {
    items: "messages — or conversations, after clicking in a conversation list",
    open: "Open the selected message's thread, or the selected conversation",
    info: "Selected message's JSON",
    copy: "Copy the selected message's or conversation's ID, else the chat's",
    refresh:
      "Retry a conversation that failed to load, or refresh the browser's lists",
  },
  call: {
    items: "participants",
    open: "Open the selected participant's profile",
    copy: "Copy the selected participant's npub, else the room's ID",
  },
};
