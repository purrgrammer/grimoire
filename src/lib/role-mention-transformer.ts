import { findAndReplace } from "applesauce-content/nast";
import type { Content, Root } from "applesauce-content/nast";

/** A Concord role mention as RichText renders it. */
export interface RoleMentionNode {
  type: "roleMention";
  name: string;
  color: number;
  notifies: boolean;
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Turns `@<name>` into a role-mention node for each Role a message honours
 * (CORD-03 §3): the text byte for byte, no case folding. Longest names first,
 * so "@Mods" never claims the front of "@Moderators".
 */
export function roleMentions(
  mentions: readonly { name: string; color: number; notifies: boolean }[],
) {
  const sorted = [...mentions]
    .filter((m) => m.name)
    .sort((a, b) => b.name.length - a.name.length);
  return () => (tree: Root) => {
    if (sorted.length === 0) return;
    const byName = new Map(sorted.map((m) => [m.name, m]));
    const pattern = new RegExp(
      `@(${sorted.map((m) => escape(m.name)).join("|")})`,
      "gu",
    );
    findAndReplace(tree, [
      [
        pattern,
        (_full: string, name: string) => {
          const m = byName.get(name);
          if (!m) return false;
          return {
            type: "roleMention",
            name: m.name,
            color: m.color,
            notifies: m.notifies,
          } as unknown as Content;
        },
      ],
    ]);
  };
}
