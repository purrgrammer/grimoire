import { useProfile } from "@/hooks/useProfile";
import { getDisplayName } from "@/lib/nostr-utils";
import { cn } from "@/lib/utils";
import { useGrimoire } from "@/core/state";
import { isGrimoireMember } from "@/lib/grimoire-members";
import { BadgeCheck, Flame } from "lucide-react";
import { useIsSupporter } from "@/hooks/useIsSupporter";
import { EmojiText } from "./EmojiText";
import { BotMarker } from "./BotMarker";
import { useNickname } from "./nickname-context";

interface UserNameProps {
  pubkey: string;
  isMention?: boolean;
  className?: string;
  relayHints?: string[];
  /**
   * Render the name in the colour and weight of whatever it sits in.
   *
   * For lists where the name IS the row — the sidebar's conversations — rather
   * than a mention inside a body of text. There, accenting every row highlights
   * nothing: the colour is what the row uses to say "unread", and a name that
   * arrives already coloured takes that away. The badges stay, because they say
   * something about the person rather than about the name.
   */
  plain?: boolean;
}

/**
 * Component that displays a user's name from their Nostr profile
 * Shows placeholder derived from pubkey while loading or if no profile exists
 * Clicking opens the user's profile
 * Uses highlight color for the logged-in user (themeable orange)
 * Shows Grimoire members with elegant 2-color gradient styling and badge check:
 * - Orange→Amber gradient for logged-in member
 * - Violet→Fuchsia gradient for other members
 * - BadgeCheck icon that scales with username size
 * Shows Grimoire supporters (non-members who zapped):
 * - Premium supporters (2.1k+ sats/month): Flame badge in their username color
 * - Regular supporters: Yellow flame badge (no username color change)
 */
export function UserName({
  pubkey,
  isMention,
  className,
  relayHints,
  plain,
}: UserNameProps) {
  const { addWindow, state } = useGrimoire();
  const profile = useProfile(pubkey, relayHints);
  const isGrimoire = isGrimoireMember(pubkey);
  const { isSupporter, isPremiumSupporter } = useIsSupporter(pubkey);
  const displayName = getDisplayName(pubkey, profile);
  // A Concord community's Nickname for this member (CORD-04 §10), only where
  // that community's view provides one: everywhere else this is undefined
  // and the component renders exactly as it always has. The profile name and
  // a key prefix stay on hover, so who they are is one look away.
  const nickname = useNickname(pubkey);

  // Check if this is the logged-in user
  const isActiveAccount = state.activeAccount?.pubkey === pubkey;

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    addWindow("profile", { pubkey });
  };

  return (
    <span
      dir="auto"
      className={cn(
        "cursor-crosshair hover:underline hover:decoration-dotted inline-flex items-center gap-1 max-w-full whitespace-nowrap overflow-hidden",
        !plain && "font-semibold",
        className,
      )}
      onClick={handleClick}
      {...(nickname
        ? {
            title: `Nickname in this community · profile: ${displayName} (${pubkey.slice(0, 8)}…)`,
          }
        : {})}
    >
      <span
        className={cn(
          "truncate",
          plain
            ? undefined
            : isGrimoire
              ? isActiveAccount
                ? "bg-gradient-to-tr from-orange-400 to-amber-600 bg-clip-text text-transparent"
                : "bg-gradient-to-tr from-violet-500 to-fuchsia-600 bg-clip-text text-transparent"
              : isActiveAccount
                ? "text-highlight"
                : "text-accent",
        )}
      >
        {isMention ? "@" : null}
        {nickname ? (
          // Plain text: a nickname is untrusted relay content, so no custom
          // emoji or markup, and it stays on the same single truncated line.
          nickname.text
        ) : (
          <EmojiText text={displayName} emojis={profile?.emojis} />
        )}
      </span>
      {nickname && (
        // The key tag: its own element, outside the truncated name and styled
        // unlike any name, so no nickname text can reproduce it.
        <span
          className="shrink-0 rounded-sm border border-dotted border-muted-foreground/40 px-0.5 font-mono text-[0.7em] font-normal leading-none text-muted-foreground"
          aria-label={`key ${nickname.tag}`}
        >
          {nickname.tag}
        </span>
      )}
      {isGrimoire && (
        <BadgeCheck
          className={cn(
            "inline-block w-[1em] h-[1em]",
            isActiveAccount ? "text-amber-500" : "text-fuchsia-500",
          )}
        />
      )}
      <BotMarker pubkey={pubkey} />
      {!isGrimoire && isSupporter && (
        <Flame
          className={cn(
            "inline-block w-[0.85em] h-[0.85em]",
            isPremiumSupporter
              ? isActiveAccount
                ? "text-highlight fill-highlight"
                : "text-accent fill-accent"
              : "text-yellow-500 fill-yellow-500",
          )}
          aria-label={
            isPremiumSupporter
              ? "Premium Grimoire Supporter"
              : "Grimoire Supporter"
          }
        />
      )}
    </span>
  );
}
