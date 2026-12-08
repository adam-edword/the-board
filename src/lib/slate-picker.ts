import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/server";
import { espnWeekNear, fetchSchedule, toGameRow, type EspnGame, type League } from "@/lib/espn";
import { discordUrl, getSecrets, getSettings, type BoardSettings } from "@/lib/settings";
import { READ_ALOUD } from "@/lib/ai-player";

// the commissioner: every tuesday morning an agent picks the weekend's games
// and posts them. nobody (the admin included) gets a say, same as the old
// whiteboard. it's kept apart from claude the player on purpose: it never sees
// anyone's picks, record, or the standings, only the matchups.

const MODEL = "claude-opus-5-5";
const TZ = "America/Chicago";
// how many games from each league, from admin > settings. each league gets its
// target (or what espn has, if fewer). with fill_short on, the game count comes
// first and a short league's spots go to the others (army-navy week, january);
// off, the targets are maximums and the board comes out smaller.
type Shape = { cfb: number; nfl: number };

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
const RETRY_MS = 20 * 60_000;

type Candidate = EspnGame & { id: string };

/**
 * makes the coming weekend's board, once it's tuesday 9am central or later and
 * no board week has games that weekend yet. safe to call often: it bails early
 * otherwise, and only tries once every 20 minutes.
 */
