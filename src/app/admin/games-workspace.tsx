"use client";

import { useCallback, useEffect, useOptimistic, useState, useTransition } from "react";
import { ArrowLeftRightIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, Loader2Icon, PlusIcon, StarIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { addGame, cancelSwap, proposeFeatureMove, proposeSwap, removeGame, setFeatured, voteSwap } from "@/app/actions";
import { cn } from "@/lib/utils";
import { isLocked, kickoffLabel } from "@/lib/format";
import { useTimeZone } from "@/lib/use-time-zone";
import type { EspnGame, League, Schedule } from "@/lib/espn";
import type { Game } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TeamLogo } from "@/components/team-logo";

// ---------------------------------------------------------------- slate state
// every change shows up instantly (optimistic) and saves in the background.
// if a save fails, the change rolls back and a toast says so.

type Change =
  | { type: "add"; game: Game }
  | { type: "remove"; id: number }
  | { type: "feature"; id: number; on: boolean };

function applyChange(games: Game[], c: Change): Game[] {
  if (c.type === "add") return games.some((g) => g.espn_id === c.game.espn_id) ? games : [...games, c.game];
  if (c.type === "remove") return games.filter((g) => g.id !== c.id);
  return games.map((g) => ({ ...g, featured: c.on ? g.id === c.id : g.id === c.id ? false : g.featured }));
}

// placeholder row for a game that's still saving
function draftGame(weekId: number, league: League, e: EspnGame): Game {
  return {
    id: -Number(e.espnId),
    week_id: weekId,
    league,
    espn_id: e.espnId,
    kickoff: e.kickoff,
    home_name: e.homeName,
    home_abbr: e.homeAbbr,
    home_logo: e.homeLogo,
    home_rank: e.homeRank,
    away_name: e.awayName,
    away_abbr: e.awayAbbr,
    away_logo: e.awayLogo,
    away_rank: e.awayRank,
    home_score: e.homeScore,
    away_score: e.awayScore,
    status: e.status,
    status_detail: e.statusDetail,
    network: e.network,
    winner: e.winner,
    featured: false,
    big_game: false,
    note: null,
  };
}

// the espn week the browser opens on per league (see games-tab.tsx)
export type StartWeeks = Partial<Record<League, { week: number; st: number }>>;

// a proposed change to a commissioner week (see games-tab.tsx)
export type SwapView = {
  id: number;
  // a game swap, or moving the 2x to another game on the board
  kind: "game" | "feature";
  outLabel: string;
  inLabel: string;
  status: "pending" | "done" | "rejected" | "expired" | "cancelled";
  proposedBy: string;
  approvedBy: string[];
  waitingOn: string[];
  canVote: boolean;
  canCancel: boolean; // i proposed it
};

