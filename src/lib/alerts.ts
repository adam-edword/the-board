import "server-only";
import { createAdminClient } from "@/lib/supabase/server";
import { discordUrl, getSecrets, getSettings } from "@/lib/settings";

// the board watching itself. each problem has a key; it posts to discord once
// it has failed `after` times in a row (so one blip stays quiet), then once
// more when it clears. it never repeats while it's still broken.

type Db = ReturnType<typeof createAdminClient>;

export async function problem(db: Db, key: string, message: string, after = 2) {
  const now = new Date().toISOString();
  const { data: row } = await db.from("alerts").select("fails, notified_at").eq("key", key).maybeSingle();
  const fails = (row?.fails ?? 0) + 1;
  await db.from("alerts").upsert({ key, message, fails, updated_at: now, ...(row ? {} : { first_at: now }) });
  if (fails >= after && !row?.notified_at) {
    // claim it so two runs never double post
    const { data: claimed } = await db.from("alerts").update({ notified_at: now }).eq("key", key).is("notified_at", null).select("key");
    if (claimed?.length) await post(`⚠️ ${message}`);
  }
}

export async function ok(db: Db, key: string) {
  const { data: row } = await db.from("alerts").delete().eq("key", key).select("message, notified_at").maybeSingle();
  if (row?.notified_at) await post(`✅ fixed: ${row.message.replace(/\.$/, "")}`);
}

async function post(content: string) {
  const url = await discordUrl("alerts");
  if (!url) return;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "the board", content: content.slice(0, 1900), allowed_mentions: { parse: [] } }),
  }).catch((e) => console.error("alert post failed", e));
}

export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = (e as { cause?: unknown }).cause;
  const c = cause instanceof Error ? `${(cause as { code?: string }).code ?? ""} ${cause.message}`.trim() : "";
  return [e.message, c].filter(Boolean).join(": ").slice(0, 300);
}

type JobResult = Record<string, unknown> | null | undefined;
const JOBS: Record<string, string> = {
  recap: "the weekly recap",
  outbox: "queued discord messages",
  reminder: "pick reminders",
  slate: "the commissioner",
  player: "claude's picks",
  champions: "champion picks",
};

/**
 * run after the scheduled task's jobs, with what each one returned.
 * also checks for stuck games and a week with no board.
 */
export async function checkHealth(results: { sync?: JobResult } & Record<string, JobResult>) {
  if (!process.env.SUPABASE_SECRET_KEY) return;
  const db = createAdminClient();
  const now = Date.now();
  await db.from("sync_state").update({ cron_at: new Date(now).toISOString() }).eq("id", 1);
  await ok(db, "cron");

  // score sync: every espn lookup failing
  const sync = results.sync as { updated?: number; of?: number; error?: string } | undefined;
  if (sync) {
    if (sync.error && !sync.updated && (sync.of ?? 0) > 0) {
      await problem(db, "espn", `can't reach espn (${sync.error}), so scores aren't updating.`);
    } else await ok(db, "espn");
  }

  // each job: an error, two runs in a row
  for (const [key, label] of Object.entries(JOBS)) {
    const r = results[key];
    if (r === undefined) continue;
    const err = r && typeof r.error === "string" ? r.error : null;
    if (err) await problem(db, `job:${key}`, `${label} keeps failing: ${err}`);
    else await ok(db, `job:${key}`);
  }

  // the rest only once per cycle, from the bot jobs' run
  if (!("slate" in results)) return;

  // turned on, but nothing to run them with
  const [settings, { anthropicKey }] = await Promise.all([getSettings(), getSecrets()]);
  const keyless = (settings.commissioner_enabled || settings.ai_player_enabled) && !anthropicKey;
  if (keyless) await problem(db, "no-key", "there's no anthropic api key, so the commissioner and claude can't run. add one in admin > settings.", 1);
  else await ok(db, "no-key");

  const slate = results.slate as { skipped?: string; detail?: unknown } | undefined;
  if (slate?.skipped === "not enough games on espn") {
    await problem(db, "slate-short", `the commissioner couldn't find at least ${settings.min_games} games on espn for this week, so there's no board.`, 1);
  } else if (slate?.skipped === "already has a board" || (slate && "week" in slate)) await ok(db, "slate-short");

  // games stuck live, or finished with no winner, long after kickoff
  const stale = new Date(now - 6 * 3600_000).toISOString();
  const { data: stuck } = await db
    .from("games")
    .select("away_abbr, home_abbr")
    .lt("kickoff", stale)
    .gt("kickoff", new Date(now - 4 * 86_400_000).toISOString())
    .or("status.eq.in,and(status.eq.post,winner.is.null)");
  if (stuck?.length) {
    const list = stuck.map((g) => `${g.away_abbr} at ${g.home_abbr}`).join(", ");
    await problem(db, "stuck", `${list} still ${stuck.length === 1 ? "has" : "have"} no final score, 6 hours after kickoff.`, 1);
  } else await ok(db, "stuck");

  // wednesday noon central and the coming week still has no games
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date(now));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find((p) => p.type === "weekday")!.value);
  const hour = Number(parts.find((p) => p.type === "hour")!.value);
  if (day === 3 && hour >= 12) {
    const { data: ahead } = await db
      .from("games")
      .select("id")
      .gte("kickoff", new Date(now).toISOString())
      .lt("kickoff", new Date(now + 6 * 86_400_000).toISOString())
      .limit(1);
    if (!ahead?.length) await problem(db, "no-board", "it's wednesday and there are no games on the board for this week yet.", 1);
    else await ok(db, "no-board");
  } else if (day !== 3) await ok(db, "no-board");
}

/** from page loads: the scheduled task hasn't checked in for over an hour */
export async function checkCron() {
  if (!process.env.SUPABASE_SECRET_KEY) return;
  const db = createAdminClient();
  const { data } = await db.from("sync_state").select("cron_at").eq("id", 1).single();
  if (!data?.cron_at) return;
  if (Date.now() - new Date(data.cron_at).getTime() > 3600_000) {
    await problem(db, "cron", "the 15 minute scheduled task in coolify hasn't run in over an hour. scores, reminders and the commissioner only run when someone opens the site.", 1);
  }
}
