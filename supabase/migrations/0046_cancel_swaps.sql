-- whoever proposed a swap (or 2x move) can take it back while it's pending
alter table public.slate_swaps drop constraint slate_swaps_status_check;
alter table public.slate_swaps add constraint slate_swaps_status_check
  check (status in ('pending', 'done', 'rejected', 'expired', 'cancelled'));
