-- stack lane: a
-- Context: Ledger · Block: B08/S2 · Band: 10–17 · Hand-written from schemas/10_accounts_history.sql

create function private.accounts_history_earlier_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.history_complete_from is not null
     and (new.history_complete_from is null or new.history_complete_from > old.history_complete_from) then
    raise exception 'accounts.history_complete_from moves only earlier once set'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

comment on function private.accounts_history_earlier_only() is
  'BEFORE UPDATE OF history_complete_from on public.accounts: refuses a move later and a move from a date to null (23514; module-map.md §3).';

revoke all on function private.accounts_history_earlier_only() from public;

create trigger accounts_history_earlier_only
  before update of history_complete_from on public.accounts
  for each row execute function private.accounts_history_earlier_only();
