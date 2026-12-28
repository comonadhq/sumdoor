-- stack lane: c
-- Context: Enrichment · Block: B18/S6 · Band: 35–39 · Hand-written from schemas/39_merchant_takedown.sql

create function private.broadcast_merchant_takedown(space_id uuid, merchant_id uuid, lifted boolean)
returns void
language plpgsql
strict
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.spaces where id = space_id) then
    perform realtime.send(
      jsonb_build_object('merchantId', merchant_id, 'lifted', lifted),
      'merchant.taken_down', 'space:' || space_id::text, true
    );
  end if;
end;
$$;

comment on function private.broadcast_merchant_takedown(uuid, uuid, boolean) is
  'Refresh the logo in one affected Space after a committed takedown or lift.';

revoke all on function private.broadcast_merchant_takedown(uuid, uuid, boolean)
  from public, anon, authenticated, sumdoor_api, sumdoor_jobs;
grant execute on function private.broadcast_merchant_takedown(uuid, uuid, boolean) to sumdoor_service;
