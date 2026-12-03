-- espn's label for the game ("SEC Championship", "Wild Card Playoffs"), shown
-- on the tile for playoff and championship games.
alter table public.games add column note text;

do $$
declare
  def text;
  patched text;
begin
  def := pg_get_functiondef('public.apply_slate_swap'::regproc);
  patched := replace(def, 'featured, big_game, slate_reason', 'featured, big_game, note, slate_reason');
  patched := replace(patched, 'coalesce((game ->> ''big_game'')::boolean, false),',
                              'coalesce((game ->> ''big_game'')::boolean, false), game ->> ''note'',');
  if patched = def or position('''note''' in patched) = 0 then raise exception 'apply_slate_swap: nothing to patch'; end if;
  execute patched;
end $$;
