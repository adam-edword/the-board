import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CrownIcon, TrophyIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { getMe, getSeasons } from "@/lib/data";
import { getSeasonResults, ordinal, type Standing } from "@/lib/season-results";
import { firstName } from "@/lib/format";
import { markerStyle } from "@/lib/markers";
import type { Profile } from "@/lib/types";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TrophyViewer } from "@/components/trophy-viewer";
import { SeenSeason } from "./seen-season";

// the end-of-season screen: the podium, both champions with their trophies,
// your own season, and the awards. admins can look early with ?preview=1.

export default async function SeasonPage(props: PageProps<"/season/[year]">) {
  const me = await getMe();
  if (!me) redirect("/login");
  if (!me.approved) redirect("/");
  const { year } = await props.params;
  const { preview } = await props.searchParams;
  const season = Number(year);
  const seasons = await getSeasons();
  if (!Number.isInteger(season) || !seasons.includes(season)) notFound();

  const results = await getSeasonResults(season, me.id, seasons[0]);
  if (!results) notFound();
  const previewing = !results.final && me.is_admin && preview === "1";
  if (!results.final && !previewing) redirect("/standings");

  const name = (m: Profile, size: number) => (
    <span style={{ ...markerStyle({ color: m.marker_color, font: m.marker_font }), fontSize: size }}>{firstName(m.name).toLowerCase()}</span>
  );
  const names = (list: Standing[], size: number) => (
    <span className="inline-flex flex-wrap items-baseline justify-center gap-x-4">
      {list.map((r) => (
        <span key={r.member.id}>{name(r.member, size)}</span>
      ))}
    </span>
  );
  const champ = results.grand[0];
  const runnerUp = results.standings.find((r) => r.points < (champ?.points ?? 0));
  const margin = champ && runnerUp ? champ.points - runnerUp.points : 0;
  const podium = [results.podium[1], results.podium[0], results.podium[2]];

  return (
    <div className="relative mx-auto max-w-5xl space-y-5 pb-10">
      <SeenSeason season={season} />
      <Confetti />

      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">the {season} season, final</p>
        {previewing && <Badge variant="outline">admin preview, the season isn&apos;t over yet</Badge>}
      </div>

      {/* the podium: the hero */}
      <Card className="overflow-hidden pb-0">
        <CardContent className="flex flex-col items-center px-4 pt-6 sm:px-8">
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <CrownIcon className="size-4 text-live" /> <span className="text-foreground">grand champion</span>
          </p>
          {champ ? (
            <div className="write-in mt-2 -rotate-2 text-center leading-none">{names(results.grand, 96)}</div>
          ) : (
            <p className="mt-4 text-muted-foreground">no points on the board yet.</p>
          )}
          {champ && (
            <p className="mt-3 text-center text-sm text-muted-foreground">
              {champ.points} points · {champ.correct}-{champ.decided - champ.correct}
              {results.grand.length > 1 ? " · a tie at the top" : margin ? ` · won it by ${margin}` : ""}
            </p>
          )}

          <div className="mt-8 grid w-full max-w-3xl grid-cols-3 items-end gap-2 sm:gap-4">
            {podium.map((r, i) => {
              const place = i === 1 ? 1 : i === 0 ? 2 : 3;
              if (!r) return <div key={i} />;
              return (
                <div key={r.member.id} className="flex min-w-0 flex-col items-center">
                  <div className="relative">
                    {place === 1 && <CrownIcon className="absolute -top-6 left-1/2 size-7 -translate-x-1/2 -rotate-6 fill-live/25 text-live" />}
                    <Avatar
                      className={cn(
                        "ring-offset-card ring-2 ring-offset-2",
                        place === 1 ? "size-20 ring-live sm:size-24" : "size-14 sm:size-16",
                        place === 2 && "ring-zinc-300",
                        place === 3 && "ring-amber-700",
                      )}
                    >
                      {r.member.avatar_url && <AvatarImage src={r.member.avatar_url} alt="" referrerPolicy="no-referrer" />}
                      <AvatarFallback>{firstName(r.member.name).slice(0, 1).toUpperCase()}</AvatarFallback>
                    </Avatar>
                  </div>
                  <div className="mt-2 mb-3 max-w-full truncate text-center">{name(r.member, place === 1 ? 30 : 24)}</div>
                  <div
                    className={cn(
                      "podium-rise flex w-full flex-col items-center gap-0.5 rounded-t-xl pt-4",
                      place === 1 ? "h-40 bg-live/10 ring-1 ring-live/40 ring-inset" : "bg-muted ring-1 ring-foreground/10 ring-inset",
                      place === 2 && "h-28",
                      place === 3 && "h-20",
                    )}
                    style={{ animationDelay: `${place === 3 ? 0.2 : place === 2 ? 0.6 : 1.0}s` }}
                  >
                    <span className={cn("text-xs text-muted-foreground", place === 1 && "text-live")}>{ordinal(place)}</span>
                    <span className="text-2xl font-semibold tabular-nums">{r.points}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* the two titles, side by side and equal */}
      <div className="grid gap-4 md:grid-cols-2">
        <TitleCard
          title="grand champion"
          icon={<CrownIcon className="size-4 text-live" />}
          kind="grand"
          stone="rubies"
          who={results.grand}
          names={names}
          line="most points over the whole season, playoffs and champion picks included."
        />
        <TitleCard
          title="regular season champion"
          icon={<TrophyIcon className="size-4 text-live" />}
          kind="regular"
          stone="emeralds"
          who={results.regular}
          names={names}
          line="most points before the playoffs started."
        />
      </div>

      {results.you && (
        <Card>
          <CardHeader>
            <CardTitle>your season</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-8">
            <div>
              <p className="text-4xl font-semibold tracking-tight">{ordinal(results.you.rank)}</p>
              <p className="text-sm text-muted-foreground">
                of {results.you.of} · {results.you.points} points · {results.you.correct}-{results.you.decided - results.you.correct}
              </p>
            </div>
            <ul className="divide-y text-sm text-muted-foreground">
              {results.you.bestWeek && (
                <li className="py-1.5">
                  best week: <span className="text-foreground">{results.you.bestWeek.label}</span>, {results.you.bestWeek.points} points
                </li>
              )}
              <li className="py-1.5">
                against the coin: <span className="text-foreground">{results.you.coin.w}-{results.you.coin.l}</span>
                {results.you.coin.t ? `-${results.you.coin.t}` : ""} in weeks
              </li>
              {results.you.championPicks.map((c) => (
                <li key={c.league} className="py-1.5">
                  {c.league} pick: <span className="text-foreground">{c.team}</span>
                  {c.result === "won" ? ", called it" : c.result === "lost" ? ", didn't make it" : ""}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {results.awards.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>season awards</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1">
              {results.awards.map((a) => (
                <div key={a.title} className="w-56 shrink-0 snap-start rounded-lg bg-muted/40 p-3 ring-1 ring-foreground/10 ring-inset">
                  <p className="text-xs text-muted-foreground">{a.title}</p>
                  <div className="my-1.5 truncate">{name(a.member, 24)}</div>
                  <p className="text-xs text-muted-foreground">{a.detail}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex gap-2">
        <Button asChild>
          <Link href={`/standings?season=${season}`}>see the final standings</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/">back to the board</Link>
        </Button>
      </div>
    </div>
  );
}

function TitleCard({ title, icon, kind, stone, who, names, line }: {
  title: string;
  icon: React.ReactNode;
  kind: "grand" | "regular";
  stone: string;
  who: Standing[];
  names: (list: Standing[], size: number) => React.ReactNode;
  line: string;
}) {
  const top = who[0];
  return (
    <Card className="ring-live/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          {icon} {title}
        </CardTitle>
        <CardDescription>{line}</CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-4">
        <TrophyViewer kind={kind} className="h-56 w-40 shrink-0 sm:h-64 sm:w-48" />
        <div className="min-w-0">
          {top ? <div className="write-in -rotate-2 leading-none">{names(who, 52)}</div> : <p className="text-muted-foreground">nobody yet</p>}
          {top && (
            <p className="mt-3 text-sm text-muted-foreground">
              {top.points} points · {top.correct}-{top.decided - top.correct}
            </p>
          )}
          <p className="mt-1 text-xs text-muted-foreground">silver, set with {stone}</p>
        </div>
      </CardContent>
    </Card>
  );
}

// a one-time sprinkle of confetti at the top of the page (css only), laid out once
const CONFETTI = (() => {
  let seed = 11;
  const r = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  const colors = ["var(--color-live)", "#fafafa", "#fde68a", "#a1a1a1"];
  return Array.from({ length: 48 }, () => ({
    left: `${r() * 100}%`,
    background: colors[Math.floor(r() * colors.length)],
    animationDelay: `${r() * 1.2}s`,
    animationDuration: `${2.4 + r() * 1.8}s`,
    transform: `rotate(${r() * 360}deg)`,
  }));
})();

function Confetti() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-4 h-[28rem] overflow-hidden">
      {CONFETTI.map((style, i) => (
        <span key={i} className="confetti-fall absolute block h-2.5 w-1.5 rounded-[1px]" style={style} />
      ))}
    </div>
  );
}
