-- playoff and championship games (college conference championships, the
-- college football playoff, nfl playoffs) are worth double, same as the
-- featured game. the star stays a separate thing; a game that's both is still 2x.
alter table public.games add column big_game boolean not null default false;

-- patch the live function bodies in place rather than retyping them
do $$
declare
  def text;
  patched text;
begin
  def := pg_get_functiondef('public.backfill_with_coin'::regproc);
  patched := replace(def, 'case when g.featured then 2', 'case when g.featured or g.big_game then 2');
  if patched = def then raise exception 'backfill_with_coin: nothing to patch'; end if;
  execute patched;

  def := pg_get_functiondef('public.apply_slate_swap'::regproc);
  patched := replace(def, 'status_detail, network, winner, featured, slate_reason',
                          'status_detail, network, winner, featured, big_game, slate_reason');
  patched := replace(patched, 'game ->> ''winner'', o.featured,',
                              'game ->> ''winner'', o.featured, coalesce((game ->> ''big_game'')::boolean, false),');
  if patched = def or position('big_game' in patched) = 0 then raise exception 'apply_slate_swap: nothing to patch'; end if;
  execute patched;
end $$;
