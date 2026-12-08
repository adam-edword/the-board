import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/server";
import { discordUrl, getSecrets, getSettings } from "@/lib/settings";

// the ai player: a regular member of the board whose picks come from claude.
// once a week (the morning of the week's first game, after admins have had
// their chance to swap games) he looks
// up each game, makes his picks, and sums up his week in a sentence or two.

// who he is. his name and marker live on his profile.
const PERSONA: { team: string | null } = {
  team: null, // the one team he can't be objective about, once he has one
};

const MODEL = "claude-opus-5-5";

// how anything the group reads should sound
export const READ_ALOUD = `Write it the way you'd say it out loud to a friend. Use team names people actually say (ohio state, the bears) instead of abbreviations, spell things out instead of using symbols or shorthand (no "@", "vs.", "w/", "QB1", "#5", "-3.5", "7-1"), and keep numbers to a minimum. Never mention betting lines, spreads, odds, or who's favored by how much.`;
// how long to wait after a failed or partial run before trying again
const RETRY_MS = 20 * 60_000;
// games kicking off sooner than this get left to the coin
const MIN_LEAD_MS = 10 * 60_000;

type OpenGame = {
  id: number;
  week_id: number;
  home_abbr: string;
  away_abbr: string;
  league: "nfl" | "ncaaf";
  kickoff: string;
  home_name: string;
  home_rank: number | null;
  away_name: string;
  away_rank: number | null;
  network: string | null;
  featured: boolean;
  big_game: boolean;
  note: string | null;
};

type AiPick = { game_id: number; side: "home" | "away" };

/**
 * makes the ai player's picks for any game that's due. a week's games are due
 * from 9am central on the day of its first game (or 90 minutes before that
 * first kickoff, if earlier) until shortly before each kickoff.
 * safe to call on every page load: it bails early when nothing is due, and
 * only one attempt runs every 20 minutes.
 */
export async function runAiPlayer() {
  if (!process.env.SUPABASE_SECRET_KEY) return { skipped: "not configured" };
  const [settings, { anthropicKey }] = await Promise.all([getSettings(), getSecrets()]);
  if (!settings.ai_player_enabled) return { skipped: "turned off" };
  if (!anthropicKey) return { skipped: "no api key" };
  const db = createAdminClient();

  const { data: ai } = await db.from("profiles").select("id, name").eq("is_ai", true).eq("approved", true).maybeSingle();
  if (!ai) return { skipped: "no ai player" };

  const now = Date.now();
  const { data: games } = await db
    .from("games")
    .select("id, week_id, league, kickoff, home_name, home_abbr, home_rank, away_name, away_abbr, away_rank, network, featured, big_game, note")
    .eq("status", "pre")
    .gt("kickoff", new Date(now + MIN_LEAD_MS).toISOString())
    .order("kickoff");
  const { data: mine } = await db.from("picks").select("game_id").eq("user_id", ai.id);
  const picked = new Set((mine ?? []).map((p) => p.game_id));
  // the admin can flip sync_state.ai_pick_now to have him pick early: every
  // open game in the next week counts as due, then the flag clears
  const { data: state } = await db.from("sync_state").select("ai_pick_now").eq("id", 1).single();
  const early = !!state?.ai_pick_now;
  const weekOut = now + 7 * 86_400_000;
  // when each week's picks are due, from its first game (started ones included)
  const weekIds = [...new Set(((games ?? []) as OpenGame[]).map((g) => g.week_id))];
  const { data: weekGames } = weekIds.length
    ? await db.from("games").select("week_id, kickoff").in("week_id", weekIds)
    : { data: [] as { week_id: number; kickoff: string }[] };
  const firstKick = new Map<number, number>();
  for (const g of weekGames ?? []) {
    const t = new Date(g.kickoff).getTime();
    if (!firstKick.has(g.week_id) || t < firstKick.get(g.week_id)!) firstKick.set(g.week_id, t);
  }
  const due = ((games ?? []) as OpenGame[]).filter(
    (g) =>
      !picked.has(g.id) &&
      (now >= pickTime(firstKick.get(g.week_id) ?? new Date(g.kickoff).getTime()) ||
        (early && new Date(g.kickoff).getTime() <= weekOut)),
  );
  if (!due.length) return { skipped: "nothing due" };

  // claim the slot so overlapping page loads don't both run it
  const { data: claimed } = await db
    .from("sync_state")
    .update({ ai_attempted_at: new Date().toISOString(), ai_pick_now: false })
    .eq("id", 1)
    .lte("ai_attempted_at", new Date(now - RETRY_MS).toISOString())
    .select("id");
  if (!claimed?.length) return { skipped: "throttled" };

  const { picks, summary } = await askClaude(anthropicKey, ai.name, due);
  const allowed = new Map(due.map((g) => [g.id, g]));
  const rows = picks
    .filter((p) => allowed.has(p.game_id) && (p.side === "home" || p.side === "away"))
    // a pick can't land after kickoff, even if the research ran long
    .filter((p) => new Date(allowed.get(p.game_id)!.kickoff).getTime() > Date.now())
    .map((p) => ({
      user_id: ai.id,
      game_id: p.game_id,
      side: p.side,
      auto: false,
      edited: false,
      updated_at: new Date().toISOString(),
    }));
  if (rows.length) {
    const { error } = await db.from("picks").upsert(rows, { onConflict: "user_id,game_id", ignoreDuplicates: true });
    if (error) throw error;
    // one summary per week. a later run for a game added late keeps the first.
    const weekId = allowed.get(rows[0].game_id)!.week_id;
    if (summary) {
      await db.from("ai_summaries").upsert(
        { week_id: weekId, summary: summary.slice(0, 500) },
        { onConflict: "week_id", ignoreDuplicates: true },
      );
    }
    // tell the group chat. a failed post shouldn't undo the picks.
    try {
      await postToDiscord(ai.name, rows, allowed, summary, db);
    } catch (e) {
      console.error("ai player: discord post failed", e);
    }
  }
  return { picked: rows.length, due: due.length };
}

