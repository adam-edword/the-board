import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/server";
import { fetchSchedule, type EspnGame, type League } from "@/lib/espn";
import { postToDiscord } from "@/lib/discord";
import { getSecrets, getSettings } from "@/lib/settings";
import { firstName } from "@/lib/format";

// champion picks (table champion_races / champion_picks). once a league's
// playoff field is set on espn, a race opens: everyone picks who wins it all,
// locked at that league's first playoff kickoff. when the title game is final
// the race gets its winner, and the right pick is worth `points` toward the
// season total. safe to run often: it only writes when something changed.

export type Team = { abbr: string; name: string; logo: string | null; seed: number | null };

const LABEL: Record<League, string> = { ncaaf: "college football playoff", nfl: "nfl playoffs" };
const TITLE_GAME: Record<League, RegExp> = { ncaaf: /national championship/i, nfl: /super bowl/i };
// the first round has to be fully set before picks open
const FIRST_ROUND: Record<League, RegExp> = { ncaaf: /first round/i, nfl: /wild card/i };
const TZ = "America/Chicago";

const isTbd = (abbr: string, name: string) => !abbr || abbr === "TBD" || /^tbd$/i.test(name);

async function playoffGames(league: League): Promise<EspnGame[]> {
  // espn files the whole college postseason under week 1; the nfl's under weeks 1-5
  const weeks = league === "ncaaf" ? [1] : [1, 2, 3, 4, 5];
  const all = await Promise.all(weeks.map((week) => fetchSchedule(league, { week, seasonType: 3 }).catch(() => null)));
  return all
    .flatMap((s) => s?.games ?? [])
    .filter((g) => /playoff|super bowl/i.test(g.note ?? "") && !/pro bowl/i.test(g.note ?? ""));
}

function fieldOf(games: EspnGame[]): Team[] {
  const teams = new Map<string, Team>();
  for (const g of games) {
    for (const side of ["home", "away"] as const) {
      const abbr = side === "home" ? g.homeAbbr : g.awayAbbr;
      const name = side === "home" ? g.homeName : g.awayName;
      if (isTbd(abbr, name) || teams.has(abbr)) continue;
      teams.set(abbr, { abbr, name, logo: side === "home" ? g.homeLogo : g.awayLogo, seed: side === "home" ? g.homeRank : g.awayRank });
    }
  }
  return [...teams.values()].sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99) || a.name.localeCompare(b.name));
}

export async function runChampionRaces() {
  if (!process.env.SUPABASE_SECRET_KEY) return { skipped: "not configured" };
  const db = createAdminClient();
  const settings = await getSettings();
  const { data: weeks } = await db.from("weeks").select("season");
  if (!weeks?.length) return { skipped: "no season" };
  const season = Math.max(...weeks.map((w) => w.season));
  const { data: races } = await db.from("champion_races").select("*").eq("season", season);
  const now = Date.now();
  const out: Record<string, string> = {};

  for (const league of ["ncaaf", "nfl"] as League[]) {
    if (!settings.leagues[league].on) continue;
    const race = races?.find((r) => r.league === league);
    // nothing to do between lock and the title game's day, except settling it
    if (race?.winner_abbr) continue;
    const games = await playoffGames(league);
    if (!games.length) continue;

    if (!race) {
      const firstRound = games.filter((g) => FIRST_ROUND[league].test(g.note ?? ""));
      const ready = firstRound.length > 0 && firstRound.every((g) => !isTbd(g.homeAbbr, g.homeName) && !isTbd(g.awayAbbr, g.awayName));
      const locksAt = Math.min(...games.map((g) => new Date(g.kickoff).getTime()));
      if (!ready || locksAt <= now) continue;
      const teams = fieldOf(games);
      const { error } = await db.from("champion_races").insert({ season, league, teams, locks_at: new Date(locksAt).toISOString() });
      if (error) continue; // another run got there first
      await botPicks(db, season, league, teams);
      await announceOpen(league, teams, locksAt).catch((e) => console.error("champion announce failed", e));
      out[league] = "opened";
      continue;
    }

    // settle it once the title game is final
    const title = games.find((g) => TITLE_GAME[league].test(g.note ?? ""));
    if (title?.status === "post" && (title.winner === "home" || title.winner === "away")) {
      const abbr = title.winner === "home" ? title.homeAbbr : title.awayAbbr;
      const name = title.winner === "home" ? title.homeName : title.awayName;
      const { data: claimed } = await db
        .from("champion_races")
        .update({ winner_abbr: abbr })
        .eq("season", season)
        .eq("league", league)
        .is("winner_abbr", null)
        .select("points");
      if (claimed?.length) {
        await announceWinner(db, season, league, abbr, name, claimed[0].points).catch((e) => console.error("champion winner post failed", e));
        out[league] = `won by ${abbr}`;
      }
    }
  }
  return out;
}

