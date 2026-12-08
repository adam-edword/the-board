import Link from "next/link";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { AutoRefresh } from "@/components/auto-refresh";
import { BoardGrid } from "@/components/board-grid";
import { ChampionPicks, type ChampionRace } from "@/components/champion-picks";
import { SeasonTakeover } from "@/components/season-takeover";
import { recentlyFinishedSeason } from "@/lib/season-results";
import { createClient } from "@/lib/supabase/server";
import type { Marker } from "@/lib/markers";
import { checkCron } from "@/lib/alerts";
import { WeekRecap } from "@/components/week-recap";
import { LockCountdown } from "@/components/lock-countdown";
import { WeekPicker } from "@/components/week-picker";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { firstName, isLocked } from "@/lib/format";
import { getAiSummary, getMe, getMembers, getSeasonData, getWeekData, getWeeks } from "@/lib/data";
import type { Profile } from "@/lib/types";
import { seasonStats } from "@/lib/stats";
import { syncScores } from "@/lib/sync";
import { runAiPlayer } from "@/lib/ai-player";
import { runSlatePicker } from "@/lib/slate-picker";
import { runRecapPoster } from "@/lib/recap-poster";
import { runPickReminder } from "@/lib/pick-reminder";
import { SlateReasons } from "@/components/slate-reasons";
import { AiTakes } from "@/components/ai-takes";

export default async function BoardPage(props: PageProps<"/">) {
  const me = await getMe();
  if (!me) redirect("/login");
  if (!me.onboarded) redirect("/welcome");
  if (!me.approved) {
    return (
      <Empty>
        you&apos;re in, but the admin still needs to approve you before you can see the board. bug them about it.
      </Empty>
    );
  }

  // pull fresh scores from espn after the page is sent, so it never slows the
  // board down. the auto refresh picks up the new scores a moment later.
  after(async () => {
    try {
      await syncScores();
    } catch (e) {
      console.error("score sync failed", e);
    }
    // once a week wraps the bot posts its recap, tuesdays the commissioner
    // posts the weekend's games, wednesdays the ai player picks them (all do
    // nothing most loads)
    try {
      await runRecapPoster();
    } catch (e) {
      console.error("recap post failed", e);
    }
    try {
      await runPickReminder();
    } catch (e) {
      console.error("pick reminder failed", e);
    }
    try {
      await runSlatePicker();
    } catch (e) {
      console.error("slate picker failed", e);
    }
    try {
      await runAiPlayer();
    } catch (e) {
      console.error("ai player failed", e);
    }
    try {
      await checkCron();
    } catch (e) {
      console.error("cron check failed", e);
    }
  });

  const sp = await props.searchParams;
  const weeks = await getWeeks();
  if (!weeks.length) {
    return (
      <Empty>
        no weeks set up yet.
        {me.is_admin && (
          <Button asChild className="mt-4">
            <Link href="/admin">add some games</Link>
          </Button>
        )}
      </Empty>
    );
  }

  const week = weeks.find((w) => String(w.id) === sp.week) ?? weeks[0];
  // a season that just ended sends everyone to its champion screen once
  const finished = await recentlyFinishedSeason([...new Set(weeks.map((w) => w.season))]);
  const [{ games, picks, picked, adjustments }, members, season, aiSummary] = await Promise.all([
    getWeekData(week.id),
    getMembers(),
    getSeasonData(week.season),
    getAiSummary(week.id),
  ]);
  // season totals for the standings strip above the board, as they stood
  // through the week being viewed (so older weeks show the standings back then)
  const throughIdx = season.weeks.findIndex((w) => w.id === week.id);
  const through = new Set((throughIdx >= 0 ? season.weeks.slice(0, throughIdx + 1) : season.weeks).map((w) => w.id));
  const gamesThrough = season.games.filter((g) => through.has(g.week_id));
  const gameIds = new Set(gamesThrough.map((g) => g.id));
  const stats = seasonStats(
    season.weeks.filter((w) => through.has(w.id)),
    gamesThrough,
    season.picks.filter((p) => gameIds.has(p.game_id)),
    season.adjustments.filter((a) => through.has(a.week_id)),
    members,
  );
  const noCoin = coinlessThisWeek(season, throughIdx, members);

  // champion picks, on the current season's newest week
  let champ: { races: ChampionRace[]; mine: Record<string, string>; picks: { user_id: string; league: "ncaaf" | "nfl"; team_abbr: string }[] } | null = null;
  if (week.id === weeks[0].id) {
    const supabase = await createClient();
    const [{ data: races }, { data: champPicks }] = await Promise.all([
      supabase.from("champion_races").select("season, league, teams, locks_at, winner_abbr, points").eq("season", week.season).order("locks_at"),
      supabase.from("champion_picks").select("user_id, league, team_abbr").eq("season", week.season),
    ]);
    if (races?.length) {
      champ = {
        races: races.map((r) => ({ ...r, locked: hasPassed(r.locks_at) })) as ChampionRace[],
        mine: Object.fromEntries((champPicks ?? []).filter((p) => p.user_id === me.id).map((p) => [p.league, p.team_abbr])),
        picks: (champPicks ?? []) as { user_id: string; league: "ncaaf" | "nfl"; team_abbr: string }[],
      };
    }
  }
  const champMarkers: Record<string, Marker> = Object.fromEntries(
    members.map((m) => [m.id, { id: m.id, name: firstName(m.name).toLowerCase(), color: m.marker_color, font: m.marker_font, bot: m.is_bot }]),
  );
  const seasonTotals = Object.fromEntries(members.map((m) => [m.id, { points: stats.get(m.id)?.points ?? 0, edited: !!stats.get(m.id)?.edited }]));

  const mine = new Map(picks.filter((p) => p.user_id === me.id).map((p) => [p.game_id, p.side]));
  const names = new Map(members.map((m) => [m.id, firstName(m.name).toLowerCase()]));
  const openGames = games.filter((g) => !isLocked(g));
  const myOpenLeft = openGames.filter((g) => !mine.has(g.id)).length;
  // only nag about games that can still be picked
  const openIds = new Set(openGames.map((g) => g.id));
  const pickedCount = new Map<string, number>();
  for (const p of picked) if (openIds.has(p.game_id)) pickedCount.set(p.user_id, (pickedCount.get(p.user_id) ?? 0) + 1);
  const slackers = members.filter((m) => (pickedCount.get(m.id) ?? 0) < openGames.length && m.id !== me.id && !m.is_bot);
  const anyActive = games.some((g) => g.status === "in" || (g.status === "pre" && isLocked(g)));

  return (
    <div className="space-y-5">
      <AutoRefresh seconds={anyActive ? 45 : 300} />
      {finished && <SeasonTakeover season={finished} />}

      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">{week.label}</h1>
          {openGames.length > 0 && (
            <p className="mt-0.5 text-sm text-muted-foreground">
              {myOpenLeft > 0 ? (
                <span className="text-live">you still need {myOpenLeft} pick{myOpenLeft === 1 ? "" : "s"}. </span>
              ) : (
                <span className="text-win">you&apos;re all set. </span>
              )}
              {slackers.length > 0 && <>waiting on {slackers.map((m) => names.get(m.id)).join(", ")}.</>}
            </p>
          )}
          <LockCountdown
            games={openGames.map((g) => ({
              id: g.id,
              kickoff: g.kickoff,
              label: `${g.away_abbr} at ${g.home_abbr}`,
              picked: mine.has(g.id),
            }))}
          />
        </div>
        {weeks.length > 1 && <WeekPicker weeks={weeks} current={week.id} />}
      </div>

      {games.length === 0 ? (
        <Empty>no games added to this week yet.</Empty>
      ) : (
        <>
          {champ && <ChampionPicks races={champ.races} mine={champ.mine} picks={champ.picks} markers={champMarkers} />}
          <WeekRecap label={week.label} games={games} picks={picks} adjustments={adjustments} members={members} />
          <SlateReasons games={games} />
          <BoardGrid games={games} members={members} picks={picks} picked={picked} meId={me.id} adjustments={adjustments} seasonTotals={seasonTotals} noCoin={noCoin} />
          <AiTakes summary={aiSummary} members={members} />
          <p className="text-center text-xs text-muted-foreground">
            tap a side to put your name on it, tap again to erase. picks lock at kickoff.
          </p>
        </>
      )}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Card className="border-dashed">
      <CardContent className="flex flex-col items-center py-8 text-center text-muted-foreground">{children}</CardContent>
    </Card>
  );
}

