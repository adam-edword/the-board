import type { BoardSettings } from "@/lib/settings";

// how many games from each league, from admin > settings. each league gets its
// target (or what espn has, if fewer). with fill_short on, the game count comes
// first and a short league's spots go to the others (army-navy week, january);
// off, the targets are maximums and the board comes out smaller.
export type Shape = { cfb: number; nfl: number };

export function boardShape(avail: Shape, s: Pick<BoardSettings, "games_per_week" | "leagues" | "fill_short">): Shape {
  const keys = [["cfb", "ncaaf"], ["nfl", "nfl"]] as const;
  const shape: Shape = { cfb: 0, nfl: 0 };
  for (const [k, l] of keys) shape[k] = s.leagues[l].on ? Math.min(s.leagues[l].target, avail[k]) : 0;
  // biggest leagues first, for trimming and filling
  const order = [...keys].sort((a, b) => s.leagues[b[1]].target - s.leagues[a[1]].target);
  const total = () => shape.cfb + shape.nfl;
  // targets add up to more than the game count: trim the smaller leagues first
  for (const [k] of [...order].reverse()) while (total() > s.games_per_week && shape[k] > 0) shape[k]--;
  if (s.fill_short) {
    for (const [k, l] of order) {
      if (!s.leagues[l].on) continue;
      shape[k] += Math.min(s.games_per_week - total(), avail[k] - shape[k]);
    }
  }
  return shape;
}
