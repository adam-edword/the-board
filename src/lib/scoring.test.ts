// run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickIsRight, pointsFor } from "@/lib/format";
import { isPostseason, regularSeasonStats, seasonStats } from "@/lib/stats";
import { boardShape } from "@/lib/board-shape";
import type { Adjustment, Game, Pick, Profile, Week } from "@/lib/types";

const person = (id: string): Profile =>
  ({ id, name: id, is_bot: false, is_ai: false, approved: true, onboarded: true }) as Profile;
const week = (id: number): Week => ({ id, season: 2026, label: `week ${id}`, created_at: "", auto_slate: false });
const game = (id: number, week_id: number, extra: Partial<Game> = {}): Game =>
  ({ id, week_id, league: "ncaaf", status: "post", winner: "home", featured: false, big_game: false, note: null, kickoff: `2026-12-0${id}T18:00:00Z`, ...extra }) as Game;
const pick = (user_id: string, game_id: number, side: "home" | "away", auto = false): Pick => ({ user_id, game_id, side, auto });

test("points: 1x, 2x for featured or big games, 3x for both", () => {
  assert.equal(pointsFor({ featured: false, big_game: false }), 1);
  assert.equal(pointsFor({ featured: true, big_game: false }), 2);
  assert.equal(pointsFor({ featured: false, big_game: true }), 2);
  assert.equal(pointsFor({ featured: true, big_game: true }), 3);
});

test("a tie counts for everyone, an unfinished game for nobody", () => {
  assert.ok(pickIsRight({ status: "post", winner: "tie" }, "away"));
  assert.ok(!pickIsRight({ status: "post", winner: "home" }, "away"));
  assert.ok(!pickIsRight({ status: "in", winner: "home" }, "home"));
});

test("season points, and coin fill-ins left out of true points", () => {
  const games = [game(1, 1), game(2, 1, { featured: true, big_game: true })];
  const picks = [pick("a", 1, "home"), pick("a", 2, "home", true), pick("b", 1, "away")];
  const s = seasonStats([week(1)], games, picks, [], [person("a"), person("b")]);
  assert.equal(s.get("a")!.points, 4);
  assert.equal(s.get("a")!.truePoints, 1);
  assert.equal(s.get("b")!.points, 0);
});

test("regular season title leaves out bowls and playoff games but keeps conference title games", () => {
  assert.ok(isPostseason(game(1, 1, { note: "College Football Playoff First Round Game" })));
  assert.ok(isPostseason(game(1, 1, { note: "Myrtle Beach Bowl" })));
  assert.ok(isPostseason(game(1, 1, { note: "Super Bowl LXI" })));
  assert.ok(!isPostseason(game(1, 1, { note: "SEC Championship" })));

  const games = [game(1, 1, { note: "SEC Championship", big_game: true }), game(2, 2, { note: "College Football Playoff Quarterfinal", big_game: true })];
  const picks = [pick("a", 1, "home"), pick("a", 2, "home")];
  const adjustments: Adjustment[] = [
    { user_id: "a", week_id: 1, points: 5, correct: null, decided: null, edited: false },
    { user_id: "a", week_id: 2, points: 5, correct: null, decided: null, edited: false, champion: true },
  ];
  const data = { weeks: [week(1), week(2)], games, picks, adjustments };
  assert.equal(seasonStats(data.weeks, games, picks, adjustments, [person("a")]).get("a")!.points, 14);
  assert.equal(regularSeasonStats(data, [person("a")]).get("a")!.points, 7);
});

test("board shape: targets, trimming and filling short leagues", () => {
  const leagues = { ncaaf: { on: true, target: 6 }, nfl: { on: true, target: 3 } };
  const s = (fill_short: boolean) => ({ games_per_week: 9, leagues, fill_short }) as Parameters<typeof boardShape>[1];
  assert.deepEqual(boardShape({ cfb: 20, nfl: 16 }, s(true)), { cfb: 6, nfl: 3 });
  // army-navy week: one college game, nfl fills the rest
  assert.deepEqual(boardShape({ cfb: 1, nfl: 16 }, s(true)), { cfb: 1, nfl: 8 });
  // targets are a cap with fill off
  assert.deepEqual(boardShape({ cfb: 1, nfl: 16 }, s(false)), { cfb: 1, nfl: 3 });
});