// posts his picks to the group's discord channel (DISCORD_WEBHOOK_URL): his
// summary, then one short line per game
async function postToDiscord(
  name: string,
  rows: { game_id: number; side: "home" | "away" }[],
  games: Map<number, OpenGame>,
  summary: string,
  db: ReturnType<typeof createAdminClient>,
) {
  const url = await discordUrl("ai_picks");
  if (!url) return;
  const picked = rows
    .map((r) => ({ r, g: games.get(r.game_id)! }))
    .sort((a, b) => a.g.kickoff.localeCompare(b.g.kickoff));
  const { data: week } = await db.from("weeks").select("label").eq("id", picked[0].g.week_id).maybeSingle();
  const lines = picked.map(({ r, g }) => {
    const [win, lose] = r.side === "home" ? [g.home_abbr, g.away_abbr] : [g.away_abbr, g.home_abbr];
    return `**${win}** over ${lose}${g.featured ? " ⭐" : ""}`;
  });
  const site = process.env.SITE_URL?.replace(/\/$/, "");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: name.toLowerCase(),
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: `${name.toLowerCase()}'s picks${week?.label ? ` for ${week.label}` : ""}`,
          url: site || undefined,
          description: `${summary ? `${summary}\n\n` : ""}${lines.join("\n")}`.slice(0, 4000),
          color: 0xd97757,
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`discord ${res.status}`);
}

// 9am central on the day of a week's first game, or 90 minutes before that
// kickoff if it's earlier. that's when he picks.
function pickTime(firstKick: number) {
  const tz = "America/Chicago";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date(firstKick))
      .map((p) => [p.type, p.value]),
  );
  // wall-clock 9am that day in utc, then shift by central's offset at that moment
  const nineUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), 9);
  const nine = nineUtc - centralOffsetMs(new Date(nineUtc), tz);
  return Math.min(nine, firstKick - 90 * 60_000);
}

// how far the zone is from utc at a moment (negative for central)
function centralOffsetMs(at: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return wall - at.getTime();
}

