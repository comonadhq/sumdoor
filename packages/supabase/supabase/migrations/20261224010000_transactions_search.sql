-- stack lane: ops
-- Context: Ledger · Block: B09 · Band: 90–99 (spine) · Hand-written from schemas/92_transactions_search.sql

alter function util.generate_transactions_fts(text, text, text) cost 10000;

create function private.search_transaction_ids(space uuid, match_mode text, query text)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
set plan_cache_mode = 'force_custom_plan'
set enable_seqscan = off
set jit = off
as $$
declare
  caller pg_catalog.name := coalesce(nullif(current_setting('role', true), 'none'), session_user);
  session_threshold pg_catalog.text := coalesce(
    nullif(current_setting('pg_trgm.word_similarity_threshold', true), ''), '0.6'
  );
begin
  if match_mode is null or match_mode not in ('fts', 'trgm') then
    raise exception 'unknown transaction search mode: %', coalesce(match_mode, 'null')
      using errcode = '22023';
  end if;

  if caller <> 'sumdoor_service' and not private.owns_space(search_transaction_ids.space) then
    return;
  end if;

  if match_mode = 'fts' then
    return query
      select t.id
      from public.transactions t
      where t.space_id = search_transaction_ids.space
        and util.generate_transactions_fts(t.raw_description, t.display_name, t.counterparty_name)
          @@ plainto_tsquery(
            'pg_catalog.simple'::pg_catalog.regconfig,
            util.immutable_unaccent(search_transaction_ids.query)
          );
  else
    perform set_config('pg_trgm.word_similarity_threshold', '0.6', true);
    return query
      select t.id
      from public.transactions t
      where t.space_id = search_transaction_ids.space
        and t.raw_description operator(extensions.%>) search_transaction_ids.query;
    perform set_config('pg_trgm.word_similarity_threshold', session_threshold, true);
  end if;
end;
$$;

comment on function private.search_transaction_ids(uuid, text, text) is
  'The ids of the Transactions of one Space that match a search, from the full-text index (fts) or the trigram index on raw_description at word similarity 0.6 (trgm). SECURITY DEFINER, because under RLS PostgreSQL keeps a match operator that is not leakproof out of an index condition. It gives no id for a Space the calling User does not own; sumdoor_service names any Space. It returns hidden rows too: the caller reads public.transactions under its own role and applies the hiding rule (ADR 0009 D4; DS-300).';

revoke all on function private.search_transaction_ids(uuid, text, text) from public;
grant execute on function private.search_transaction_ids(uuid, text, text) to authenticated, sumdoor_service;
