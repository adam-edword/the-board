import "server-only";
import { createAdminClient } from "@/lib/supabase/server";
import type { League } from "@/lib/espn";

// the board's settings (admin > settings, table board_settings) and its keys
// (board_secrets). keys fall back to the env vars this app started with.

export type LeagueSetting = { on: boolean; target: number };
export type DiscordKind = "slate" | "ai_picks" | "reminders" | "recap" | "alerts" | "outbox";

export type BoardSettings = {
  commissioner_enabled: boolean;
  games_per_week: number;
  leagues: Record<League, LeagueSetting>;
  fill_short: boolean;
  min_games: number;
  featured_league: League;
  pick_weekday: number;
  pick_hour: number;
  ai_player_enabled: boolean;
  discord_enabled: boolean;
  post_slate: boolean;
  post_ai_picks: boolean;
  post_reminders: boolean;
  post_recap: boolean;
  post_alerts: boolean;
};

export const DEFAULT_SETTINGS: BoardSettings = {
  commissioner_enabled: false,
  games_per_week: 9,
  leagues: { ncaaf: { on: true, target: 6 }, nfl: { on: true, target: 3 } },
  fill_short: true,
  min_games: 3,
  featured_league: "ncaaf",
  pick_weekday: 2,
  pick_hour: 9,
  ai_player_enabled: false,
  discord_enabled: true,
  post_slate: true,
  post_ai_picks: true,
  post_reminders: true,
  post_recap: true,
  post_alerts: true,
};

export async function getSettings(): Promise<BoardSettings> {
  const { data } = await createAdminClient().from("board_settings").select("*").eq("id", 1).maybeSingle();
  const s = { ...DEFAULT_SETTINGS, ...(data ?? {}) } as BoardSettings;
  s.leagues = { ...DEFAULT_SETTINGS.leagues, ...(data?.leagues ?? {}) };
  return s;
}

export async function getSecrets() {
  const { data } = await createAdminClient().from("board_secrets").select("anthropic_key, discord_webhook").eq("id", 1).maybeSingle();
  return {
    anthropicKey: data?.anthropic_key || process.env.ANTHROPIC_API_KEY || null,
    discordWebhook: data?.discord_webhook || process.env.DISCORD_WEBHOOK_URL || null,
  };
}

/** the discord webhook to post this kind of message to, or null when it's turned off */
export async function discordUrl(kind: DiscordKind): Promise<string | null> {
  if (!process.env.SUPABASE_SECRET_KEY) return process.env.DISCORD_WEBHOOK_URL ?? null;
  const [s, { discordWebhook }] = await Promise.all([getSettings(), getSecrets()]);
  if (!discordWebhook || !s.discord_enabled) return null;
  const on: Record<DiscordKind, boolean> = {
    slate: s.post_slate,
    ai_picks: s.post_ai_picks,
    reminders: s.post_reminders,
    recap: s.post_recap,
    alerts: s.post_alerts,
    outbox: true,
  };
  return on[kind] ? discordWebhook : null;
}