const SUBMIT_PICKS: Anthropic.Beta.BetaTool = {
  name: "submit_picks",
  description: "Lock in your picks for this week. Call this once, at the end, with a pick for every game listed.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "picks"],
    properties: {
      summary: {
        type: "string",
        description: "one or two short, casual sentences about your week of picks",
      },
      picks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["game_id", "side"],
          properties: {
            game_id: { type: "integer", description: "the id of the game from the list" },
            side: { type: "string", enum: ["home", "away"], description: "which team you're taking" },
          },
        },
      },
    },
  },
};

function systemPrompt(name: string) {
  const team = PERSONA.team
    ? `\n\nYour team is ${PERSONA.team}. You can't be objective about them: you pick them to win pretty much every time, even when you probably shouldn't.`
    : "";
  return `You're ${name}, the AI, playing in a weekly straight-up pick'em with a group of friends. Every week you pick a winner for each game on the board: no spreads, just who wins. The featured game is worth double.

Play it like someone who enjoys football rather than an oracle: look the games up the way a fan would (injuries, who's starting at quarterback, how the teams have been playing lately), then make your call. Skip the betting odds: nobody in this group plays the lines, so don't look them up. You mostly go with the better team, but you'll take the other side when the research gives you a reason.${team}

Along with your picks, write a summary of your week: one or two sentences in your own voice. Sound like yourself, Claude, not like a person doing an impression of a sports fan: plain, a little dry, honest about what you're unsure of. No slang you wouldn't normally use, no emojis. Lowercase is fine.

${READ_ALOUD}

When you're done, call submit_picks once with a pick for every game.`;
}

function gameList(games: OpenGame[]) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return games
    .map((g) => {
      const team = (n: string, r: number | null) => (r ? `#${r} ${n}` : n);
      const when = `${fmt.format(new Date(g.kickoff))} central${g.network ? ` on ${g.network}` : ""}`;
      return `- game ${g.id} (${g.league === "nfl" ? "NFL" : "college"}${g.featured && g.big_game ? `, ${g.note ?? "playoff game"}, featured, worth triple` : g.featured ? ", featured, worth double" : g.big_game ? `, ${g.note ?? "playoff game"}, worth double` : ""}): ${team(g.away_name, g.away_rank)} (away) at ${team(g.home_name, g.home_rank)} (home), ${when}`;
    })
    .join("\n");
}

async function askClaude(apiKey: string, name: string, games: OpenGame[]): Promise<{ picks: AiPick[]; summary: string }> {
  const client = new Anthropic({ apiKey });
  const today = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "full" }).format(new Date());
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: "user",
      content: `It's ${today}. Here's this week's board:\n\n${gameList(games)}\n\nLook into the games, then submit your picks.`,
    },
  ];

  // web search runs on anthropic's side. a long research turn can pause, in
  // which case we hand the turn back and let it keep going.
  for (let turn = 0; turn < 8; turn++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 64000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      system: systemPrompt(name),
      // about two searches a game, so a late swap doesn't cost a full week's research
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: Math.min(20, 2 * games.length + 2) }, SUBMIT_PICKS],
      messages,
    });
    const message = await stream.finalMessage();

    const submit = message.content.find(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === "submit_picks",
    );
    if (submit && message.stop_reason !== "max_tokens") return parsePicks(submit.input);

    if (message.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: message.content });
      continue;
    }
    if (message.stop_reason === "refusal") throw new Error("ai player: request was declined");
    // finished without submitting: nudge once more
    messages.push({ role: "assistant", content: message.content });
    messages.push({ role: "user", content: "Submit your picks now with submit_picks." });
  }
  throw new Error("ai player: never submitted picks");
}

function parsePicks(input: unknown): { picks: AiPick[]; summary: string } {
  const { picks: list, summary } = (input ?? {}) as { picks?: unknown; summary?: unknown };
  const picks = (Array.isArray(list) ? list : []).flatMap((p) => {
    const { game_id, side } = (p ?? {}) as Record<string, unknown>;
    if (typeof game_id !== "number" || (side !== "home" && side !== "away")) return [];
    return [{ game_id, side: side as AiPick["side"] }];
  });
  return { picks, summary: typeof summary === "string" ? summary.trim() : "" };
}
