import { Label } from "@/components/ui/label";
import {
  activeGroupFlags,
  GROUP_FLAG_HINTS,
  type GroupFlags,
} from "@/lib/nip29/flags";

/**
 * A NIP-29 group's access flags in the chat header, as ONE label: the first
 * flag and how many more. Four labels do not fit beside a title on a phone —
 * they crushed it and ran under the member count — and the header is one line.
 * The full list, with what each means, is the tooltip and the accessible name.
 *
 * Renders nothing for a group that set none, which is most of them and every
 * other protocol.
 */
export function GroupFlagLabels({ flags }: { flags: GroupFlags | undefined }) {
  const active = activeGroupFlags(flags);
  if (active.length === 0) return null;
  const meaning = active
    .map((flag) => `${flag}: ${GROUP_FLAG_HINTS[flag]}`)
    .join("\n");
  return (
    <Label size="sm" className="flex-shrink-0" title={meaning}>
      <span className="sr-only">Group access: {active.join(", ")}</span>
      <span aria-hidden>
        {active[0]}
        {active.length > 1 && ` +${active.length - 1}`}
      </span>
    </Label>
  );
}
