-- stack lane: c
-- Context: Ledger · Block: B07 · Band: 18–19 · Hand-written from schemas/18_transactions_partial_null_indexes.sql

-- Keep only rows with a reference so a lock by Transaction id cannot scan these indexes by Space alone.
-- Keep each drop before its create when the declarative loader sorts statements by kind.
do $$
begin
  drop index if exists public.transactions_space_import_batch_idx;
  create index transactions_space_import_batch_idx
    on public.transactions (space_id, import_batch_id)
    where import_batch_id is not null;

  drop index if exists public.transactions_space_id_merged_into_id_idx;
  create index transactions_space_id_merged_into_id_idx
    on public.transactions (space_id, merged_into_id)
    where merged_into_id is not null;

  drop index if exists public.transactions_space_id_superseded_by_id_idx;
  create index transactions_space_id_superseded_by_id_idx
    on public.transactions (space_id, superseded_by_id)
    where superseded_by_id is not null;
end
$$;
