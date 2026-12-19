"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { fetchSchedule, toGameRow, type League } from "@/lib/espn";
import { syncScores } from "@/lib/sync";
import { getMe } from "@/lib/data";
import { isLocked } from "@/lib/format";
import type { Side } from "@/lib/types";
import { RESERVED_COLORS, RESERVED_FONTS, isMarkerColor, isMarkerFont } from "@/lib/markers";
import { postToDiscord } from "@/lib/discord";

async function requireAdmin() {
  const me = await getMe();
  if (!me?.is_admin) throw new Error("admins only");
  return me;
}

// ---------------------------------------------------------------- picks

export async function setPick(gameId: number, side: Side | null) {
  const supabase = await createClient();
  const me = await getMe();
  if (!me) return { error: "you got signed out, refresh and sign back in" };

  // rls blocks late picks for regular players, but admins are allowed to edit
  // anything, so check here too. admin fixes go through adminSetPick instead
  // so they get flagged with an asterisk.
  const { data: game } = await supabase.from("games").select("kickoff, status").eq("id", gameId).single();
  if (!game || isLocked(game)) return { error: "that game already kicked off" };

  const { error } = side
    ? await supabase
        .from("picks")
        .upsert({ user_id: me.id, game_id: gameId, side, edited: false, auto: false, updated_at: new Date().toISOString() })
    : await supabase.from("picks").delete().eq("user_id", me.id).eq("game_id", gameId);
  // rls refuses picks once the game starts; anything else is a hiccup
  if (error) return { error: isLocked(game) ? "that game already kicked off" : "couldn't save that pick, try again" };

  revalidatePath("/");
  return { ok: true };
}

// ---------------------------------------------------------------- admin fixes
// anything changed here is flagged `edited` and shows with an asterisk

