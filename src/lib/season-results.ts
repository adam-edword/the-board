import "server-only";
import { createClient } from "@/lib/supabase/server";
import { getMembers, getSeasonData } from "@/lib/data";
import { seasonStats, type PlayerStats } from "@/lib/stats";
import { pickIsRight, pointsFor } from "@/lib/format";
import type { Game, Profile } from "@/lib/types";

// everything the end-of-season screen shows: both champions, the podium,
// each person's own season, and the awards row.

export type Standing = { member: Profile; points: number; correct: number; decided: number; weekWins: number };
export type Award = { title: string; member: Profile; detail: string };
export type YourSeason = {
  rank: number;
  of: number;
  points: number;
  correct: number;
  decided: number;
  bestWeek: { label: string; points: number } | null;
  coin: { w: number; l: number; t: number };
  championPicks: { league: string; team: string; result: "won" | "lost" | "pending" }[];
};
export type SeasonResults = {
  season: number;
  final: boolean; // every week played and every title decided (or a newer season started)
  grand: Standing[]; // champion(s): ties share it
  regular: Standing[];
  podium: Standing[]; // top 3 for the whole season (grand standings)
  standings: Standing[];
  awards: Award[];
  you: YourSeason | null;
};

// each sport's regular season ends on its own: bowls, playoff games and the
// super bowl are postseason, everything else (conference championships
// included, espn files them that way) counts toward the regular season title
const isPostseason = (g: Game) => /playoff|bowl/i.test(g.note ?? "");

/** standings counting only regular season games (the regular season title race) */
export function regularSeasonStats({ weeks, games, picks, adjustments }: Awaited<ReturnType<typeof getSeasonData>>, members: Profile[]) {
  const regularGames = games.filter((g) => !isPostseason(g));
  const regularGameIds = new Set(regularGames.map((g) => g.id));
  const regularIds = new Set(regularGames.map((g) => g.week_id));
  return seasonStats(
    weeks.filter((w) => regularIds.has(w.id)),
    regularGames,
    picks.filter((p) => regularGameIds.has(p.game_id)),
    // flat week scores (late-join backfills) go with any week that had regular season games
    adjustments.filter((a) => regularIds.has(a.week_id) && !a.champion),
    members,
  );
}

/** any bowl or playoff game on the board yet */
export const hasPostseason = (games: Game[]) => games.some(isPostseason);

export async function getSeasonResults(season: number, meId: string, newestSeason: number): Promise<SeasonResults | null> {
  const [data, members] = await Promise.all([getSeasonData(season), getMembers()]);
  const { weeks, games, picks, adjustments } = data;
  if (!weeks.length) return null;
  const humans = members.filter((m) => !m.is_bot);
  const byId = new Map(members.map((m) => [m.id, m]));

  const all = seasonStats(weeks, games, picks, adjustments, members);
  const regular = regularSeasonStats(data, members);

  const table = (stats: Map<string, PlayerStats>) =>
    humans
      .map((m) => {
        const s = stats.get(m.id)!;
        return { member: m, points: s.points, correct: s.correct, decided: s.decided, weekWins: s.weekWins };
      })
      .sort((a, b) => b.points - a.points || b.weekWins - a.weekWins || a.member.name.localeCompare(b.member.name));
  const standings = table(all);
  const regularTable = table(regular);
  const top = (t: Standing[]) => (t.length && t[0].points > 0 ? t.filter((r) => r.points === t[0].points) : []);

  // over once every game is final and every champion pick is settled, or a newer season exists
  const supabase = await createClient();
  const [{ data: races }, { data: champPicks }] = await Promise.all([
    supabase.from("champion_races").select("league, teams, winner_abbr").eq("season", season),
    supabase.from("champion_picks").select("user_id, league, team_abbr").eq("season", season),
  ]);
  const allFinal = games.length > 0 && games.every((g) => g.status === "post" || g.status === "void");
  const racesDone = (races ?? []).every((r) => r.winner_abbr);
  const final = season < newestSeason || (allFinal && racesDone && (races ?? []).length > 0);

  return {
    season,
    final,
    grand: top(standings),
    regular: top(regularTable),
    podium: standings.slice(0, 3),
    standings,
    awards: awards(games, picks, members, all),
    you: yourSeason(meId, standings, all, weeks, races ?? [], champPicks ?? [], byId),
  };
}

function yourSeason(
  meId: string,
  standings: Standing[],
  stats: Map<string, PlayerStats>,
  weeks: { id: number; label: string }[],
  races: { league: string; teams: { abbr: string; name: string }[]; winner_abbr: string | null }[],
  champPicks: { user_id: string; league: string; team_abbr: string }[],
  byId: Map<string, Profile>,
): YourSeason | null {
  const idx = standings.findIndex((r) => r.member.id === meId);
  const s = stats.get(meId);
  if (idx < 0 || !s || !byId.has(meId)) return null;
  const best = [...s.weeks].filter((w) => w.played).sort((a, b) => b.points - a.points)[0];
  const label = best ? weeks.find((w) => w.id === best.week.id)?.label ?? null : null;
  return {
    rank: standings.filter((r) => r.points > standings[idx].points).length + 1,
    of: standings.length,
    points: s.points,
    correct: s.correct,
    decided: s.decided,
    bestWeek: best && label ? { label, points: best.points } : null,
    coin: s.vsCoin,
    championPicks: champPicks
      .filter((p) => p.user_id === meId)
      .map((p) => {
        const race = races.find((r) => r.league === p.league);
        const team = race?.teams.find((t) => t.abbr === p.team_abbr)?.name ?? p.team_abbr;
        return {
          league: p.league === "nfl" ? "super bowl" : "national championship",
          team: team.toLowerCase(),
          result: !race?.winner_abbr ? "pending" : race.winner_abbr === p.team_abbr ? "won" : "lost",
        };
      }),
  };
}

