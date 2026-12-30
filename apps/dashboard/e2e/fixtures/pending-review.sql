with account as (
  insert into public.accounts(space_id,name,kind,classification,currency,manual,history_complete_from)
  values ('SPACE_ID','Everyday','checking','asset','EUR',true,'2026-10-01') returning id,space_id
), purchases as (
  insert into public.transactions(space_id,account_id,currency,amount_minor,authorized_date,
    booked_date,provider_txn_id,raw_description,status)
  select account.space_id,account.id,'EUR',-895,'2026-10-25',booked,reference,description,status
  from account cross join (values
    (date '2026-10-27','final','Birch Café','posted'),
    (null,'first','PENDING - Birch Café','pending'),
    (null,'second','SQ *Birch Café','pending')
  ) t(booked,reference,description,status)
  returning id,space_id,status,provider_txn_id
)
insert into public.duplicate_candidates(space_id,a_id,b_id,tier,score,evidence,created_at)
select a.space_id,least(a.id,b.id),greatest(a.id,b.id),3,1,
  '{"reason":"tie","sameAmount":true,"daysApart":0,"descriptorSimilarity":1}',
  case when a.provider_txn_id='first' then timestamptz '2026-10-27 08:00Z' else timestamptz '2026-10-27 08:01Z' end
from purchases a cross join purchases b where a.status='pending' and b.status='posted';