export async function adminSetPick(userId: string, gameId: number, side: Side | null) {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = side
    ? await supabase
        .from("picks")
        // an admin fix replaces a coin fill-in, so it's no longer "picked by the coin"
        .upsert({ user_id: userId, game_id: gameId, side, edited: true, auto: false, updated_at: new Date().toISOString() })
    : await supabase.from("picks").delete().eq("user_id", userId).eq("game_id", gameId);
  if (error) return { error: "couldn't save that pick" };
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function adminSetAdjustment(userId: string, weekId: number, formData: FormData) {
  await requireAdmin();
  const raw = String(formData.get("points") ?? "").trim();
  const note = String(formData.get("note") ?? "").trim().slice(0, 200) || null;
  const supabase = await createClient();
  if (raw === "") {
    await supabase.from("score_adjustments").delete().eq("user_id", userId).eq("week_id", weekId);
  } else {
    const points = Math.trunc(Number(raw));
    if (!Number.isFinite(points)) return;
    await supabase
      .from("score_adjustments")
      .upsert(
        { user_id: userId, week_id: weekId, points, note, edited: true },
        { onConflict: "user_id,week_id" },
      );
  }
  revalidatePath("/", "layout");
}

// ---------------------------------------------------------------- profile

export async function updateName(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  const me = await getMe();
  if (!me || !name) return;
  const supabase = await createClient();
  await supabase.from("profiles").update({ name }).eq("id", me.id);
  revalidatePath("/", "layout");
}

export async function updateMarker(color: string, font: string) {
  if (!pickable(color, font)) return { error: "pick a color and font from the list" };
  const me = await getMe();
  if (!me) return { error: "not signed in" };
  const supabase = await createClient();
  const { error } = await supabase.from("profiles").update({ marker_color: color, marker_font: font }).eq("id", me.id);
  if (error) return { error: error.code === "23505" ? "someone just grabbed that color, pick another" : "couldn't save that, try again" };
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function completeOnboarding(name: string, color: string, font: string) {
  const clean = name.trim().slice(0, 40);
  if (!clean) return { error: "put a name on it" };
  if (!pickable(color, font)) return { error: "pick a color and font from the list" };
  const me = await getMe();
  if (!me) return { error: "not signed in" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ name: clean, marker_color: color, marker_font: font, onboarded: true })
    .eq("id", me.id);
  if (error) return { error: error.code === "23505" ? "someone just grabbed that color, pick another" : "couldn't save that, try again" };
  revalidatePath("/", "layout");
  redirect("/");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

// ---------------------------------------------------------------- admin

// one tap "+ new week": names it one past the highest "week N" so far
export async function createNextWeek() {
  await requireAdmin();
  const supabase = await createClient();
  const { data: weeks } = await supabase.from("weeks").select("label, season");
  // stay in the current season (it runs past new year's for the playoffs)
  const season = weeks?.length ? Math.max(...weeks.map((w) => w.season)) : new Date().getFullYear();
  const nums = (weeks ?? [])
    .filter((w) => w.season === season)
    .map((w) => Number(/(\d+)\s*$/.exec(w.label)?.[1]))
    .filter(Number.isFinite);
  const next = nums.length ? Math.max(...nums) + 1 : 0;
  const { data, error } = await supabase
    .from("weeks")
    .insert({ label: `week ${next}`, season })
    .select("id")
    .single();
  if (error) throw error;
  redirect(`/admin?week=${data.id}`);
}

// wraps up the current season (it stays viewable in standings) and starts the
// next one with a fresh week 0
export async function startNewSeason() {
  await requireAdmin();
  const supabase = await createClient();
  const { data: weeks } = await supabase.from("weeks").select("season");
  const current = weeks?.length ? Math.max(...weeks.map((w) => w.season)) : new Date().getFullYear() - 1;
  const { data, error } = await supabase
    .from("weeks")
    .insert({ label: "week 0", season: current + 1 })
    .select("id")
    .single();
  if (error) throw error;
  revalidatePath("/", "layout");
  redirect(`/admin?week=${data.id}`);
}

export async function renameWeek(weekId: number, formData: FormData) {
  await requireAdmin();
  const label = String(formData.get("label") ?? "").trim();
  if (!label) return;
  const supabase = await createClient();
  await supabase.from("weeks").update({ label }).eq("id", weekId);
  revalidatePath("/", "layout");
}

export async function deleteWeek(weekId: number) {
  await requireAdmin();
  const supabase = await createClient();
  await supabase.from("weeks").delete().eq("id", weekId);
  redirect("/admin");
}

export async function addGame(weekId: number, league: League, espnId: string, week: number, seasonType: number) {
  await requireAdmin();
  // re-fetch from espn rather than trusting the client with team names etc
  const schedule = await fetchSchedule(league, { week, seasonType });
  const g = schedule.games.find((x) => x.espnId === espnId);
  if (!g) throw new Error("game not found on espn");

  const supabase = await createClient();
  await requireHandPicked(supabase, weekId);
  const { error } = await supabase.from("games").upsert(toGameRow(weekId, g), { onConflict: "week_id,espn_id" });
  if (error) throw error;
  revalidatePath("/", "layout");
}

// only one featured game per week. passing the current one again un-features it.
export async function setFeatured(weekId: number, gameId: number, featured: boolean) {
  await requireAdmin();
  const supabase = await createClient();
  await requireHandPicked(supabase, weekId);
  const { error: clearError } = await supabase
    .from("games")
    .update({ featured: false })
    .eq("week_id", weekId)
    .eq("featured", true);
  if (clearError) throw clearError;
  if (featured) {
    const { error } = await supabase.from("games").update({ featured: true }).eq("id", gameId).eq("week_id", weekId);
    if (error) throw error;
  }
  revalidatePath("/", "layout");
}

export async function removeGame(gameId: number) {
  await requireAdmin();
  const supabase = await createClient();
  await supabase.from("games").delete().eq("id", gameId);
  revalidatePath("/", "layout");
}

export async function setMember(uid: string, approved: boolean, isAdmin: boolean) {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_member", {
    uid,
    make_approved: approved,
    make_admin: isAdmin,
  });
  if (error) throw error;
  revalidatePath("/", "layout");
}

export async function refreshScores() {
  await requireAdmin();
  await syncScores({ force: true });
  revalidatePath("/", "layout");
}