// the awards row: a few fun superlatives, each skipped when nobody earns it
function awards(
  games: Game[],
  picks: { user_id: string; game_id: number; side: "home" | "away"; auto?: boolean }[],
  members: Profile[],
  stats: Map<string, PlayerStats>,
): Award[] {
  const humans = members.filter((m) => !m.is_bot);
  const humanIds = new Set(humans.map((m) => m.id));
  const byGame = new Map(games.map((g) => [g.id, g]));
  const out: Award[] = [];

  // call of the year: the right pick the fewest people made (at least 4 on the game)
  let call: { g: Game; who: string; share: number } | null = null;
  const perGame = new Map<number, typeof picks>();
  for (const p of picks) if (humanIds.has(p.user_id) && !p.auto) (perGame.get(p.game_id) ?? perGame.set(p.game_id, []).get(p.game_id)!).push(p);
  for (const [gid, ps] of perGame) {
    const g = byGame.get(gid);
    if (!g || g.status !== "post" || !g.winner || g.winner === "tie" || ps.length < 4) continue;
    const right = ps.filter((p) => pickIsRight(g, p.side));
    if (!right.length) continue;
    const share = right.length / ps.length - pointsFor(g) * 0.001; // bigger games win ties
    if (!call || share < call.share) call = { g, who: right[0].user_id, share };
  }
  if (call) {
    const m = members.find((x) => x.id === call.who)!;
    const won = call.g.winner === "home" ? call.g.home_name : call.g.away_name;
    const lost = call.g.winner === "home" ? call.g.away_name : call.g.home_name;
    const many = (perGame.get(call.g.id) ?? []).filter((p) => pickIsRight(call.g, p.side)).length;
    out.push({ title: "call of the year", member: m, detail: `${many === 1 ? "only one" : `one of ${many}`} with ${won.toLowerCase()} over ${lost.toLowerCase()}` });
  }

  // most contrarian: went against the group the most and still hit often
  const contra = humans
    .map((m) => ({ m, c: stats.get(m.id)!.contrarian }))
    .filter((x) => x.c.picks >= 5)
    .sort((a, b) => b.c.picks - a.c.picks)[0];
  if (contra) out.push({ title: "most contrarian", member: contra.m, detail: `against the group ${contra.c.picks} times, right on ${contra.c.wins}` });

  // the coin's favorite victim
  const victim = humans
    .filter((m) => !m.is_ai)
    .map((m) => ({ m, l: stats.get(m.id)!.vsCoin.l }))
    .sort((a, b) => b.l - a.l)[0];
  if (victim && victim.l > 0) out.push({ title: "the coin's favorite victim", member: victim.m, detail: `lost to a coin flip ${victim.l} week${victim.l === 1 ? "" : "s"}` });

  // hottest streak: most right picks in a row, in kickoff order, their own picks only
  const sorted = [...games].filter((g) => g.status === "post" && g.winner).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  let hot: { m: Profile; n: number } | null = null;
  for (const m of humans) {
    const mine = new Map(picks.filter((p) => p.user_id === m.id && !p.auto).map((p) => [p.game_id, p.side]));
    let run = 0, best = 0;
    for (const g of sorted) {
      const side = mine.get(g.id);
      if (!side) continue;
      run = pickIsRight(g, side) ? run + 1 : 0;
      best = Math.max(best, run);
    }
    if (best > (hot?.n ?? 0)) hot = { m, n: best };
  }
  if (hot && hot.n >= 5) out.push({ title: "hottest streak", member: hot.m, detail: `${hot.n} right in a row` });

  // claude vs the group
  const ai = humans.find((m) => m.is_ai);
  if (ai) {
    const table = humans.map((m) => ({ id: m.id, pts: stats.get(m.id)!.points })).sort((a, b) => b.pts - a.pts);
    const rank = table.filter((r) => r.pts > (stats.get(ai.id)?.points ?? 0)).length + 1;
    const beat = table.filter((r) => r.id !== ai.id && r.pts < (stats.get(ai.id)?.points ?? 0)).length;
    out.push({ title: "claude vs the group", member: ai, detail: `finished ${ordinal(rank)}. beat ${beat} of ${table.length - 1} people` });
  }
  return out;
}

export function ordinal(n: number) {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * the most recent season that's over, if it ended within the last 45 days:
 * the board sends everyone to its champion screen once (season-takeover.tsx).
 */
export async function recentlyFinishedSeason(seasons: number[]): Promise<number | null> {
  const supabase = await createClient();
  for (const [i, season] of seasons.slice(0, 2).entries()) {
    const { data: weeks } = await supabase.from("weeks").select("id").eq("season", season);
    const ids = (weeks ?? []).map((w) => w.id);
    if (!ids.length) continue;
    const [{ data: games }, { data: races }] = await Promise.all([
      supabase.from("games").select("kickoff, status").in("week_id", ids),
      supabase.from("champion_races").select("winner_abbr").eq("season", season),
    ]);
    const list = games ?? [];
    if (!list.length) continue;
    const over =
      i > 0 || (list.every((g) => g.status === "post" || g.status === "void") && (races ?? []).length > 0 && (races ?? []).every((r) => r.winner_abbr));
    if (!over) continue;
    const last = Math.max(...list.map((g) => new Date(g.kickoff).getTime()));
    return Date.now() - last < 45 * 86_400_000 ? season : null;
  }
  return null;
}
