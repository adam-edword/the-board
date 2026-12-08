"use client";

import { useEffect } from "react";

// remembers that this person has seen the season's champion screen, so the
// board only sends them here once (see season-takeover.tsx)
export function SeenSeason({ season }: { season: number }) {
  useEffect(() => {
    try {
      localStorage.setItem(`season-seen-${season}`, "1");
    } catch {}
  }, [season]);
  return null;
}
