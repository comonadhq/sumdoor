-- stack lane: ops
-- Context: Ledger · Block: B07/S2 · Band: 10–17
-- Hand-written from schemas/12_transactions_indexes.sql.

create unique index transactions_account_id_provider_txn_id_key
  on public.transactions (account_id, provider_txn_id);

create index transactions_account_id_fingerprint_booked_date_idx
  on public.transactions (account_id, fingerprint, booked_date);

create index transactions_space_effective_id_idx
  on public.transactions (space_id, effective_date desc, id desc)
  where merged_into_id is null and superseded_by_id is null and removed_at is null;

create index transactions_space_account_effective_id_idx
  on public.transactions (space_id, account_id, effective_date desc, id desc)
  where merged_into_id is null and superseded_by_id is null and removed_at is null;

create index transactions_space_id_account_id_idx
  on public.transactions (space_id, account_id);

create index transactions_space_id_merged_into_id_idx
  on public.transactions (space_id, merged_into_id);

create index transactions_space_id_superseded_by_id_idx
  on public.transactions (space_id, superseded_by_id);

create index transactions_category_id_idx
  on public.transactions (category_id);

create function util.generate_transactions_fts(
  raw_description text,
  display_name text,
  counterparty_name text
)
returns tsvector
language sql
immutable
parallel safe
set search_path = ''
as $$
  select setweight(
           to_tsvector('pg_catalog.simple'::regconfig, util.immutable_unaccent(coalesce(display_name, ''))),
           'A'
         )
      || setweight(
           to_tsvector('pg_catalog.simple'::regconfig, util.immutable_unaccent(coalesce(counterparty_name, ''))),
           'B'
         )
      || setweight(
           to_tsvector('pg_catalog.simple'::regconfig, util.immutable_unaccent(coalesce(raw_description, ''))),
           'C'
         )
$$;

comment on function util.generate_transactions_fts(text, text, text) is
  'Search vector over a Transaction''s display_name (A), counterparty_name (B) and raw_description (C), unaccented, simple configuration (B07/S2).';

revoke all on function util.generate_transactions_fts(text, text, text) from public, anon;
grant execute on function util.generate_transactions_fts(text, text, text) to authenticated, nech_service, nech_jobs;

create index transactions_fts_idx
  on public.transactions using gin (
    util.generate_transactions_fts(raw_description, display_name, counterparty_name)
  );

create index transactions_raw_description_trgm_idx
  on public.transactions using gin (raw_description extensions.gin_trgm_ops);

create index transactions_display_name_trgm_idx
  on public.transactions using gin (display_name extensions.gin_trgm_ops);

create index transactions_counterparty_name_trgm_idx
  on public.transactions using gin (counterparty_name extensions.gin_trgm_ops);
