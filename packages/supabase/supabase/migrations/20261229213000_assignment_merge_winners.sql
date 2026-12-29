-- stack lane: c
-- Context: Enrichment · Block: B18/S9 · Band: 35–39 · Hand-written from schemas/39_assignment_merge_winners.sql

create function private.assignment_merge_winners(assignment_id uuid)
returns table (loser_id uuid, winner_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  snapshot jsonb;
begin
  select case a.type
    when 'merchant_assigned' then a.undo
    when 'rule_applied' then (
      select r.undo from public.rule_runs r
      where r.space_id = a.space_id and r.id = (a.payload->>'ruleRunId')::uuid
    )
  end into snapshot
  from public.activities a
  where a.id = assignment_id and a.band = 'audit'
    and a.space_id in (select private.space_ids_for_user());
  if snapshot is null then return; end if;

  return query
    with originals as (
      select (snapshot #>> '{alias,before}')::uuid as id
      union
      select (r #>> '{before,merchantId}')::uuid from jsonb_array_elements(snapshot->'rows') r
    ), locked as materialized (
      select m.id, m.status, m.merged_into from public.merchants m
      where m.id in (select o.id from originals o)
      order by m.id for share
    )
    select l.id, l.merged_into from locked l
    where l.status = 'retired' and l.merged_into is not null;
end;
$$;

comment on function private.assignment_merge_winners(uuid) is
  'Lock the original Merchants through Undo and return only the merge pairs from the caller''s Merchant assignment or Rule run.';
revoke all on function private.assignment_merge_winners(uuid)
  from public, anon, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant execute on function private.assignment_merge_winners(uuid) to authenticated;
