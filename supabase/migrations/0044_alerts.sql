-- problems the board noticed with itself (lib/alerts.ts). each one posts to
-- discord once it has failed enough times in a row, and again when it clears.
create table public.alerts (
  key text primary key,
  message text not null,
  fails int not null default 0,
  first_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  notified_at timestamptz
);
alter table public.alerts enable row level security;
create policy "admins read alerts" on public.alerts for select to authenticated using (public.is_admin());
revoke insert, update, delete on public.alerts from anon, authenticated;

-- when the scheduled task last checked in, so a stopped one gets noticed
alter table public.sync_state add column cron_at timestamptz;
