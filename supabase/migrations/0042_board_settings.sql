-- commissioner, claude, and discord settings, edited on the admin settings tab.
-- one row. admins read and write it; the server reads it with the service role.
create table public.board_settings (
  id int primary key default 1 check (id = 1),
  -- the commissioner (lib/slate-picker.ts) makes each week's board. off = admins add games by hand
  commissioner_enabled boolean not null default false,
  games_per_week int not null default 9 check (games_per_week between 1 and 30),
  -- per league: on/off and how many games it usually gets
  leagues jsonb not null default '{"ncaaf": {"on": true, "target": 6}, "nfl": {"on": true, "target": 3}}',
  -- true: a short league's spots go to the others so the board always has games_per_week.
  -- false: targets are maximums and the board just comes out smaller
  fill_short boolean not null default true,
  min_games int not null default 3 check (min_games >= 1),
  featured_league text not null default 'ncaaf',
  pick_weekday int not null default 2 check (pick_weekday between 0 and 6), -- 0 = sunday, central time
  pick_hour int not null default 9 check (pick_hour between 0 and 23),
  -- claude the player (lib/ai-player.ts)
  ai_player_enabled boolean not null default false,
  -- what the bot posts to discord
  discord_enabled boolean not null default true,
  post_slate boolean not null default true,
  post_ai_picks boolean not null default true,
  post_reminders boolean not null default true,
  post_recap boolean not null default true,
  post_alerts boolean not null default true,
  updated_at timestamptz not null default now()
);
-- this board was already running the commissioner and claude
insert into public.board_settings (id, commissioner_enabled, ai_player_enabled) values (1, true, true);

alter table public.board_settings enable row level security;
create policy "admins read settings" on public.board_settings for select to authenticated using (public.is_admin());
create policy "admins update settings" on public.board_settings for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- keys live apart, and no browser can read them back: only the service role.
-- admins set them through admin_set_secret and see the last 4 characters.
create table public.board_secrets (
  id int primary key default 1 check (id = 1),
  anthropic_key text,
  discord_webhook text
);
insert into public.board_secrets (id) values (1);
alter table public.board_secrets enable row level security;
revoke all on public.board_secrets from anon, authenticated;

create or replace function public.admin_set_secret(name text, value text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  value := nullif(trim(value), '');
  if name = 'anthropic_key' then
    update public.board_secrets set anthropic_key = value where id = 1;
  elsif name = 'discord_webhook' then
    update public.board_secrets set discord_webhook = value where id = 1;
  else
    raise exception 'unknown secret %', name;
  end if;
end;
$$;

create or replace function public.admin_secret_hints() returns table (anthropic_key text, discord_webhook text)
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  return query select
    case when s.anthropic_key is null then null else right(s.anthropic_key, 4) end,
    case when s.discord_webhook is null then null else right(s.discord_webhook, 4) end
  from public.board_secrets s where s.id = 1;
end;
$$;
revoke execute on function public.admin_set_secret(text, text) from anon;
revoke execute on function public.admin_secret_hints() from anon;