export async function runSlatePicker() {
  if (!process.env.SUPABASE_SECRET_KEY) return { skipped: "not configured" };
  const [settings, { anthropicKey }] = await Promise.all([getSettings(), getSecrets()]);
  if (!settings.commissioner_enabled) return { skipped: "turned off" };
  if (!anthropicKey) return { skipped: "no api key" };

  const now = new Date();
  const { weekday, hour } = centralParts(now);
  const db = createAdminClient();
  // sync_state.slate_now has it make the board early (any day)
  const { data: state } = await db.from("sync_state").select("slate_now").eq("id", 1).single();
  const early = !!state?.slate_now;
  // from the pick day and hour (tuesday 9am by default) through saturday
  const { pick_weekday: pickDay, pick_hour: pickHour } = settings;
  if (!early && (weekday < pickDay || (weekday === pickDay && hour < pickHour))) return { skipped: "not pick day yet" };

  // the week's games: wednesday through monday around this week's saturday
  const saturday = addDays(centralMidnight(now), 6 - weekday);
  const from = addDays(saturday, -3);
  const to = addDays(saturday, 3);

  const { data: existing } = await db
    .from("games")
    .select("id")
    .gte("kickoff", from.toISOString())
    .lt("kickoff", to.toISOString())
    .limit(1);
  if (existing?.length) {
    if (early) await db.from("sync_state").update({ slate_now: false }).eq("id", 1);
    return { skipped: "already has a board" };
  }

  const { data: claimed } = await db
    .from("sync_state")
    .update({ slate_attempted_at: now.toISOString() })
    .eq("id", 1)
    .lte("slate_attempted_at", new Date(now.getTime() - RETRY_MS).toISOString())
    .select("id");
  if (!claimed?.length) return { skipped: "throttled" };

  // every game espn has that weekend, far enough out to still be picked
  const soonest = now.getTime() + 12 * 3600_000;
  const inWindow = (g: EspnGame) => {
    const t = new Date(g.kickoff).getTime();
    return g.status === "pre" && t >= Math.max(from.getTime(), soonest) && t < to.getTime();
  };
  const [cfbWeek, nflWeek] = await Promise.all([
    settings.leagues.ncaaf.on ? espnWeekNear("ncaaf", saturday.toISOString()) : null,
    settings.leagues.nfl.on ? espnWeekNear("nfl", addDays(saturday, 1).toISOString()) : null,
  ]);
  const [cfb, nfl] = await Promise.all([
    cfbWeek ? fetchSchedule("ncaaf", { week: cfbWeek.week, seasonType: cfbWeek.seasonType }) : null,
    nflWeek ? fetchSchedule("nfl", { week: nflWeek.week, seasonType: nflWeek.seasonType }) : null,
  ]);
  const candidates: Candidate[] = [...(cfb?.games ?? []), ...(nfl?.games ?? [])]
    .filter(inWindow)
    .map((g) => ({ ...g, id: g.espnId }));
  const cfbCount = candidates.filter((g) => g.league === "ncaaf").length;
  const nflCount = candidates.filter((g) => g.league === "nfl").length;
  const shape = boardShape({ cfb: cfbCount, nfl: nflCount }, settings);
  if (shape.cfb + shape.nfl < settings.min_games) {
    // say what espn gave us, so a bad lookup is easy to spot in the logs
    return {
      skipped: "not enough games on espn",
      detail: { cfbWeek, nflWeek, cfbGames: cfb?.games.length ?? 0, nflGames: nfl?.games.length ?? 0, cfbCount, nflCount, from, to },
    };
  }

  const featuredLeague = shape[settings.featured_league === "nfl" ? "nfl" : "cfb"] ? settings.featured_league : shape.cfb ? "ncaaf" : "nfl";
  const slate = await askClaude(anthropicKey, candidates.filter((g) => shape[g.league === "nfl" ? "nfl" : "cfb"] > 0), shape, featuredLeague);
  const byId = new Map(candidates.map((g) => [g.id, g]));
  const chosen = [...new Map(slate.games.filter((s) => byId.has(s.espn_id)).map((s) => [s.espn_id, s])).values()];
  const pickedCfb = chosen.filter((s) => byId.get(s.espn_id)!.league === "ncaaf").slice(0, shape.cfb);
  const pickedNfl = chosen.filter((s) => byId.get(s.espn_id)!.league === "nfl").slice(0, shape.nfl);
  if (pickedCfb.length < shape.cfb || pickedNfl.length < shape.nfl) throw new Error("slate picker: incomplete slate");
  const games = [...pickedCfb, ...pickedNfl];
  // the 2x game comes from the featured league (settings), or the other one when it has none
  const featurable = featuredLeague === "nfl" ? pickedNfl : pickedCfb;
  const featured = featurable.some((s) => s.espn_id === slate.featured_espn_id) ? slate.featured_espn_id : featurable[0].espn_id;

  // a new week, named one past the season's last "week N"
  const { data: weeks } = await db.from("weeks").select("label, season");
  const season = weeks?.length ? Math.max(...weeks.map((w) => w.season)) : now.getFullYear();
  const nums = (weeks ?? [])
    .filter((w) => w.season === season)
    .map((w) => Number(/(\d+)\s*$/.exec(w.label)?.[1]))
    .filter(Number.isFinite);
  const label = `week ${nums.length ? Math.max(...nums) + 1 : 0}`;
  const { data: week, error: weekError } = await db
    .from("weeks")
    .insert({ label, season, auto_slate: true })
    .select("id")
    .single();
  if (weekError) throw weekError;

  const rows = games.map((s) => ({
    ...toGameRow(week.id, byId.get(s.espn_id)!),
    slate_reason: s.reason.trim().slice(0, 300) || null,
    featured: s.espn_id === featured,
  }));
  const { error } = await db.from("games").insert(rows);
  if (error) {
    await db.from("weeks").delete().eq("id", week.id);
    throw error;
  }

  if (early) await db.from("sync_state").update({ slate_now: false }).eq("id", 1);
  try {
    await postToDiscord(label, rows);
  } catch (e) {
    console.error("slate picker: discord post failed", e);
  }
  return { week: label, games: rows.length };
}

// ---------------------------------------------------------------- claude

