import Link from "next/link";
import { redirect } from "next/navigation";
import { TrophyIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { CoinIcon } from "@/components/coin-icon";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TrophyViewer } from "@/components/trophy-viewer";
import { getSeasonResults, hasPostseason, regularSeasonStats } from "@/lib/season-results";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getMe, getMembers, getSeasonData, getSeasons } from "@/lib/data";
import { markerStyle } from "@/lib/markers";
import { firstName } from "@/lib/format";
import { seasonStats } from "@/lib/stats";
import { WeekBreakdown, type BreakdownWeek } from "./week-breakdown";

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}` : "–");

export default async function StandingsPage(props: PageProps<"/standings">) {
  const me = await getMe();
  if (!me) redirect("/login");
  if (!me.onboarded) redirect("/welcome");
  if (!me.approved) redirect("/");

  const seasons = await getSeasons();
  const current = seasons[0] ?? new Date().getFullYear();
  const { season: asked } = await props.searchParams;
  const season = seasons.find((s) => String(s) === asked) ?? current;
  const past = season !== current;
  // the trophy case: every season that's over, newest first, each with its two champions
  const finishedResults = (await Promise.all(seasons.map((y) => getSeasonResults(y, me.id, current)))).filter(
    (r): r is NonNullable<typeof r> => !!r && r.final,
  );
  const [data, members] = await Promise.all([getSeasonData(season), getMembers()]);
  const { weeks: seasonWeeks, games, picks, adjustments } = data;
  const stats = seasonStats(seasonWeeks, games, picks, adjustments, members);
  // once bowls/playoffs start, split points into the two title races
  const regular = hasPostseason(games) ? regularSeasonStats(data, members) : null;
  const hasCoin = members.some((m) => m.is_bot);

  // weekly breakdown: weeks in order, opening on the latest week with a final game
  const breakdown: BreakdownWeek[] = seasonWeeks.map((w) => ({
    id: w.id,
    label: w.label,
    done: stats.get(members[0]?.id ?? "")?.weeks.find((l) => l.week.id === w.id)?.done ?? false,
    rows: members.map((m) => {
      const l = stats.get(m.id)!.weeks.find((x) => x.week.id === w.id)!;
      return {
        id: m.id,
        name: m.name.toLowerCase(),
        color: m.marker_color,
        font: m.marker_font,
        bot: m.is_bot,
        played: l.played,
        won: l.won,
        cfb: l.cfb,
        nfl: l.nfl,
        total: l.points,
      };
    }),
  }));
  const withFinal = new Set(games.filter((g) => g.status === "post").map((g) => g.week_id));
  const initialWeekId = ([...breakdown].reverse().find((w) => withFinal.has(w.id)) ?? breakdown.at(-1))?.id ?? 0;

  const rows = members
    .map((m) => ({ m, s: stats.get(m.id)! }))
    .sort((a, b) => b.s.points - a.s.points || b.s.correct / (b.s.decided || 1) - a.s.correct / (a.s.decided || 1));

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">{season} standings</h1>
        {seasons.length > 1 && (
          <div className="flex gap-1.5">
            {seasons.map((y) => (
              <Button key={y} asChild size="sm" variant={y === season ? "default" : "outline"}>
                <Link href={y === current ? "/standings" : `/standings?season=${y}`}>{y}</Link>
              </Button>
            ))}
          </div>
        )}
      </div>

      {finishedResults.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5">
              <TrophyIcon className="size-4 text-live" /> trophy case
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {finishedResults.map((r, i) => (
                <li key={r.season} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
                  <span className="w-12 font-semibold tabular-nums">{r.season}</span>
                  {(
                    [
                      ["grand", "grand champion", r.grand],
                      ["regular", "regular season", r.regular],
                    ] as const
                  ).map(([kind, label, who]) => (
                    <div key={kind} className="flex min-w-0 items-center gap-2">
                      {i < 3 ? (
                        <TrophyViewer kind={kind} interactive={false} className="h-20 w-14 shrink-0" />
                      ) : (
                        <TrophyIcon className="size-5 shrink-0 text-live" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs text-muted-foreground">{label}</p>
                        <div className="truncate">
                          {who.length
                            ? who.map((w, k) => (
                                <span key={w.member.id}>
                                  {k > 0 && " & "}
                                  <span style={{ ...markerStyle({ color: w.member.marker_color, font: w.member.marker_font }), fontSize: 22 }}>
                                    {firstName(w.member.name).toLowerCase()}
                                  </span>
                                </span>
                              ))
                            : "–"}
                        </div>
                      </div>
                    </div>
                  ))}
                  <Button asChild variant="ghost" size="sm" className="ml-auto">
                    <Link href={`/season/${r.season}`}>see the season</Link>
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {me.is_admin && !finishedResults.some((r) => r.season === current) && (
        <p className="text-xs text-muted-foreground">
          admins:{" "}
          <Link href={`/season/${current}?preview=1`} className="underline underline-offset-2">
            preview the end-of-season screen
          </Link>{" "}
          with this season&apos;s standings so far.
        </p>
      )}

      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">#</TableHead>
              <TableHead>name</TableHead>
              <TableHead className="text-right">points</TableHead>
              {regular && (
                <>
                  <TableHead className="text-right" title="regular season games only: the regular season title">
                    regular
                  </TableHead>
                  <TableHead className="text-right" title="bowls, playoffs and champion picks">
                    playoffs
                  </TableHead>
                </>
              )}
              <TableHead className="text-right">right</TableHead>
              <TableHead className="text-right">wrong</TableHead>
              <TableHead className="text-right">%</TableHead>
              <TableHead className="text-right" title="finished weeks won (ties count for everyone tied)">
                week wins
              </TableHead>
              {hasCoin && (
                <TableHead className="text-right" title="finished weeks where they outscored the coin">
                  beat <CoinIcon />
                </TableHead>
              )}
              <TableHead className="text-right" title="points from their own picks, without anything the coin gave them">
                true points
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ m, s }, i) => (
              <TableRow key={m.id} className={cn(m.id === me.id && "bg-muted/40")}>
                <TableCell className="text-muted-foreground">{i + 1}</TableCell>
                <TableCell className="font-medium">
                  <Link
                    href={`/players/${m.id}${past ? `?season=${season}` : ""}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {m.is_bot && <CoinIcon className="mr-1.5" />}
                    {/* written in their own marker, like on the board */}
                    <span style={markerStyle({ color: m.marker_color, font: m.marker_font })}>
                      {m.name.toLowerCase()}
                    </span>
                  </Link>
                  {i === 0 && s.points > 0 && <TrophyIcon className="ml-1.5 inline size-3.5 text-live" />}
                </TableCell>
                <TableCell className="text-right font-mono font-semibold tabular-nums">
                  {s.points}
                  {s.edited && <span title="includes an admin edit">*</span>}
                </TableCell>
                {regular && (
                  <>
                    <TableCell className="text-right font-mono tabular-nums">{regular.get(m.id)?.points ?? 0}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{s.points - (regular.get(m.id)?.points ?? 0)}</TableCell>
                  </>
                )}
                <TableCell className="text-right font-mono text-muted-foreground tabular-nums">{s.correct}</TableCell>
                <TableCell className="text-right font-mono text-muted-foreground tabular-nums">{s.decided - s.correct}</TableCell>
                <TableCell className="text-right font-mono text-muted-foreground tabular-nums">{pct(s.correct, s.decided)}</TableCell>
                <TableCell className="text-right font-mono tabular-nums">{m.is_bot ? "–" : s.weekWins}</TableCell>
                {hasCoin && (
                  <TableCell className="text-right font-mono tabular-nums">{m.is_bot ? "–" : s.vsCoin.w}</TableCell>
                )}
                <TableCell className="text-right font-mono text-muted-foreground tabular-nums">{s.truePoints}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {rows.some(({ s }) => s.edited) && (
        <p className="text-xs text-muted-foreground">* includes a pick or score the admin edited</p>
      )}

      {breakdown.length > 0 && (
        <WeekBreakdown weeks={breakdown} initialWeekId={initialWeekId} linkSuffix={past ? `?season=${season}` : ""} />
      )}
    </div>
  );
}