// the coin flips for its champion, and claude makes a real pick
async function botPicks(db: ReturnType<typeof createAdminClient>, season: number, league: League, teams: Team[]) {
  const { data: bots } = await db.from("profiles").select("id, is_bot, is_ai").eq("approved", true).or("is_bot.eq.true,is_ai.eq.true");
  for (const b of bots ?? []) {
    let abbr: string | null = null;
    if (b.is_bot) abbr = teams[Math.floor(Math.random() * teams.length)].abbr;
    else {
      const settings = await getSettings();
      if (!settings.ai_player_enabled) continue;
      abbr = await claudePick(league, teams).catch((e) => {
        console.error("claude champion pick failed", e);
        return null;
      });
    }
    if (abbr) await db.from("champion_picks").upsert({ season, league, user_id: b.id, team_abbr: abbr, auto: !!b.is_bot });
  }
}

async function claudePick(league: League, teams: Team[]): Promise<string | null> {
  const { anthropicKey } = await getSecrets();
  if (!anthropicKey) return null;
  const client = new Anthropic({ apiKey: anthropicKey });
  const abbrs = teams.map((t) => t.abbr);
  const res = await client.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 4000,
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },
    system:
      "You're Claude, playing in a group of friends' football pick'em. Before the playoffs everyone picks who wins it all. Make your pick with the pick tool.",
    tools: [
      {
        name: "pick",
        description: "Your pick to win it all.",
        strict: true,
        input_schema: { type: "object", additionalProperties: false, required: ["team"], properties: { team: { type: "string", enum: abbrs } } },
      },
    ],
    messages: [
      {
        role: "user",
        content: `The ${LABEL[league]} field:\n${teams.map((t) => `- ${t.abbr}: ${t.name}${t.seed ? ` (seed/rank ${t.seed})` : ""}`).join("\n")}\n\nWho wins it all?`,
      },
    ],
  });
  const use = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "pick");
  const team = (use?.input as { team?: string } | undefined)?.team;
  return team && abbrs.includes(team) ? team : null;
}

async function announceOpen(league: League, teams: Team[], locksAt: number) {
  const when = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    .format(new Date(locksAt))
    .toLowerCase();
  await postToDiscord({
    username: "the board",
    title: `${league === "ncaaf" ? "national champion" : "super bowl"} picks are open`,
    description: `the ${LABEL[league]} field is set: ${teams.map((t) => t.name).join(", ")}.\n\npick who wins it all on the board. picks lock at the first playoff kickoff, ${when} central. get it right for 5 points toward the season.`,
  });
}

async function announceWinner(db: ReturnType<typeof createAdminClient>, season: number, league: League, abbr: string, name: string, points: number) {
  const [{ data: picks }, { data: people }] = await Promise.all([
    db.from("champion_picks").select("user_id, team_abbr").eq("season", season).eq("league", league),
    db.from("profiles").select("id, name"),
  ]);
  const names = new Map((people ?? []).map((p) => [p.id, firstName(p.name).toLowerCase()]));
  const right = (picks ?? []).filter((p) => p.team_abbr === abbr).map((p) => names.get(p.user_id) ?? "?");
  await postToDiscord({
    username: "the board",
    title: `${name.toLowerCase()} win it all`,
    description: right.length
      ? `${right.join(", ")} called it from the start. +${points} points.`
      : "nobody had them. no champion points this year.",
  });
}
