"use client";

import { useOptimistic, useTransition } from "react";
import { CrownIcon, LockIcon, TrophyIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { setChampionPick } from "@/app/actions";
import { markerStyle, type Marker } from "@/lib/markers";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TeamLogo } from "./team-logo";
import { CoinIcon } from "./coin-icon";
import { useTimeZone } from "@/lib/use-time-zone";

type League = "ncaaf" | "nfl";
export type ChampionRace = {
  season: number;
  league: League;
  teams: { abbr: string; name: string; logo: string | null; seed: number | null }[];
  locks_at: string;
  winner_abbr: string | null;
  points: number;
  locked: boolean; // worked out on the server when the page loads
};

const TITLE: Record<League, string> = { ncaaf: "national championship", nfl: "super bowl" };

// "who wins it all?" cards above the board while a playoff race is open (pick),
// locked (everyone's picks show), or just settled.
export function ChampionPicks({ races, mine, picks, markers }: {
  races: ChampionRace[];
  mine: Record<string, string>; // league -> my team
  picks: { user_id: string; league: League; team_abbr: string }[]; // everyone's, once locked
  markers: Record<string, Marker>;
}) {
  const tz = useTimeZone();
  if (!races.length) return null;
  return (
    <div className={cn("grid gap-3", races.length > 1 && "md:grid-cols-2")}>
      {races.map((r) => (
        <RaceCard key={r.league} race={r} mine={mine[r.league] ?? null} picks={picks.filter((p) => p.league === r.league)} markers={markers} tz={tz} />
      ))}
    </div>
  );
}

function RaceCard({ race, mine, picks, markers, tz }: {
  race: ChampionRace;
  mine: string | null;
  picks: { user_id: string; team_abbr: string }[];
  markers: Record<string, Marker>;
  tz: string;
}) {
  const [shown, setShown] = useOptimistic(mine);
  const [pending, start] = useTransition();
  const locked = race.locked;
  const when = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    .format(new Date(race.locks_at))
    .toLowerCase();

  function choose(abbr: string) {
    if (locked) return;
    const next = shown === abbr ? null : abbr;
    start(async () => {
      setShown(next);
      const res = await setChampionPick(race.season, race.league, next);
      if (res?.error) toast.error(res.error);
    });
  }

  const byTeam = new Map<string, Marker[]>();
  for (const p of picks) {
    const m = markers[p.user_id];
    if (m) byTeam.set(p.team_abbr, [...(byTeam.get(p.team_abbr) ?? []), m]);
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <TrophyIcon className="size-4 text-live" />
          who wins the {TITLE[race.league]}?
        </CardTitle>
        <CardDescription>
          {race.winner_abbr ? (
            <>
              {race.teams.find((t) => t.abbr === race.winner_abbr)?.name.toLowerCase() ?? race.winner_abbr} won it all. everyone who called it got{" "}
              {race.points} points.
            </>
          ) : locked ? (
            <span className="flex items-center gap-1">
              <LockIcon className="size-3" /> locked. right pick is worth {race.points} points.
            </span>
          ) : (
            <>
              {shown ? "you can change it until" : "pick before"} the first playoff kickoff, {when}. right pick is worth {race.points} points.
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className={cn("grid gap-1.5", locked ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-3 sm:grid-cols-4")}>
          {race.teams.map((t) => {
            const picked = shown === t.abbr;
            const won = race.winner_abbr === t.abbr;
            const out = !!race.winner_abbr && !won;
            const who = byTeam.get(t.abbr) ?? [];
            if (locked)
              return (
                <li
                  key={t.abbr}
                  className={cn(
                    "flex min-h-9 items-center gap-2 rounded-lg border px-2 py-1.5",
                    won && "border-live/50 bg-live/10",
                    out && "opacity-45",
                    !who.length && !won && "opacity-60",
                  )}
                >
                  <TeamLogo src={t.logo} size={20} />
                  <span className="w-12 shrink-0 text-xs font-semibold">
                    {won && <CrownIcon className="mr-0.5 inline size-3 text-live" />}
                    {t.abbr}
                  </span>
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    {who.map((m) =>
                      m.bot ? (
                        <CoinIcon key="coin" className="size-3.5" />
                      ) : (
                        <span key={m.id} style={{ ...markerStyle(m), fontSize: undefined }} className={cn("text-sm leading-none", out && "line-through")}>
                          {m.name}
                        </span>
                      ),
                    )}
                  </span>
                </li>
              );
            return (
              <li key={t.abbr}>
                <button
                  type="button"
                  onClick={() => choose(t.abbr)}
                  disabled={pending}
                  aria-pressed={picked}
                  className={cn(
                    "flex w-full flex-col items-center gap-1 rounded-lg border px-1 py-2 text-xs transition-colors hover:bg-muted/50",
                    picked && "border-foreground/60 bg-muted ring-1 ring-foreground/40",
                  )}
                >
                  <TeamLogo src={t.logo} size={28} />
                  <span className="font-semibold">
                    {t.seed ? <span className="mr-0.5 font-mono text-[10px] text-muted-foreground">{t.seed}</span> : null}
                    {t.abbr}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
