/**
 * The words that name a thing. Kept in one place because the accessible name
 * of an icon and the visible caption next to it must not drift apart.
 */
import type { AppIconState, AppKind, Capability, OrreryApp } from "./types";

export const KIND_LABEL: Record<AppKind, string> = {
  system: "built in",
  app: "app",
  site: "site",
};

/** "Mira's blog, site", plus whatever state a sighted person would see. */
export function appIconName(
  app: OrreryApp,
  options: { state?: AppIconState; badge?: number } = {},
): string {
  const parts = [app.name, KIND_LABEL[app.kind]];
  if (options.badge) parts.push(`${options.badge} new`);
  if (options.state === "loading") parts.push("opening");
  if (options.state === "broken") parts.push("couldn't be verified");
  return parts.join(", ");
}

/**
 * What a manifest asks for, in plain words. `readOnly` rewrites the one
 * capability a read-only sign-in cannot grant.
 */
export function capabilityWords(
  capability: Capability,
  readOnly: boolean,
): string {
  switch (capability) {
    case "read":
      return "Read public posts and profiles.";
    case "relays":
      return "Connect to the relays you use.";
    case "storage":
      return "Keep its own settings on this device.";
    case "post":
      return readOnly
        ? "It asks to post as you. You're signed in to read, so it can't."
        : "Post as you, after you approve each post.";
    case "own-address":
      return "Runs on its own address, apart from your other apps.";
  }
}

/** A date the way the reader's locale writes it. */
export function versionDate(unixSeconds: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(unixSeconds * 1000));
}