// the rule in fill_missed_picks (migration 0036): if you made none of your own
// picks last week, the coin won't cover you this week. same exemptions: first
// week of the season, new members, and misses before week 11 of 2026.
const COIN_RULE_START = new Date("2026-11-18T00:00:00Z").getTime();
function coinlessThisWeek(season: Awaited<ReturnType<typeof getSeasonData>>, idx: number, members: Profile[]) {
  const prev = idx > 0 ? season.weeks[idx - 1] : null;
  if (!prev) return [];
  const prevGames = season.games.filter((g) => g.week_id === prev.id);
  if (!prevGames.length) return [];
  const prevFirst = Math.min(...prevGames.map((g) => new Date(g.kickoff).getTime()));
  if (prevFirst < COIN_RULE_START) return [];
  const prevIds = new Set(prevGames.map((g) => g.id));
  const covered = new Set([
    ...season.picks.filter((p) => prevIds.has(p.game_id) && !p.auto).map((p) => p.user_id),
    ...season.adjustments.filter((a) => a.week_id === prev.id).map((a) => a.user_id),
  ]);
  return members
    .filter((m) => !m.is_bot && !covered.has(m.id) && new Date(m.created_at ?? 0).getTime() <= prevFirst)
    .map((m) => m.id);
}

function hasPassed(iso: string) {
  return new Date(iso).getTime() <= Date.now();
}