// any real marker except the ones saved for the ai player
function pickable(color: unknown, font: unknown) {
  return isMarkerColor(color) && isMarkerFont(font) && !RESERVED_COLORS.includes(color) && !RESERVED_FONTS.includes(font);
}

// weeks the commissioner agent picked are locked: no adding games or moving
// the 2x. removing stays open, but only for broken games (see games-workspace)
async function requireHandPicked(supabase: Awaited<ReturnType<typeof createClient>>, weekId: number) {
  const { data } = await supabase.from("weeks").select("auto_slate").eq("id", weekId).single();
  // with the commissioner turned off, its old weeks aren't locked anymore
  const { data: settings } = await supabase.from("board_settings").select("commissioner_enabled").eq("id", 1).maybeSingle();
  if (data?.auto_slate && settings?.commissioner_enabled !== false) throw new Error("this week's games were picked by the commissioner and are locked");
}

// ---------------------------------------------------------------- slate swaps
// a commissioner week can only change through a swap every admin approves.
// the database enforces it (guard_locked_slate / apply_slate_swap in 0029).

export async function proposeSwap(weekId: number, outGameId: number, league: League, espnId: string, espnWeek: number, seasonType: number) {
  const me = await requireAdmin();
  const supabase = await createClient();
  const { data: out } = await supabase.from("games").select("week_id, kickoff, status, away_abbr, home_abbr").eq("id", outGameId).single();
  if (!out || out.week_id !== weekId) return { error: "that game isn't on this week" };
  if (isLocked(out)) return { error: "that game already kicked off" };

  const schedule = await fetchSchedule(league, { week: espnWeek, seasonType });
  const g = schedule.games.find((x) => x.espnId === espnId);
  if (!g || isLocked({ kickoff: g.kickoff, status: g.status })) return { error: "that game already started or isn't on espn" };
  const { data: dupe } = await supabase.from("games").select("id").eq("week_id", weekId).eq("espn_id", espnId).maybeSingle();
  if (dupe) return { error: "that game is already on the board" };

  const outLabel = `${out.away_abbr} at ${out.home_abbr}`;
  const inLabel = `${g.awayAbbr} at ${g.homeAbbr}`;
  const { data: swap, error } = await supabase
    .from("slate_swaps")
    .insert({
      week_id: weekId,
      out_game_id: outGameId,
      out_label: outLabel,
      in_espn_id: espnId,
      in_league: league,
      in_label: inLabel,
      in_kickoff: g.kickoff,
      espn_week: espnWeek,
      espn_season_type: seasonType,
      proposed_by: me.id,
    })
    .select("id")
    .single();
  if (error) return { error: error.code === "23505" ? "there's already a swap pending for that game" : "couldn't propose that swap" };
  await supabase.from("slate_swap_votes").insert({ swap_id: swap.id, admin_id: me.id, approve: true });

  try {
    await postToDiscord({
      username: "the board",
      title: "swap proposed",
      description: `${me.name.toLowerCase()} wants to swap **${outLabel}** for **${inLabel}**. it goes through only if every admin approves.`,
    });
  } catch (e) {
    console.error("swap discord post failed", e);
  }
  const applied = await applyIfApproved(swap.id);
  revalidatePath("/", "layout");
  return { ok: true, applied };
}

export async function voteSwap(swapId: number, approve: boolean) {
  const me = await requireAdmin();
  const supabase = await createClient();
  const { data: swap } = await supabase.from("slate_swaps").select("status, out_label, in_label").eq("id", swapId).single();
  if (!swap || swap.status !== "pending") return { error: "that swap isn't pending anymore" };
  const { error } = await supabase.from("slate_swap_votes").upsert({ swap_id: swapId, admin_id: me.id, approve });
  if (error) return { error: "couldn't save your vote" };

  let applied = false;
  if (!approve) {
    await supabase.from("slate_swaps").update({ status: "rejected" }).eq("id", swapId);
    try {
      await postToDiscord({
        username: "the board",
        title: "swap rejected",
        description: `**${swap.out_label}** stays on the board. ${me.name.toLowerCase()} said no to swapping in ${swap.in_label}.`,
      });
    } catch (e) {
      console.error("swap discord post failed", e);
    }
  } else {
    applied = await applyIfApproved(swapId);
  }
  revalidatePath("/", "layout");
  return { ok: true, applied };
}

