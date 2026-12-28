-- stack lane: c
-- Context: Enrichment · Block: B18/S1 · Band: 35–39 · Hand-written from schemas/37_merchant_submissions.sql

create table public.merchant_submissions (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  kind text not null check (kind in ('new', 'correction')),
  merchant_id uuid references public.merchants (id) on delete no action,
  descriptor text,
  proposed_name text not null check (char_length(proposed_name) between 1 and 80 and proposed_name ~ '\S'),
  domain text,
  country char(2) references public.countries (code),
  evidence text check (char_length(evidence) <= 500),
  dedup_hits jsonb,
  status text not null default 'open' check (status in ('open', 'approved', 'rejected')),
  decision_note text check (char_length(decision_note) <= 500),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint merchant_submissions_domain_check check (
    length(domain) <= 253 and domain not like 'www.%'
    and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])$'
  ),
  constraint merchant_submissions_target_check check (
    (kind = 'correction' and merchant_id is not null)
    or (kind = 'new' and ((status = 'approved') = (merchant_id is not null)))
  ),
  constraint merchant_submissions_decision_check check (
    (status = 'open' and descriptor is not null and descriptor ~ '\S' and decided_at is null and decision_note is null)
    or (status <> 'open' and descriptor is null and evidence is null and decided_at is not null)
  )
);

create index merchant_submissions_space_id_created_at_idx on public.merchant_submissions (space_id, created_at);
create index merchant_submissions_merchant_id_idx on public.merchant_submissions (merchant_id);
create index merchant_submissions_country_idx on public.merchant_submissions (country);

comment on table public.merchant_submissions is
  'Proposals disclosed by one Space for review (ADR 0018 D8). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.merchant_submissions.id is 'identifies the proposal';
comment on column public.merchant_submissions.space_id is 'the Space that owns the proposal';
comment on column public.merchant_submissions.kind is 'distinguishes a new proposal from a correction';
comment on column public.merchant_submissions.merchant_id is 'targets a correction or records the Merchant on approval';
comment on column public.merchant_submissions.descriptor is 'the normalised description for review until decision';
comment on column public.merchant_submissions.proposed_name is 'the proposed public name';
comment on column public.merchant_submissions.domain is 'the proposed registrable domain';
comment on column public.merchant_submissions.country is 'identifies the country of the proposal';
comment on column public.merchant_submissions.evidence is 'context for review until decision';
comment on column public.merchant_submissions.dedup_hits is 'records approved matches for the submitter';
comment on column public.merchant_submissions.status is 'tracks the review outcome';
comment on column public.merchant_submissions.decision_note is 'explains the outcome';
comment on column public.merchant_submissions.decided_at is 'dates the decision window';
comment on column public.merchant_submissions.created_at is 'dates the quota window';

alter table public.merchant_submissions enable row level security;
alter table public.merchant_submissions force row level security;
create policy merchant_submissions_select_own on public.merchant_submissions
  for select to authenticated using (space_id in (select private.space_ids_for_user()));
create policy merchant_submissions_insert_own on public.merchant_submissions
  for insert to authenticated with check (
    space_id in (select private.space_ids_for_user())
    and status = 'open' and decision_note is null and decided_at is null
  );

revoke all on table public.merchant_submissions from public, anon, sumdoor_api, sumdoor_jobs;
grant select on table public.merchant_submissions to authenticated;
grant insert (id, space_id, kind, merchant_id, descriptor, proposed_name, domain, country, evidence, dedup_hits)
  on table public.merchant_submissions to authenticated;
grant select, update on table public.merchant_submissions to sumdoor_service;
