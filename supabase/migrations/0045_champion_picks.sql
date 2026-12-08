-- champion picks: before each league's playoffs, everyone picks who wins it all
-- (college football playoff, super bowl). locks at that league's first playoff
-- kickoff, worth `points` toward the season total (the grand champion race).
-- races are opened and settled by lib/champions.ts from espn.
create table public.champion_races (
  season int not null,
  league text not null check (league in ('ncaaf', 'nfl')),
  -- [{abbr, name, logo, seed}]
  teams jsonb not null default '[]',
  locks_at timestamptz not null,
  winner_abbr text,
  points int not null default 5,
  announced_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (season, league)
);
alter table public.champion_races enable row level security;
create policy "members read races" on public.champion_races for select to authenticated using (true);
revoke insert, update, delete on public.champion_races from anon, authenticated;

create table public.champion_picks (
  season int not null,
  league text not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  team_abbr text not null,
  -- the coin's own pick, made for it
  auto boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (season, league, user_id),
  foreign key (season, league) references public.champion_races(season, league) on delete cascade
);
alter table public.champion_picks enable row level security;
-- your own pick always; everyone's once the race locks (same as the board)
create policy "read own or locked picks" on public.champion_picks for select to authenticated using (
  user_id = auth.uid()
  or exists (select 1 from public.champion_races r where r.season = champion_picks.season and r.league = champion_picks.league and r.locks_at <= now())
);
revoke insert, update, delete on public.champion_picks from anon, authenticated;

-- pick (or change, or clear with null) your champion while the race is open
create or replace function public.set_champion_pick(p_season int, p_league text, p_team text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.champion_races;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  if not exists (select 1 from public.profiles where id = auth.uid() and approved and not is_bot and not is_ai) then
    raise exception 'not allowed';
  end if;
  select * into r from public.champion_races where season = p_season and league = p_league;
  if not found then raise exception 'no champion pick for that'; end if;
  if r.locks_at <= now() then raise exception 'champion picks are locked'; end if;
  if p_team is null then
    delete from public.champion_picks where season = p_season and league = p_league and user_id = auth.uid();
    return;
  end if;
  if not exists (select 1 from jsonb_array_elements(r.teams) t where t ->> 'abbr' = p_team) then
    raise exception 'that team isn''t in the playoff';
  end if;
  insert into public.champion_picks (season, league, user_id, team_abbr, updated_at)
  values (p_season, p_league, auth.uid(), p_team, now())
  on conflict (season, league, user_id) do update set team_abbr = excluded.team_abbr, updated_at = now();
end;
$$;
revoke execute on function public.set_champion_pick(int, text, text) from anon;
