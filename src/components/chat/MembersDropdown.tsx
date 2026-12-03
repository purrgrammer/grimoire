import { useState } from "react";
import { UserPlus, Users2, UserX } from "lucide-react";
import { Virtuoso } from "react-virtuoso";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { UserName } from "@/components/nostr/UserName";
import { Label } from "@/components/ui/label";
import type { Participant } from "@/types/chat";
import { groupParticipants } from "./participant-order";

/**
 * What a moderator can do from the member list. Present only for a reader the
 * group lists as staff; the relay is what actually allows or refuses.
 */
export interface MemberModeration {
  /** The reader, who is not offered their own removal — that is `/leave`. */
  self?: string;
  /** Resolves true when the relay accepted, which clears the input. */
  onAdd: (input: string) => Promise<boolean>;
  onRemove: (pubkey: string) => void;
}

interface MembersDropdownProps {
  participants: Participant[];
  moderation?: MemberModeration;
}

/**
 * The people in a conversation, staff first.
 *
 * Headings are rows in the same virtualized list rather than sections around
 * it: the list is 300px over a membership that can run to thousands, so a
 * section that rendered its own children would be the one part of the dropdown
 * that is not virtualized.
 */
export function MembersDropdown({
  participants,
  moderation,
}: MembersDropdownProps) {
  const rows = groupParticipants(participants);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="flex items-center gap-1 px-1 text-muted-foreground hover:text-foreground transition-colors">
          <Users2 className="size-3" />
          <span className="text-xs">{participants.length}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          Members ({participants.length})
        </div>
        {moderation && <AddMember onAdd={moderation.onAdd} />}
        <div style={{ height: "300px" }}>
          <Virtuoso
            data={rows}
            itemContent={(_index, row) =>
              row.type === "heading" ? (
                <div className="px-2 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {row.label} — {row.count}
                </div>
              ) : (
                <MemberRow
                  participant={row.participant}
                  onRemove={
                    moderation && row.participant.pubkey !== moderation.self
                      ? moderation.onRemove
                      : undefined
                  }
                />
              )
            }
            style={{ height: "100%" }}
          />
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Add a member by key (`kind:9000`). Hex, npub or nprofile. */
function AddMember({ onAdd }: { onAdd: (input: string) => Promise<boolean> }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value.trim() || busy) return;
    setBusy(true);
    const added = await onAdd(value);
    setBusy(false);
    if (added) setValue("");
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-1 px-2 pb-1.5">
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        // The menu's typeahead would otherwise eat every keystroke.
        onKeyDown={(e) => e.stopPropagation()}
        placeholder="Add member: npub or hex"
        aria-label="Add member"
        className="h-7 min-w-0 flex-1 rounded border bg-background px-2 text-xs outline-none focus:border-primary"
      />
      <button
        type="submit"
        disabled={!value.trim() || busy}
        aria-label="Add member to group"
        className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-40"
      >
        <UserPlus className="size-3.5" />
      </button>
    </form>
  );
}

/** One person. The bot mark rides along inside `UserName`. */
function MemberRow({
  participant,
  onRemove,
}: {
  participant: Participant;
  onRemove?: (pubkey: string) => void;
}) {
  return (
    <div className="group flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-muted/50 transition-colors">
      <UserName
        pubkey={participant.pubkey}
        className="text-sm truncate flex-1 min-w-0"
      />
      {participant.role && participant.role !== "member" && (
        <Label
          size="sm"
          className="max-w-[55%] truncate"
          title={roleTitle(participant)}
        >
          {roleLabel(participant)}
        </Label>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={() => onRemove(participant.pubkey)}
          aria-label="Remove from group"
          title="Remove from group"
          className="shrink-0 text-muted-foreground hover:text-destructive"
        >
          <UserX className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/**
 * What the role label reads: the protocol's own names when it gave any (a
 * NIP-29 relay's `ceo, gardener`), the coarse rank otherwise.
 */
function roleLabel(participant: Participant): string | undefined {
  return participant.roles?.length
    ? participant.roles.map((role) => role.name).join(", ")
    : participant.role;
}

/** The relay's description of each role, where it published one. */
function roleTitle(participant: Participant): string | undefined {
  const described = (participant.roles ?? []).filter((r) => r.description);
  return described.length > 0
    ? described.map((r) => `${r.name}: ${r.description}`).join("\n")
    : undefined;
}