const submitSlate = (shape: Shape): Anthropic.Beta.BetaTool => ({
  name: "submit_slate",
  description: `Post this week's board. Call this once, at the end, with exactly ${shape.cfb} college games and ${shape.nfl} NFL games.`,
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["games", "featured_espn_id"],
    properties: {
      games: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["espn_id", "reason"],
          properties: {
            espn_id: { type: "string", description: "the game's id from the list" },
            reason: { type: "string", description: "one short sentence on why this game made the board" },
          },
        },
      },
      featured_espn_id: { type: "string", description: "the featured game, worth double points" },
    },
  },
});

const system = (shape: Shape, featured: League) => `You're Claude, acting as commissioner for a group of friends' weekly straight-up pick'em (no spreads, pick who wins). Each week you choose which games go on the board, and nobody can change them, so choose well.

Pick exactly ${shape.cfb} college games and ${shape.nfl} NFL games, and choose one of the ${featured === "nfl" ? "NFL" : "college"} games as the featured game, worth double points.

What makes a good board, in this order of priority:
1. College games where both teams are ranked. Take these first.
2. Games where both teams have the same winning record (both 5-2, say). This counts for the NFL too.
3. College games between power-conference teams (SEC, Big Ten, Big 12, ACC), and NFL division games.
After that, break ties with games that should be close (the line in the list is there only to help you judge that), rivalries, and big-stage slots (primetime, national TV). Each game in the list is tagged with which of these it meets. Avoid obvious blowouts, even between big names. The featured game should be the biggest ${featured === "nfl" ? "NFL" : "college"} game of the week, usually the best ranked matchup. You can search the web for storylines if it helps, but don't overthink it.

For each game, write one short sentence on why it's on the board, in your own voice: plain, a little dry, no hype, no emojis. Lowercase is fine. ${READ_ALOUD}

When you're done, call submit_slate once.`;

// espn conference ids for the power four
const POWER: Record<string, string> = { "1": "ACC", "4": "Big 12", "5": "Big Ten", "8": "SEC" };

// nfl divisions by espn abbreviation (espn doesn't flag division games)
const NFL_DIVISIONS: Record<string, string> = Object.fromEntries(
  Object.entries({
    "AFC East": ["BUF", "MIA", "NE", "NYJ"],
    "AFC North": ["BAL", "CIN", "CLE", "PIT"],
    "AFC South": ["HOU", "IND", "JAX", "TEN"],
    "AFC West": ["DEN", "KC", "LV", "LAC"],
    "NFC East": ["DAL", "NYG", "PHI", "WSH"],
    "NFC North": ["CHI", "DET", "GB", "MIN"],
    "NFC South": ["ATL", "CAR", "NO", "TB"],
    "NFC West": ["ARI", "LAR", "SF", "SEA"],
  }).flatMap(([division, teams]) => teams.map((t) => [t, division])),
);

// which of the group's priorities a game meets, best first (see system())
function priorities(g: EspnGame) {
  const tags: string[] = [];
  if (g.league === "ncaaf" && g.homeRank && g.awayRank) tags.push("both ranked");
  const winning = (r: string | null) => {
    const [w, l] = (r ?? "").split("-").map(Number);
    return Number.isFinite(w) && Number.isFinite(l) && w > l;
  };
  if (g.homeRecord && g.homeRecord === g.awayRecord && winning(g.homeRecord)) tags.push(`same winning record (${g.homeRecord})`);
  if (g.league === "ncaaf" && g.homeConf && g.awayConf && POWER[g.homeConf] && POWER[g.awayConf]) tags.push("power conference");
  const division = NFL_DIVISIONS[g.homeAbbr];
  if (g.league === "nfl" && division && division === NFL_DIVISIONS[g.awayAbbr]) tags.push(`division game (${division})`);
  return tags;
}

