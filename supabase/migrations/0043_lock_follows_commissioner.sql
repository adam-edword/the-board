-- commissioner weeks are only locked while the commissioner is turned on.
-- with it off, admins edit every week by hand, swaps included.
do $$
declare
  def text;
  patched text;
begin
  def := pg_get_functiondef('public.guard_locked_slate'::regproc);
  patched := replace(def,
    'or not exists (select 1 from public.weeks w where w.id = wid and w.auto_slate) then',
    'or not exists (select 1 from public.weeks w where w.id = wid and w.auto_slate)
     or not exists (select 1 from public.board_settings s where s.id = 1 and s.commissioner_enabled) then');
  if patched = def then raise exception 'guard_locked_slate: nothing to patch'; end if;
  execute patched;
end $$;