export function GamesWorkspace({ weekId, label, games: serverGames, start, locked, swaps = [] }: {
  weekId: number;
  label: string;
  games: Game[];
  start: StartWeeks;
  // the commissioner picked these: only a swap every admin approves changes them
  locked: boolean;
  swaps?: SwapView[];
}) {
  const [games, change] = useOptimistic(serverGames, applyChange);
  const tz = useTimeZone();
  const [, startTransition] = useTransition();
  // the game being swapped out, while picking its replacement
  const [swapOut, setSwapOut] = useState<Game | null>(null);
  const [swapping, startSwap] = useTransition();

  function propose(league: League, e: EspnGame, schedule: Schedule) {
    if (!swapOut) return;
    const out = swapOut;
    startSwap(async () => {
      try {
        const res = await proposeSwap(weekId, out.id, league, e.espnId, schedule.week, schedule.seasonType);
        if (res?.error) return void toast.error(res.error);
        toast.success(res?.applied ? "swapped" : "swap proposed. waiting on the other admins");
        setSwapOut(null);
      } catch {
        toast.error("couldn't propose that swap");
      }
    });
  }

  function proposeStar(g: Game) {
    if (!window.confirm(`propose making ${g.away_abbr} at ${g.home_abbr} the 2x game? every admin has to approve.`)) return;
    startSwap(async () => {
      try {
        const res = await proposeFeatureMove(weekId, g.id);
        if (res?.error) return void toast.error(res.error);
        toast.success(res?.applied ? "2x moved" : "proposed. waiting on the other admins");
      } catch {
        toast.error("couldn't propose that");
      }
    });
  }

  function vote(id: number, approve: boolean) {
    startSwap(async () => {
      try {
        const res = await voteSwap(id, approve);
        if (res?.error) return void toast.error(res.error);
        toast.success(!approve ? "swap rejected" : res?.applied ? "swapped" : "approved. waiting on the other admins");
      } catch {
        toast.error("couldn't save your vote");
      }
    });
  }
  function cancel(id: number) {
    if (!window.confirm("cancel this proposal?")) return;
    startSwap(async () => {
      try {
        const res = await cancelSwap(id);
        if (res?.error) return void toast.error(res.error);
        toast.success("cancelled");
      } catch {
        toast.error("couldn't cancel that");
      }
    });
  }
  const sorted = [...games].sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.id - b.id);

  function run(c: Change, save: () => Promise<unknown>, failMsg: string) {
    startTransition(async () => {
      change(c);
      try {
        await save();
      } catch {
        toast.error(failMsg);
      }
    });
  }

  const add = (league: League, e: EspnGame, schedule: Schedule) =>
    run(
      { type: "add", game: draftGame(weekId, league, e) },
      () => addGame(weekId, league, e.espnId, schedule.week, schedule.seasonType),
      `couldn't add ${e.awayAbbr} at ${e.homeAbbr}`,
    );

  return (
    <div className={cn("grid items-start gap-5", (!locked || swapOut) && "lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]")}>
      <div className="space-y-5 lg:sticky lg:top-20">
      <Card>
        <CardHeader>
          <CardTitle>
            {label} <span className="text-muted-foreground">· {games.length} games</span>
          </CardTitle>
          <CardDescription>
            {locked
              ? "the commissioner picked these, so they're locked. swapping a game or moving the 2x (tap a star) takes every admin's approval."
              : "star one as the featured game (worth double points)."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {sorted.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              no games yet. add some from espn →
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {sorted.map((g) => {
                const saving = g.id < 0;
                return (
                  <li key={g.espn_id} className={cn("flex items-center gap-2 px-3 py-2 text-sm", saving && "opacity-60")}>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 font-medium">
                        <TeamLogo src={g.away_logo} size={18} />
                        {g.away_abbr}
                        <span className="text-muted-foreground">at</span>
                        <TeamLogo src={g.home_logo} size={18} />
                        {g.home_abbr}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {g.league === "nfl" ? "nfl" : "college"} · {kickoffLabel(g.kickoff, tz)}
                      </div>
                    </div>
                    {locked ? (
                      g.featured ? (
                        <StarIcon className="mx-2 size-4 fill-current text-live" />
                      ) : (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="propose as the 2x game"
                          title="propose as the 2x game"
                          className="text-muted-foreground"
                          disabled={swapping || isLocked(g)}
                          onClick={() => proposeStar(g)}
                        >
                          <StarIcon />
                        </Button>
                      )
                    ) : (
                      <Button
                        size="icon-sm"
                        variant={g.featured ? "secondary" : "ghost"}
                        aria-label={g.featured ? "unfeature" : "make featured"}
                        className={g.featured ? "text-live" : "text-muted-foreground"}
                        disabled={saving}
                        onClick={() =>
                          run(
                            { type: "feature", id: g.id, on: !g.featured },
                            () => setFeatured(weekId, g.id, !g.featured),
                            "couldn't change the featured game",
                          )
                        }
                      >
                        <StarIcon className={g.featured ? "fill-current" : ""} />
                      </Button>
                    )}
                    {locked ? (
                      <Button
                        size="sm"
                        variant={swapOut?.id === g.id ? "secondary" : "ghost"}
                        disabled={isLocked(g)}
                        onClick={() => setSwapOut(swapOut?.id === g.id ? null : g)}
                      >
                        <ArrowLeftRightIcon /> {swapOut?.id === g.id ? "cancel" : "swap"}
                      </Button>
                    ) : (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="remove game"
                        disabled={saving}
                        onClick={() =>
                          run({ type: "remove", id: g.id }, () => removeGame(g.id), `couldn't remove ${g.away_abbr} at ${g.home_abbr}`)
                        }
                      >
                        <XIcon />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {locked && swaps.length > 0 && <SwapList swaps={swaps} onVote={vote} onCancel={cancel} busy={swapping} />}
      </div>

      {!locked && <EspnBrowser added={new Set(games.map((g) => g.espn_id))} onAdd={add} start={start} />}
      {locked && swapOut && (
        <EspnBrowser
          added={new Set(games.map((g) => g.espn_id))}
          onAdd={propose}
          start={start}
          title={`swap out ${swapOut.away_abbr} at ${swapOut.home_abbr} for…`}
          actionLabel="swap in"
        />
      )}
    </div>
  );
}

function SwapList({ swaps, onVote, onCancel, busy }: {
  swaps: SwapView[];
  onVote: (id: number, approve: boolean) => void;
  onCancel: (id: number) => void;
  busy: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>swaps</CardTitle>
        <CardDescription>swaps and 2x moves go through once every admin approves. any admin can shut one down.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          {swaps.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {s.kind === "feature" && <span className="text-live">2x: </span>}
                  {s.outLabel || "none"} <span className="text-muted-foreground">→</span> {s.inLabel}
                </div>
                <div className="text-xs text-muted-foreground">
                  {s.proposedBy} proposed
                  {s.status === "pending"
                    ? ` · approved by ${s.approvedBy.join(", ") || "nobody"}${s.waitingOn.length ? ` · waiting on ${s.waitingOn.join(", ")}` : ""}`
                    : ` · ${s.status === "done" ? "swapped" : s.status}`}
                </div>
              </div>
              {s.status === "pending" && s.canVote && (
                <>
                  <Button size="sm" disabled={busy} onClick={() => onVote(s.id, true)}>
                    <CheckIcon /> approve
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onVote(s.id, false)}>
                    <XIcon /> reject
                  </Button>
                </>
              )}
              {s.status === "pending" && s.canCancel && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => onCancel(s.id)}>
                  <XIcon /> cancel
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- espn browser
// schedules load in the browser and are cached per week, and the weeks on
// either side get preloaded, so flipping around is instant after the first load.

const cache = new Map<string, Promise<Schedule>>();

function loadSchedule(league: League, week?: number, st?: number): Promise<Schedule> {
  const key = `${league}|${week ?? ""}|${st ?? ""}`;
  let p = cache.get(key);
  if (!p) {
    const q = new URLSearchParams({ league });
    if (week) q.set("week", String(week));
    if (st) q.set("st", String(st));
    p = fetch(`/api/schedule?${q}`).then(async (r) => {
      if (!r.ok) throw new Error("espn");
      const s = (await r.json()) as Schedule;
      cache.set(`${league}|${s.week}|${s.seasonType}`, Promise.resolve(s));
      return s;
    });
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

function EspnBrowser({ added, onAdd, start, title = "add games from espn", actionLabel = "add" }: {
  added: Set<string>;
  onAdd: (league: League, g: EspnGame, schedule: Schedule) => void;
  start: StartWeeks;
  title?: string;
  actionLabel?: string;
}) {
  const tz = useTimeZone();
  const [league, setLeague] = useState<League>("nfl");
  const [target, setTarget] = useState<{ week?: number; st?: number }>(start.nfl ?? {});
  const [top25, setTop25] = useState(false);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);

  const go = useCallback((l: League, week?: number, st?: number) => {
    setLoading(true);
    setError(false);
    setLeague(l);
    setTarget({ week, st });
  }, []);

  useEffect(() => {
    let live = true;
    loadSchedule(league, target.week, target.st)
      .then((s) => {
        if (!live) return;
        setSchedule(s);
        setLoading(false);
        // warm up the neighbors so the arrows are instant
        if (s.week > 1) loadSchedule(league, s.week - 1, s.seasonType).catch(() => {});
        loadSchedule(league, s.week + 1, s.seasonType).catch(() => {});
      })
      .catch(() => {
        if (!live) return;
        setError(true);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [league, target]);

  // preload the other league too
  useEffect(() => {
    const other = league === "nfl" ? "ncaaf" : "nfl";
    loadSchedule(other, start[other]?.week, start[other]?.st).catch(() => {});
  }, [league, start]);

  const shown = schedule?.games ?? [];
  let browse = league === "ncaaf" && top25 ? shown.filter((g) => g.homeRank || g.awayRank) : shown;
  if (league === "ncaaf") {
    // better-ranked team first, then the other team's rank, then kickoff. unranked last
    const key = (g: EspnGame) => [g.homeRank ?? 99, g.awayRank ?? 99].sort((x, y) => x - y);
    browse = [...browse].sort((x, y) => {
      const [xa, xb] = key(x);
      const [ya, yb] = key(y);
      return xa - ya || xb - yb || x.kickoff.localeCompare(y.kickoff);
    });
  }
  // the schedule shown can lag the league toggle for a beat while loading
  const stale = loading || (schedule !== null && schedule.games[0] && schedule.games[0].league !== league);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg bg-muted p-0.5">
            {(["nfl", "ncaaf"] as const).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => go(l, start[l]?.week, start[l]?.st)}
                className={cn(
                  "rounded-md px-3 py-1 text-sm",
                  league === l ? "bg-background font-medium shadow-sm" : "text-muted-foreground",
                )}
              >
                {l === "nfl" ? "nfl" : "college"}
              </button>
            ))}
          </div>
          {schedule && (
            <div className="flex items-center gap-1 text-sm">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="previous week"
                onClick={() => go(league, Math.max(1, schedule.week - 1), schedule.seasonType)}
              >
                <ChevronLeftIcon />
              </Button>
              <span className="min-w-20 text-center tabular-nums">
                {schedule.seasonType === 3 ? "playoffs " : "espn "}week {schedule.week}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="next week"
                onClick={() => go(league, schedule.week + 1, schedule.seasonType)}
              >
                <ChevronRightIcon />
              </Button>
            </div>
          )}
          {loading && <Loader2Icon className="size-4 animate-spin text-muted-foreground" />}
          <div className="ml-auto flex gap-1">
            {league === "ncaaf" && (
              <Button size="sm" variant={top25 ? "secondary" : "ghost"} onClick={() => setTop25((v) => !v)}>
                top 25
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => go(league, 1, schedule?.seasonType === 3 ? 2 : 3)}
            >
              {schedule?.seasonType === 3 ? "regular season" : "playoffs"}
            </Button>
          </div>
        </div>

        {error && <p className="text-sm text-destructive">couldn&apos;t reach espn, try again in a sec.</p>}
        {!error && !loading && browse.length === 0 && <p className="text-sm text-muted-foreground">no games that week.</p>}

        {browse.length > 0 && (
          <ul className={cn("divide-y rounded-lg border transition-opacity", stale && "opacity-50")}>
            {browse.map((g) => {
              const isAdded = added.has(g.espnId);
              return (
                <li key={g.espnId} className={cn("flex items-center gap-3 px-3 py-2 text-sm", isAdded && "bg-muted/40")}>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <TeamLogo src={g.awayLogo} size={20} />
                      <span className="truncate">
                        {g.awayRank && <span className="text-xs text-muted-foreground">#{g.awayRank} </span>}
                        {g.awayName}
                      </span>
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <TeamLogo src={g.homeLogo} size={20} />
                      <span className="truncate">
                        <span className="text-muted-foreground">@ </span>
                        {g.homeRank && <span className="text-xs text-muted-foreground">#{g.homeRank} </span>}
                        {g.homeName}
                      </span>
                    </div>
                  </div>
                  <span className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">
                    {kickoffLabel(g.kickoff, tz, true)}
                    {g.network && <span className="block">{g.network}</span>}
                  </span>
                  {isAdded ? (
                    <Button size="sm" variant="ghost" disabled className="w-16 text-win">
                      <CheckIcon /> added
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      className="min-w-16"
                      disabled={stale || !schedule}
                      onClick={() => schedule && onAdd(league, g, schedule)}
                    >
                      <PlusIcon /> {actionLabel}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
