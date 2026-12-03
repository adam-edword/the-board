-- on playoff/championship weeks the starred game is worth triple when it's a
-- big game itself (everything else around it is already double).
do $$
declare
  def text;
  patched text;
begin
  def := pg_get_functiondef('public.backfill_with_coin'::regproc);
  patched := replace(def, 'case when g.featured or g.big_game then 2',
                          'case when g.featured and g.big_game then 3 when g.featured or g.big_game then 2');
  if patched = def then raise exception 'backfill_with_coin: nothing to patch'; end if;
  execute patched;
end $$;
