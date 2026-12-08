"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// once a season ends, the first time each person opens the board it takes them
// to the champion screen. after that it's a normal board (app/season/[year]).
export function SeasonTakeover({ season }: { season: number }) {
  const router = useRouter();
  useEffect(() => {
    try {
      if (localStorage.getItem(`season-seen-${season}`)) return;
    } catch {
      return;
    }
    router.push(`/season/${season}`);
  }, [season, router]);
  return null;
}
