/**
 * NIP-29 subgroups — the parent/child links on `kind:39000`, and the order a
 * list of groups takes when they are followed.
 *
 * A subgroup is an ordinary group whose metadata carries one `parent` tag
 * naming another group's `d`; a parent lists its children as ordered `child`
 * tags. The tree is scoped to ONE relay — a group id means nothing across
 * relays — and it is display structure only: "Nothing is inherited across the
 * parent-child link", neither membership nor admin roles.
 */

import type { NostrEvent } from "@/types/nostr";
import type { RelayInformation } from "@/types/nip11";

export interface GroupLinks {
  /** The `d` of this group's parent, if it has one. */
  parent?: string;
  /** This group's children, in the order the relay lists them. */
  children: string[];
}

/** The links a `kind:39000` declares. */
export function groupLinks(metadata: NostrEvent | undefined): GroupLinks {
  if (!metadata) return { children: [] };
  const self = metadata.tags.find((t) => t[0] === "d")?.[1];
  // "At most one parent tag" — a second is ignored rather than trusted, and a
  // group naming itself is the cycle relays MUST reject.
  const parent = metadata.tags.find((t) => t[0] === "parent" && t[1])?.[1];
  const children: string[] = [];
  for (const tag of metadata.tags) {
    if (tag[0] !== "child" || !tag[1] || tag[1] === self) continue;
    if (!children.includes(tag[1])) children.push(tag[1]);
  }
  return {
    ...(parent && parent !== self ? { parent } : {}),
    children,
  };
}

/** Whether a relay advertises subgroups: `nip29: { subgroups: true }`. */
export function relaySupportsSubgroups(
  info: RelayInformation | null | undefined,
): boolean {
  return info?.nip29?.subgroups === true;
}

export interface TreeRow<T> {
  group: T;
  /** 0 for a root; one more per ancestor that is also in the list. */
  depth: number;
}

/**
 * Lay a flat list of groups out as a tree.
 *
 * Only what is IN the list is arranged: a group whose parent the reader has
 * not listed stays a root, because the parent is not theirs to show — and
 * being in a child grants nothing in the parent, so there is no reason to
 * suggest it. Roots keep the order they arrived in (recency, upstream);
 * children take the order of their parent's `child` tags, and one the parent
 * does not list — a relay that has not regenerated the parent yet — follows
 * them in arrival order.
 *
 * The child's own `parent` tag decides WHERE it hangs; the parent's `child`
 * tags only decide the order. Relay content is untrusted, so a cycle is
 * broken by visiting each group once: whatever a walk from the roots cannot
 * reach is appended as roots, never dropped.
 */
export function arrangeGroupTree<
  T extends { groupId: string; relayUrl: string },
>(
  groups: readonly T[],
  linksOf: (group: T) => GroupLinks | undefined,
): TreeRow<T>[] {
  const key = (relayUrl: string, groupId: string) =>
    `${relayUrl.replace(/\/$/, "")}'${groupId}`;
  const listed = new Map<string, T>();
  for (const group of groups)
    listed.set(key(group.relayUrl, group.groupId), group);

  const parentKey = (group: T): string | undefined => {
    const parent = linksOf(group)?.parent;
    if (!parent) return undefined;
    const k = key(group.relayUrl, parent);
    return listed.has(k) ? k : undefined;
  };

  const childrenOf = new Map<string, T[]>();
  const roots: T[] = [];
  for (const group of groups) {
    const parent = parentKey(group);
    if (!parent) {
      roots.push(group);
      continue;
    }
    const siblings = childrenOf.get(parent) ?? [];
    siblings.push(group);
    childrenOf.set(parent, siblings);
  }

  const rows: TreeRow<T>[] = [];
  const placed = new Set<string>();
  const place = (group: T, depth: number) => {
    const k = key(group.relayUrl, group.groupId);
    if (placed.has(k)) return;
    placed.add(k);
    rows.push({ group, depth });
    const children = childrenOf.get(k);
    if (!children) return;
    const order = linksOf(group)?.children ?? [];
    const rank = (child: T) => {
      const at = order.indexOf(child.groupId);
      return at < 0 ? order.length : at;
    };
    // Stable, so children the parent does not list keep arrival order.
    for (const child of [...children].sort((a, b) => rank(a) - rank(b))) {
      place(child, depth + 1);
    }
  };
  for (const root of roots) place(root, 0);
  // A cycle has no root to start from.
  for (const group of groups) place(group, 0);
  return rows;
}
