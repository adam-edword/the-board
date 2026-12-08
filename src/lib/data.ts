import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Adjustment, Game, Pick, Profile, Week } from "@/lib/types";
import { seasonStats } from "@/lib/stats";
import { firstName } from "@/lib/format";
import type { Marker } from "@/lib/markers";

// everything on a profile. emails aren't stored or shown anywhere.
export const PROFILE_COLUMNS =
  "id, name, avatar_url, is_admin, approved, is_bot, is_ai, onboarded, marker_color, marker_font, created_at";

export const getMe = cache(async () => {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims?.sub;
  if (!uid) return null;
  const { data } = await supabase.from("profiles").select(PROFILE_COLUMNS).eq("id", uid).single();
  return (data as Profile | null) ?? null;
});

// weeks sort by their first kickoff (newest first), so a back-filled old week
// doesn't jump ahead of the current one. brand new weeks with no games go on top.
export async function getWeeks() {
  const supabase = await createClient();
  const { data } = await supabase.from("weeks").select("*, games(kickoff)");
  const start = (w: { games: { kickoff: string }[] }) =>
    w.games.length ? Math.min(...w.games.map((g) => new Date(g.kickoff).getTime())) : Infinity;
  return (data ?? [])
    .sort((a, b) => b.season - a.season || start(b) - start(a) || b.id - a.id)
    .map((w) => ({ id: w.id, season: w.season, label: w.label, created_at: w.created_at, auto_slate: w.auto_slate })) as Week[];
}

// marker colors other people already have (color -> their name, or null when
// the viewer can't see names yet). used to lock those colors in the pickers.
export async function getTakenColors() {
  const supabase = await createClient();
  const { data } = await supabase.rpc("taken_colors");
  const taken: Record<string, string | null> = {};
  for (const row of (data ?? []) as { color: string; name: string | null }[]) {
    // if two people share a color from before the lock, either name is fine
    taken[row.color] = row.name;
  }
  return taken;
}

// everyone else's marker, for the preview board in the marker pickers. empty
// until you're approved, since you can't see other people before that.
export async function getOtherMarkers(meId: string): Promise<Marker[]> {
  return (await getMembers())
    .filter((m) => m.id !== meId && m.onboarded)
    .map((m) => ({ id: m.id, name: firstName(m.name).toLowerCase(), color: m.marker_color, font: m.marker_font, bot: m.is_bot }));
}

// the ai player's one or two sentences on a week, if he's written them
export async function getAiSummary(weekId: number) {
  const supabase = await createClient();
  const { data } = await supabase.from("ai_summaries").select("summary").eq("week_id", weekId).maybeSingle();
  return data?.summary ?? null;
}

// newest first. the current season is the first one.
export async function getSeasons() {
  const weeks = await getWeeks();
  return [...new Set(weeks.map((w) => w.season))];
}

// whoever finished a season on top (ties share it). only for seasons that are
// over, i.e. a newer season has started.
export async function getChampions(season: number) {
  const [{ weeks, games, picks, adjustments }, members] = await Promise.all([getSeasonData(season), getMembers()]);
  const stats = seasonStats(weeks, games, picks, adjustments, members);
  const humans = members.filter((m) => !m.is_bot);
  const best = Math.max(0, ...humans.map((m) => stats.get(m.id)?.points ?? 0));
  return best > 0 ? { points: best, champs: humans.filter((m) => stats.get(m.id)?.points === best) } : null;
}

export async function getMembers() {
  const supabase = await createClient();
  const { data } = await supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("approved", true)
    .order("name");
  return (data ?? []) as Profile[];
}

export async function getWeekData(weekId: number) {
  const supabase = await createClient();
  const [games, picks, status, adjustments] = await Promise.all([
    supabase.from("games").select("*").eq("week_id", weekId).order("kickoff").order("id"),
    supabase.from("picks").select("user_id, game_id, side, updated_at, edited, auto, reason, games!inner(week_id)").eq("games.week_id", weekId),
    supabase.rpc("pick_status", { wid: weekId }),
    supabase.from("score_adjustments").select("user_id, week_id, points, correct, decided, edited, cfb_points, nfl_points, from_coin").eq("week_id", weekId),
  ]);
  return {
    games: (games.data ?? []) as Game[],
    picks: (picks.data ?? []).map(({ user_id, game_id, side, updated_at, edited, auto, reason }) => ({
      user_id,
      game_id,
      side,
      updated_at,
      edited,
      auto,
      reason,
    })) as Pick[],
    // who has picked what game, sides hidden
    picked: (status.data ?? []) as { user_id: string; game_id: number }[],
    adjustments: (adjustments.data ?? []) as Adjustment[],
  };
}

/** every visible pick + game for a season, for standings */
export async function getSeasonData(season: number) {
  const supabase = await createClient();
  const weeks = (await getWeeks()).filter((w) => w.season === season).reverse();
  const ids = weeks.map((w) => w.id);
  if (!ids.length) return { weeks: [] as Week[], games: [] as Game[], picks: [] as Pick[], adjustments: [] as Adjustment[] };
  const [{ data: games }, { data: adjustments }] = await Promise.all([
    supabase.from("games").select("*").in("week_id", ids),
    supabase.from("score_adjustments").select("user_id, week_id, points, correct, decided, edited, cfb_points, nfl_points, from_coin").in("week_id", ids),
  ]);

  // supabase caps a single response at 1000 rows, so page through a full season
  const picks: Pick[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data } = await supabase
      .from("picks")
      .select("user_id, game_id, side, edited, auto, games!inner(week_id)")
      .in("games.week_id", ids)
      .order("game_id")
      .order("user_id")
      .range(from, from + PAGE - 1);
    const rows = data ?? [];
    picks.push(...rows.map(({ user_id, game_id, side, edited, auto }) => ({ user_id, game_id, side, edited, auto }) as Pick));
    if (rows.length < PAGE) break;
  }

  // champion picks that came true count like a bonus in the week of the title
  // game (or the season's last week, if that game isn't on the board)
  const { data: races } = await supabase.from("champion_races").select("league, winner_abbr, points").eq("season", season).not("winner_abbr", "is", null);
  const bonuses: Adjustment[] = [];
  if (races?.length) {
    const { data: champPicks } = await supabase.from("champion_picks").select("user_id, league, team_abbr").eq("season", season);
    const lastWeek = weeks[weeks.length - 1];
    for (const r of races) {
      const titleWeek =
        (games ?? []).find((g) => g.big_game && /national championship|super bowl/i.test(g.note ?? "") && g.league === r.league)?.week_id ?? lastWeek?.id;
      if (!titleWeek) continue;
      for (const p of champPicks ?? []) {
        if (p.league !== r.league || p.team_abbr !== r.winner_abbr) continue;
        bonuses.push({
          user_id: p.user_id,
          week_id: titleWeek,
          points: r.points,
          correct: null,
          decided: null,
          edited: false,
          cfb_points: r.league === "ncaaf" ? r.points : 0,
          nfl_points: r.league === "nfl" ? r.points : 0,
          champion: true,
        });
      }
    }
  }

  return { weeks, games: (games ?? []) as Game[], picks, adjustments: [...((adjustments ?? []) as Adjustment[]), ...bonuses] };
}
