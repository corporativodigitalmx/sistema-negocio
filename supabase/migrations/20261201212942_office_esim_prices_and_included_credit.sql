alter table public.store_manual_offers
  add column included_credit_mxn numeric(12,2)
  check (included_credit_mxn >= 0 and included_credit_mxn < 'Infinity'::numeric);

update public.store_manual_offers set price = 160 where service = 'Office 365 anual';
update public.store_manual_offers set price = 35, included_credit_mxn = 100
where service in ('eSIM AT&T', 'eSIM BAIT');