function candidateList(games: Candidate[]) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" });
  const team = (n: string, r: number | null, rec: string | null, conf: string | null) =>
    `${r ? `#${r} ` : ""}${n}${rec ? ` (${rec}${conf && POWER[conf] ? `, ${POWER[conf]}` : ""})` : ""}`;
  // the games meeting the most important priorities go first
  const weight = (g: EspnGame) => {
    const t = priorities(g).join(" ");
    return (t.includes("both ranked") ? 4 : 0) + (t.includes("same winning") ? 2 : 0) + (t.includes("power") || t.includes("division") ? 1 : 0);
  };
  return games
    .sort((a, b) => weight(b) - weight(a) || a.kickoff.localeCompare(b.kickoff))
    .map((g) =>
      [
        `- ${g.id} (${g.league === "nfl" ? "NFL" : "college"}): ${team(g.awayName, g.awayRank, g.awayRecord, g.awayConf)} at ${team(g.homeName, g.homeRank, g.homeRecord, g.homeConf)}`,
        `${fmt.format(new Date(g.kickoff))} central`,
        g.network && `on ${g.network}`,
        g.line && `line ${g.line}`,
        g.note,
        priorities(g).length ? `[${priorities(g).join("; ")}]` : null,
      ]
        .filter(Boolean)
        .join(", "),
    )
    .join("\n");
}

async function askClaude(apiKey: string, candidates: Candidate[], shape: Shape, featured: League) {
  const client = new Anthropic({ apiKey });
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: `Here's everything on this weekend:\n\n${candidateList(candidates)}\n\nPick the board.` },
  ];
  for (let turn = 0; turn < 8; turn++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 64000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      system: system(shape, featured),
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }, submitSlate(shape)],
      messages,
    });
    const message = await stream.finalMessage();
    const submit = message.content.find(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === "submit_slate",
    );
    if (submit && message.stop_reason !== "max_tokens") return parseSlate(submit.input);
    if (message.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: message.content });
      continue;
    }
    if (message.stop_reason === "refusal") throw new Error("slate picker: request was declined");
    messages.push({ role: "assistant", content: message.content });
    messages.push({ role: "user", content: "Post the board now with submit_slate." });
  }
  throw new Error("slate picker: never submitted a slate");
}

function parseSlate(input: unknown) {
  const { games, featured_espn_id } = (input ?? {}) as { games?: unknown; featured_espn_id?: unknown };
  return {
    games: (Array.isArray(games) ? games : []).flatMap((g) => {
      const { espn_id, reason } = (g ?? {}) as Record<string, unknown>;
      return typeof espn_id === "string" ? [{ espn_id, reason: typeof reason === "string" ? reason : "" }] : [];
    }),
    featured_espn_id: typeof featured_espn_id === "string" ? featured_espn_id : "",
  };
}

// ---------------------------------------------------------------- discord

async function postToDiscord(
  label: string,
  rows: { away_abbr: string; home_abbr: string; kickoff: string; featured: boolean; slate_reason: string | null }[],
) {
  const url = await discordUrl("slate");
  if (!url) return;
  const lines = [...rows]
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff))
    .map((r) => `**${r.away_abbr} at ${r.home_abbr}**${r.featured ? " ⭐ 2x" : ""}${r.slate_reason ? `\n${r.slate_reason}` : ""}`);
  const site = process.env.SITE_URL?.replace(/\/$/, "");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "the board",
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: `${label} is up`,
          url: site || undefined,
          description: `${lines.join("\n\n")}\n\npicks lock at kickoff.`.slice(0, 4000),
          color: 0xd97757,
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`discord ${res.status}`);
}

// ---------------------------------------------------------------- dates

function centralParts(at: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", weekday: "short",
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday),
  };
}

// midnight central on the day `at` falls on (in central)
function centralMidnight(at: Date) {
  const { year, month, day } = centralParts(at);
  const guess = Date.UTC(year, month - 1, day, 6); // central is utc-5 or -6
  const { hour } = centralParts(new Date(guess));
  return new Date(guess - hour * 3600_000);
}

// whole days later, landing on midnight central even across dst changes
function addDays(midnight: Date, days: number) {
  return centralMidnight(new Date(midnight.getTime() + days * 86_400_000 + 12 * 3600_000));
}
