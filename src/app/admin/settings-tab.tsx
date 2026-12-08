"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import type { BoardSettings } from "@/lib/settings";
import { saveSettings, setSecret } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

type League = keyof BoardSettings["leagues"];
const LEAGUES: { key: League; label: string }[] = [
  { key: "ncaaf", label: "college football" },
  { key: "nfl", label: "nfl" },
];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const hourLabel = (h: number) => `${h % 12 || 12}${h < 12 ? "am" : "pm"}`;

// admin > settings: the commissioner, claude, and discord. every change saves right away.
type Hints = { anthropic_key: string | null; discord_webhook: string | null; anthropic_env: boolean; discord_env: boolean };

type Alert = { key: string; message: string; fails: number; first_at: string; notified_at: string | null };

export function SettingsTab({ initial, hints, alerts, cronAt }: { initial: BoardSettings; hints: Hints; alerts: Alert[]; cronAt: string | null }) {
  const [s, setS] = useState(initial);
  const [, start] = useTransition();

  function save(patch: Partial<BoardSettings>) {
    const before = s;
    setS({ ...s, ...patch });
    start(async () => {
      const res = await saveSettings(patch);
      if (res?.error) {
        setS(before);
        toast.error(res.error);
      } else {
        // a quiet confirmation, one at a time even when clicking around fast
        toast.success("saved", { id: "settings-saved", duration: 1500 });
      }
    });
  }
  const setLeague = (l: League, v: Partial<BoardSettings["leagues"][League]>) =>
    save({ leagues: { ...s.leagues, [l]: { ...s.leagues[l], ...v } } });
  const targetSum = LEAGUES.reduce((n, l) => n + (s.leagues[l.key].on ? s.leagues[l.key].target : 0), 0);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>status</CardTitle>
          <CardDescription>
            {cronAt ? <>the scheduled task last ran {ago(cronAt)}.</> : "the scheduled task hasn't checked in yet."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {alerts.length ? (
            <ul className="divide-y rounded-lg border">
              {alerts.map((a) => (
                <li key={a.key} className="space-y-0.5 px-3 py-2">
                  <p className="text-sm">{a.message}</p>
                  <p className="text-xs text-muted-foreground">
                    since {ago(a.first_at)}
                    {a.notified_at ? ", posted to discord" : `, ${a.fails} ${a.fails === 1 ? "miss" : "misses"} so far`}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">everything&apos;s working.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>commissioner</CardTitle>
          <CardDescription>
            picks each week&apos;s games on its own. its weeks are locked, and swapping a game needs every admin to sign off. turn
            it off to add games yourself in the games tab.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <Row label="commissioner picks the games" htmlFor="commissioner">
            <Switch id="commissioner" checked={s.commissioner_enabled} onCheckedChange={(v) => save({ commissioner_enabled: v })} />
          </Row>

          {s.commissioner_enabled && (
            <>
              <Row label="games per week" htmlFor="games">
                <NumberField id="games" value={s.games_per_week} min={1} max={30} onSave={(v) => save({ games_per_week: v })} />
              </Row>

              <div className="space-y-2">
                <Label>leagues</Label>
                <ul className="divide-y rounded-lg border">
                  {LEAGUES.map((l) => (
                    <li key={l.key} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="flex items-center gap-3">
                        <Switch
                          id={`league-${l.key}`}
                          checked={s.leagues[l.key].on}
                          onCheckedChange={(v) => setLeague(l.key, { on: v })}
                        />
                        <Label htmlFor={`league-${l.key}`} className="font-normal">
                          {l.label}
                        </Label>
                      </div>
                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <NumberField
                          id={`target-${l.key}`}
                          value={s.leagues[l.key].target}
                          min={0}
                          max={30}
                          disabled={!s.leagues[l.key].on}
                          onSave={(v) => setLeague(l.key, { target: v })}
                        />
                        games
                      </div>
                    </li>
                  ))}
                </ul>
                {targetSum !== s.games_per_week && (
                  <p className="text-xs text-muted-foreground">
                    these add up to {targetSum}, not {s.games_per_week}.{" "}
                    {targetSum > s.games_per_week ? "the smaller leagues get trimmed to fit." : "the rest get filled from the other leagues."}
                  </p>
                )}
              </div>

              <Row
                label="always fill the board"
                hint={
                  s.fill_short
                    ? `when a league is short on games, the others fill in so there are always ${s.games_per_week}.`
                    : "league counts are maximums. a short week just means a smaller board."
                }
                htmlFor="fill"
              >
                <Switch id="fill" checked={s.fill_short} onCheckedChange={(v) => save({ fill_short: v })} />
              </Row>

              <Row label="smallest board" hint="with fewer games than this, it skips the week." htmlFor="min">
                <NumberField id="min" value={s.min_games} min={1} max={30} onSave={(v) => save({ min_games: v })} />
              </Row>

              <Row label="2x game comes from">
                <Select value={s.featured_league} onValueChange={(v) => save({ featured_league: v as League })}>
                  <SelectTrigger className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LEAGUES.map((l) => (
                      <SelectItem key={l.key} value={l.key}>
                        {l.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>

              <Row label="picks the games on" hint="central time. the board covers wednesday through monday.">
                <div className="flex gap-2">
                  <Select value={String(s.pick_weekday)} onValueChange={(v) => save({ pick_weekday: Number(v) })}>
                    <SelectTrigger className="w-32">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DAYS.map((d, i) => (
                        <SelectItem key={d} value={String(i)}>
                          {d}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={String(s.pick_hour)} onValueChange={(v) => save({ pick_hour: Number(v) })}>
                    <SelectTrigger className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, h) => (
                        <SelectItem key={h} value={String(h)}>
                          {hourLabel(h)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </Row>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>claude</CardTitle>
          <CardDescription>
            the commissioner and claude the player both run on your anthropic api key. it&apos;s stored on the server and never
            shown again after you save it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <Row label="claude plays" hint="makes his picks the morning of each week's first game." htmlFor="ai">
            <Switch id="ai" checked={s.ai_player_enabled} onCheckedChange={(v) => save({ ai_player_enabled: v })} />
          </Row>
          <SecretField name="anthropic_key" label="anthropic api key" placeholder="sk-ant-..." hint={hints.anthropic_key} fromEnv={hints.anthropic_env} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>discord</CardTitle>
          <CardDescription>what the bot posts in your channel. alerts are for when something on the board breaks.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <SecretField
            name="discord_webhook"
            label="webhook link"
            placeholder="https://discord.com/api/webhooks/..."
            hint={hints.discord_webhook}
            fromEnv={hints.discord_env}
          />
          <Row label="post to discord" htmlFor="discord">
            <Switch id="discord" checked={s.discord_enabled} onCheckedChange={(v) => save({ discord_enabled: v })} />
          </Row>
          {s.discord_enabled && (
            <ul className="divide-y rounded-lg border">
              {(
                [
                  ["post_slate", "new weeks and game swaps"],
                  ["post_ai_picks", "claude's picks"],
                  ["post_reminders", "pick reminders"],
                  ["post_recap", "weekly recap"],
                  ["post_alerts", "alerts when something breaks"],
                ] as const
              ).map(([key, label]) => (
                <li key={key} className="flex items-center justify-between gap-3 px-3 py-2">
                  <Label htmlFor={key} className="font-normal">
                    {label}
                  </Label>
                  <Switch id={key} checked={s[key]} onCheckedChange={(v) => save({ [key]: v })} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ago(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)} days ago`;
}

function Row({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor={htmlFor}>{label}</Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

// saves when you leave the field or hit enter
function NumberField({ id, value, min, max, disabled, onSave }: {
  id: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onSave: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const commit = () => {
    const n = Math.round(Number(text));
    if (!Number.isFinite(n) || n < min || n > max) {
      setText(String(value));
      toast.error(`pick a number from ${min} to ${max}`);
      return;
    }
    if (n !== value) onSave(n);
  };
  return (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      disabled={disabled}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      className="w-16 text-center tabular-nums"
    />
  );
}

// fromEnv: nothing saved here, but the server has one from its environment (set in coolify)
function SecretField({ name, label, placeholder, hint, fromEnv }: {
  name: "anthropic_key" | "discord_webhook";
  label: string;
  placeholder: string;
  hint: string | null;
  fromEnv: boolean;
}) {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(hint);
  const [pending, start] = useTransition();

  function submit(v: string) {
    start(async () => {
      const res = await setSecret(name, v);
      if (res?.error) return void toast.error(res.error);
      setSaved(v ? v.trim().slice(-4) : null);
      setValue("");
      toast.success(v ? "saved" : "removed");
    });
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={name}>{label}</Label>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) submit(value);
        }}
      >
        <Input
          id={name}
          type="password"
          autoComplete="off"
          placeholder={saved ? `saved, ends in ${saved}` : fromEnv ? "using the one set on the server" : placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" disabled={pending || !value.trim()}>
          save
        </Button>
        {saved && (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => submit("")}>
            remove
          </Button>
        )}
      </form>
      {!saved && !fromEnv && name === "anthropic_key" && (
        <p className="text-xs text-muted-foreground">without one, the commissioner and claude don&apos;t run.</p>
      )}
    </div>
  );
}
