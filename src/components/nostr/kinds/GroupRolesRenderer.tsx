/**
 * NIP-29 `kind:39003` — the roles a group's relay supports.
 *
 * Relay-signed and tag-only: the `d` is the group and each `role` tag is a
 * name with an optional description. The names are the relay's own, so they
 * are shown as written; what a role may DO is relay policy the event does not
 * state, and nothing here pretends otherwise.
 */

import { Shield } from "lucide-react";
import { getTagValue } from "applesauce-core/helpers";

import { Label } from "@/components/ui/label";
import { parseGroupRoles } from "@/lib/nip29/roles";
import type { NostrEvent } from "@/types/nostr";
import { BaseEventContainer, ClickableEventTitle } from "./BaseEventRenderer";

export function GroupRolesRenderer({ event }: { event: NostrEvent }) {
  const groupId = getTagValue(event, "d") || "";
  const roles = parseGroupRoles(event);

  return (
    <BaseEventContainer event={event}>
      <div className="flex flex-col gap-1">
        <ClickableEventTitle event={event} className="font-semibold">
          <span className="flex items-center gap-1.5">
            <Shield className="size-3.5 shrink-0 text-muted-foreground" />
            {groupId}
          </span>
        </ClickableEventTitle>

        {roles.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This relay lists no roles.
          </p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {roles.map((role) => (
              <li key={role.name} className="flex items-baseline gap-2">
                <Label className="shrink-0">{role.name}</Label>
                {role.description && (
                  <span className="min-w-0 text-xs text-muted-foreground">
                    {role.description}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </BaseEventContainer>
  );
}
