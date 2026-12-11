import type { RoleMentionNode } from "@/lib/role-mention-transformer";

/**
 * A Concord role mention (CORD-03 §3): `@name` in the Role's colour. One that
 * doesn't notify (the Role isn't mentionable and the author lacks
 * MENTION_EVERYONE, CORD-04 §8) still reads as the Role's name, muted.
 */
export function RoleMention({ node }: { node: RoleMentionNode }) {
  const color = node.color
    ? `#${node.color.toString(16).padStart(6, "0").slice(-6)}`
    : undefined;
  return (
    <span
      className={
        node.notifies
          ? "rounded bg-primary/15 px-0.5 font-medium"
          : "rounded px-0.5 text-muted-foreground"
      }
      style={node.notifies && color ? { color } : undefined}
      title={
        node.notifies
          ? `Role @${node.name}: notifies its holders`
          : `Role @${node.name}: does not notify (not mentionable)`
      }
    >
      @{node.name}
    </span>
  );
}