// whoever proposed a swap can take it back while it's still pending
export async function cancelSwap(swapId: number) {
  const me = await requireAdmin();
  const supabase = await createClient();
  const { data: rows } = await supabase
    .from("slate_swaps")
    .update({ status: "cancelled" })
    .eq("id", swapId)
    .eq("proposed_by", me.id)
    .eq("status", "pending")
    .select("kind, out_label, in_label");
  const swap = rows?.[0];
  if (!swap) return { error: "that swap isn't pending anymore" };
  try {
    await postToDiscord({
      username: "the board",
      title: swap.kind === "feature" ? "2x move cancelled" : "swap cancelled",
      description:
        swap.kind === "feature"
          ? `${me.name.toLowerCase()} took back moving the 2x to **${swap.in_label}**.`
          : `${me.name.toLowerCase()} took back swapping **${swap.out_label}** for **${swap.in_label}**. the board stays as is.`,
    });
  } catch (e) {
    console.error("swap discord post failed", e);
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

// moving the 2x to another game already on the board, same approval rule
export async function proposeFeatureMove(weekId: number, gameId: number) {
  const me = await requireAdmin();
  const supabase = await createClient();
  const { data: games } = await supabase.from("games").select("id, kickoff, status, featured, away_abbr, home_abbr").eq("week_id", weekId);
  const target = games?.find((g) => g.id === gameId);
  const current = games?.find((g) => g.featured);
  if (!target) return { error: "that game isn't on this week" };
  if (target.featured) return { error: "that's already the 2x game" };
  if (isLocked(target)) return { error: "that game already kicked off" };
  if (current && isLocked(current)) return { error: "the 2x game already kicked off" };

  const label = (g: { away_abbr: string; home_abbr: string }) => `${g.away_abbr} at ${g.home_abbr}`;
  const { data: swap, error } = await supabase
    .from("slate_swaps")
    .insert({
      week_id: weekId,
      kind: "feature",
      out_game_id: current?.id ?? null,
      out_label: current ? label(current) : "",
      feature_game_id: target.id,
      in_label: label(target),
      proposed_by: me.id,
    })
    .select("id")
    .single();
  if (error) return { error: error.code === "23505" ? "there's already a pending change for the 2x game" : "couldn't propose that" };
  await supabase.from("slate_swap_votes").insert({ swap_id: swap.id, admin_id: me.id, approve: true });

  try {
    await postToDiscord({
      username: "the board",
      title: "2x move proposed",
      description: `${me.name.toLowerCase()} wants to make **${label(target)}** the 2x game${current ? ` instead of **${label(current)}**` : ""}. it only happens if every admin approves.`,
    });
  } catch (e) {
    console.error("swap discord post failed", e);
  }
  const applied = await applyIfApproved(swap.id);
  revalidatePath("/", "layout");
  return { ok: true, applied };
}

// once every admin has approved, pull fresh details from espn and swap it in
async function applyIfApproved(swapId: number) {
  const supabase = await createClient();
  const [{ data: swap }, { data: admins }, { data: votes }] = await Promise.all([
    supabase.from("slate_swaps").select("*").eq("id", swapId).single(),
    supabase.from("profiles").select("id").eq("is_admin", true),
    supabase.from("slate_swap_votes").select("admin_id, approve").eq("swap_id", swapId),
  ]);
  if (!swap || swap.status !== "pending") return false;
  const yes = new Set((votes ?? []).filter((v) => v.approve).map((v) => v.admin_id));
  if (!(admins ?? []).every((a) => yes.has(a.id))) return false;

  if (swap.kind === "feature") {
    const { error } = await supabase.rpc("apply_slate_swap", { sid: swapId, game: null });
    if (error) throw error;
    const { data: after } = await supabase.from("slate_swaps").select("status").eq("id", swapId).single();
    if (after?.status !== "done") return false;
    try {
      await postToDiscord({
        username: "the board",
        title: "2x moved",
        description: `every admin signed off: the 2x is now **${swap.in_label}**${swap.out_label ? ` (was ${swap.out_label})` : ""}.`,
      });
    } catch (e) {
      console.error("swap discord post failed", e);
    }
    return true;
  }

  const schedule = await fetchSchedule(swap.in_league as League, { week: swap.espn_week, seasonType: swap.espn_season_type });
  const g = schedule.games.find((x) => x.espnId === swap.in_espn_id);
  if (!g) {
    await supabase.from("slate_swaps").update({ status: "expired" }).eq("id", swapId);
    return false;
  }
  const { error } = await supabase.rpc("apply_slate_swap", { sid: swapId, game: toGameRow(swap.week_id, g) });
  if (error) throw error;
  const { data: after } = await supabase.from("slate_swaps").select("status").eq("id", swapId).single();
  if (after?.status !== "done") return false;
  try {
    await postToDiscord({
      username: "the board",
      title: "swap approved",
      description: `every admin signed off: **${swap.in_label}** replaces **${swap.out_label}**. if you picked ${swap.out_label}, pick the new game.`,
    });
  } catch (e) {
    console.error("swap discord post failed", e);
  }
  return true;
}

// ---------------------------------------------------------------- discord

export async function setDiscordId(userId: string, discordId: string) {
  await requireAdmin();
  const v = discordId.trim();
  if (v && !/^\d{15,21}$/.test(v)) return { error: "that doesn't look like a discord user id" };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_discord_id", { uid: userId, did: v });
  if (error) return { error: "couldn't save that" };
  return { ok: true };
}

// admins can rename anyone, e.g. to fix a nickname
export async function adminSetName(userId: string, name: string) {
  await requireAdmin();
  const clean = name.trim();
  if (!clean || clean.length > 40) return { error: "names are 1 to 40 characters" };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_name", { uid: userId, new_name: clean });
  if (error) return { error: "couldn't save that name" };
  revalidatePath("/", "layout");
  return { ok: true };
}

// ---------------------------------------------------------------- settings

const SETTING_KEYS = [
  "commissioner_enabled", "games_per_week", "leagues", "fill_short", "min_games", "featured_league",
  "pick_weekday", "pick_hour", "ai_player_enabled", "discord_enabled", "post_slate", "post_ai_picks",
  "post_reminders", "post_recap", "post_alerts",
] as const;

export async function saveSettings(patch: Record<string, unknown>) {
  await requireAdmin();
  const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => (SETTING_KEYS as readonly string[]).includes(k)));
  if (!Object.keys(clean).length) return { error: "nothing to save" };
  const supabase = await createClient();
  const { error } = await supabase.from("board_settings").update({ ...clean, updated_at: new Date().toISOString() }).eq("id", 1);
  if (error) return { error: "couldn't save that" };
  revalidatePath("/admin");
  return { ok: true };
}

export async function setSecret(name: "anthropic_key" | "discord_webhook", value: string) {
  await requireAdmin();
  const v = value.trim();
  if (name === "discord_webhook" && v && !/^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(v))
    return { error: "that doesn't look like a discord webhook link" };
  if (name === "anthropic_key" && v && !v.startsWith("sk-ant-")) return { error: "that doesn't look like an anthropic api key" };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_secret", { name, value: v });
  if (error) return { error: "couldn't save that" };
  revalidatePath("/admin");
  return { ok: true };
}

// ---------------------------------------------------------------- champion picks

export async function setChampionPick(season: number, league: "ncaaf" | "nfl", team: string | null) {
  const supabase = await createClient();
  const me = await getMe();
  if (!me) return { error: "you got signed out, refresh and sign back in" };
  const { error } = await supabase.rpc("set_champion_pick", { p_season: season, p_league: league, p_team: team });
  if (error) return { error: error.message.includes("locked") ? "champion picks are locked" : "couldn't save that pick" };
  revalidatePath("/");
  return { ok: true };
}
