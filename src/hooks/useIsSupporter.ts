/**
 * Hook to check if a user is a Grimoire supporter
 */

import { useLiveQuery } from "dexie-react-hooks";
import { useState, useEffect } from "react";
import supportersService from "@/services/supporters";
import db from "@/services/db";

/**
 * Check if a pubkey belongs to a Grimoire supporter
 * @param pubkey - User's hex public key
 * @returns Object with supporter status and premium status
 */
export function useIsSupporter(pubkey: string | undefined): {
  isSupporter: boolean;
  isPremiumSupporter: boolean;
} {
  // Get all unique supporter pubkeys reactively from DB
  const supporterPubkeys = useLiveQuery(
    () => db.grimoireZaps.orderBy("senderPubkey").uniqueKeys(),
    [],
  );

  // Stored against the pubkey it was checked for, so a slow answer for a
  // previous pubkey can never badge this one.
  const [premium, setPremium] = useState<{
    pubkey: string;
    isPremium: boolean;
  } | null>(null);

  // Convert to Set for efficient lookup
  const supporters = supporterPubkeys
    ? new Set(supporterPubkeys as string[])
    : new Set<string>();

  // Check premium status async
  useEffect(() => {
    if (!pubkey || !supporters.has(pubkey)) return;

    let cancelled = false;
    supportersService.isPremiumSupporter(pubkey).then((isPremium) => {
      if (!cancelled) setPremium({ pubkey, isPremium });
    });
    return () => {
      cancelled = true;
    };
  }, [pubkey, supporters.size]); // Use supporters.size to avoid Set equality issues

  if (!pubkey) {
    return { isSupporter: false, isPremiumSupporter: false };
  }

  const isSupporter = supporters.has(pubkey);
  return {
    isSupporter,
    isPremiumSupporter:
      isSupporter && premium?.pubkey === pubkey && premium.isPremium,
  };
}
