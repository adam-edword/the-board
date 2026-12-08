import { redirect } from "next/navigation";
import { CalendarPlusIcon, RefreshCwIcon, TrashIcon } from "lucide-react";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { PROFILE_COLUMNS, getMe, getMembers, getWeekData, getWeeks } from "@/lib/data";
import type { Profile } from "@/lib/types";
import { deleteWeek, refreshScores, renameWeek, startNewSeason } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ConfirmButton } from "@/components/confirm-button";
import { AdminShell } from "./admin-shell";
import { ADMIN_TABS, type AdminTab } from "./admin-tabs";
import { GamesTab } from "./games-tab";
import { PeopleTab } from "./people-tab";
import { PickFixer } from "./pick-fixer";
import { SettingsTab } from "./settings-tab";
import { getSettings } from "@/lib/settings";


export default async function AdminPage(props: PageProps<"/admin">) {
  const me = await getMe();
  if (!me?.is_admin) redirect("/");

  const sp = await props.searchParams;
  const tab: AdminTab = ADMIN_TABS.some((t) => t.key === sp.tab) ? (sp.tab as AdminTab) : "games";
  const weeks = await getWeeks();
  const week = weeks.find((w) => String(w.id) === sp.week) ?? weeks[0];
  // weeks are newest first, so the one before this is next in the list
  const after = week ? weeks[weeks.indexOf(week) + 1] : undefined;
  const prevWeek = after && after.season === week?.season ? after : undefined;

  const supabase = await createClient();
  const [{ data: profiles }, weekData, members, { data: discordIds }, settings, { data: hintRows }] = await Promise.all([
    supabase.from("profiles").select(PROFILE_COLUMNS).eq("is_bot", false).order("created_at"),
    week ? getWeekData(week.id) : null,
    getMembers(),
    // admin-only, for tagging people in discord
    supabase.rpc("admin_discord_ids"),
    getSettings(),
    supabase.rpc("admin_secret_hints"),
  ]);
  const [{ data: alerts }, { data: syncState }] = await Promise.all([
    supabase.from("alerts").select("key, message, fails, first_at, notified_at").order("first_at"),
    createAdminClient().from("sync_state").select("cron_at").eq("id", 1).maybeSingle(),
  ]);
  const hint = (hintRows as { anthropic_key: string | null; discord_webhook: string | null }[] | null)?.[0];
  const hints = {
    anthropic_key: hint?.anthropic_key ?? null,
    discord_webhook: hint?.discord_webhook ?? null,
    anthropic_env: !!process.env.ANTHROPIC_API_KEY,
    discord_env: !!process.env.DISCORD_WEBHOOK_URL,
  };
  const discord = Object.fromEntries(((discordIds ?? []) as { id: string; discord_id: string | null }[]).map((d) => [d.id, d.discord_id ?? ""]));
  const people = (profiles ?? []) as Profile[];
  const waiting = people.filter((p) => !p.approved).length;

  // newest season first, each linking to its latest week
  const seasons = [...new Set(weeks.map((w) => w.season))].map((y) => ({
    season: y,
    firstWeekId: weeks.find((w) => w.season === y)!.id,
  }));
  const currentSeason = seasons[0]?.season ?? new Date().getFullYear();

  const noWeeks = <p className="text-sm text-muted-foreground">no weeks yet. hit &quot;new week&quot; to start one.</p>;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <h1 className="font-heading text-2xl font-semibold tracking-tight">admin</h1>

      <AdminShell
        weeks={week ? weeks.filter((w) => w.season === week.season) : weeks}
        seasons={seasons}
        season={week?.season ?? null}
        weekId={week?.id ?? null}
        initialTab={tab}
        waiting={waiting}
        panels={{
          games:
            week && weekData ? (
              <GamesTab weekId={week.id} prevWeekId={prevWeek?.id ?? null} label={week.label} games={weekData.games} locked={week.auto_slate && settings.commissioner_enabled} />
            ) : (
              noWeeks
            ),
          fix:
            week && weekData ? (
              weekData.games.length ? (
                <Card>
                  <CardHeader>
                    <CardTitle>fix picks for {week.label}</CardTitle>
                    <CardDescription>
                      set anyone&apos;s picks, even after kickoff. changes here show with an asterisk.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <PickFixer
                      key={week.id}
                      weekId={week.id}
                      games={weekData.games}
                      picks={weekData.picks}
                      adjustments={weekData.adjustments}
                      members={members}
                    />
                  </CardContent>
                </Card>
              ) : (
                <p className="text-sm text-muted-foreground">add some games to {week.label} first.</p>
              )
            ) : (
              noWeeks
            ),
          people: <PeopleTab people={people} meId={me.id} discord={discord} />,
          week: week ? (
            <Card className="max-w-xl">
              <CardHeader>
                <CardTitle>{week.label} settings</CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                <form action={renameWeek.bind(null, week.id)} className="flex gap-2">
                  <Input key={week.id} name="label" defaultValue={week.label} aria-label="week name" />
                  <Button type="submit" variant="outline">
                    rename
                  </Button>
                </form>
                <form action={refreshScores} className="space-y-1">
                  <Button type="submit" variant="outline">
                    <RefreshCwIcon /> refresh scores from espn
                  </Button>
                  <p className="text-xs text-muted-foreground">scores update on their own; this just forces it now.</p>
                </form>
                <form action={deleteWeek.bind(null, week.id)}>
                  <ConfirmButton message={`delete ${week.label} and everyone's picks for it? can't undo this.`}>
                    <TrashIcon /> delete {week.label}
                  </ConfirmButton>
                </form>
              </CardContent>
            </Card>
          ) : (
            noWeeks
          ),
          season: (
            <Card className="max-w-xl">
              <CardHeader>
                <CardTitle>season</CardTitle>
                <CardDescription>
                  when {currentSeason} is over, start {currentSeason + 1}. {currentSeason} stays viewable in standings
                  with its champion, and the new season starts fresh at week 0.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form action={startNewSeason}>
                  <ConfirmButton
                    variant="outline"
                    message={`wrap up ${currentSeason} and start the ${currentSeason + 1} season? standings reset for the new season (${currentSeason} is kept as an archive).`}
                  >
                    <CalendarPlusIcon /> start {currentSeason + 1} season
                  </ConfirmButton>
                </form>
              </CardContent>
            </Card>
          ),
          settings: (
            <div className="max-w-2xl">
              <SettingsTab initial={settings} hints={hints} alerts={alerts ?? []} cronAt={syncState?.cron_at ?? null} />
            </div>
          ),
        }}
      />
    </div>
  );
}
