-- W3M Protocol V1 — payment requires both parties' current signed purchase agreement.
-- Isolated draft migration. Never apply to production as part of this work.
begin;

create or replace function public.w3m_deal_payment_agreement_ready(p_deal_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $gate$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_buyer public.profiles%rowtype;
  v_seller public.profiles%rowtype;
  v_current_terms jsonb;
  v_acceptance_count integer;
  v_buyer_acceptance_count integer;
  v_seller_acceptance_count integer;
begin
  if p_deal_id is null then return false; end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id;
  if not found or v_deal.buyer_id is null or v_deal.seller_id is null
     or v_deal.buyer_id = v_deal.seller_id then
    return false;
  end if;

  select p.* into v_buyer from public.profiles p where p.id = v_deal.buyer_id;
  if not found or v_buyer.wallet_verified is not true
     or v_buyer.wallet_address is null or v_buyer.wallet_verified_at is null
     or v_buyer.wallet_verified_at > pg_catalog.now() then
    return false;
  end if;

  select p.* into v_seller from public.profiles p where p.id = v_deal.seller_id;
  if not found or v_seller.wallet_verified is not true
     or v_seller.wallet_address is null or v_seller.wallet_verified_at is null
     or v_seller.wallet_verified_at > pg_catalog.now()
     or pg_catalog.lower(v_buyer.wallet_address) = pg_catalog.lower(v_seller.wallet_address) then
    return false;
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found or v_terms.buyer_id is distinct from v_deal.buyer_id
     or v_terms.seller_id is distinct from v_deal.seller_id
     or v_terms.project_id is distinct from v_deal.project_id
     or v_terms.chain_id is distinct from 56
     or pg_catalog.lower(v_terms.safe_address) is distinct from pg_catalog.lower(v_deal.safe_address) then
    return false;
  end if;

  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_current_terms is null or v_terms.canonical_terms is distinct from v_current_terms then
    return false;
  end if;

  select
    pg_catalog.count(*),
    pg_catalog.count(*) filter (where a.party_role = 'buyer'
      and a.party_id = v_deal.buyer_id
      and pg_catalog.lower(a.wallet_address) = pg_catalog.lower(v_buyer.wallet_address)),
    pg_catalog.count(*) filter (where a.party_role = 'seller'
      and a.party_id = v_deal.seller_id
      and pg_catalog.lower(a.wallet_address) = pg_catalog.lower(v_seller.wallet_address))
  into v_acceptance_count, v_buyer_acceptance_count, v_seller_acceptance_count
    from public.w3m_deal_agreement_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.terms_version = v_terms.terms_version
     and a.terms_hash = v_terms.terms_hash
     and a.chain_id = 56
     and pg_catalog.lower(a.safe_address) = pg_catalog.lower(v_deal.safe_address)
     and a.typed_data_digest ~ '^0x[0-9a-fA-F]{64}$'
     and a.signature ~ '^0x[0-9a-fA-F]{130}$';

  return v_acceptance_count = 2
     and v_buyer_acceptance_count = 1
     and v_seller_acceptance_count = 1;
end;
$gate$;

revoke all on function public.w3m_deal_payment_agreement_ready(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.w3m_read_deal_payment_agreement_gate(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $read_gate$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_buyer_signed boolean := false;
  v_seller_signed boolean := false;
  v_ready boolean := false;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M_AGREEMENT_GATE_INPUT_INVALID' using errcode = '22023';
  end if;

  select d.* into v_deal from public.deals d where d.id = p_deal_id;
  if not found then raise exception 'W3M_AGREEMENT_GATE_DEAL_NOT_FOUND' using errcode = 'P0002'; end if;
  if p_actor_id not in (v_deal.buyer_id, v_deal.seller_id) then
    raise exception 'W3M_AGREEMENT_GATE_PARTY_REQUIRED' using errcode = '42501';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc limit 1;

  if found then
    select exists (
      select 1 from public.w3m_deal_agreement_acceptances a
       where a.deal_id = p_deal_id and a.terms_version_id = v_terms.id
         and a.terms_version = v_terms.terms_version and a.terms_hash = v_terms.terms_hash
         and a.party_role = 'buyer' and a.party_id = v_deal.buyer_id
    ) into v_buyer_signed;
    select exists (
      select 1 from public.w3m_deal_agreement_acceptances a
       where a.deal_id = p_deal_id and a.terms_version_id = v_terms.id
         and a.terms_version = v_terms.terms_version and a.terms_hash = v_terms.terms_hash
         and a.party_role = 'seller' and a.party_id = v_deal.seller_id
    ) into v_seller_signed;
  end if;

  v_ready := public.w3m_deal_payment_agreement_ready(p_deal_id);
  return pg_catalog.jsonb_build_object(
    'ready', v_ready,
    'reason', case when v_ready then 'BOTH_PARTIES_SIGNED_CURRENT_AGREEMENT'
      when v_terms.id is null then 'AGREEMENT_NOT_PREPARED'
      when not v_buyer_signed then 'BUYER_SIGNATURE_REQUIRED'
      when not v_seller_signed then 'SELLER_SIGNATURE_REQUIRED'
      else 'AGREEMENT_TERMS_STALE_OR_WALLETS_UNVERIFIED' end,
    'terms_version', v_terms.terms_version,
    'terms_hash', v_terms.terms_hash,
    'buyer_signed', v_buyer_signed,
    'seller_signed', v_seller_signed
  );
end;
$read_gate$;

revoke all on function public.w3m_read_deal_payment_agreement_gate(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_read_deal_payment_agreement_gate(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_payment_requires_signed_agreement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $guard$
begin
  if new.payment_status = 'confirmed' then
    if tg_op = 'INSERT' then
      raise exception 'W3M_PAYMENT_REQUIRES_EXISTING_DEAL_AND_BOTH_CURRENT_AGREEMENT_SIGNATURES'
        using errcode = '23514';
    elsif old.payment_status is distinct from 'confirmed'
       and not public.w3m_deal_payment_agreement_ready(new.id) then
      raise exception 'W3M_PAYMENT_REQUIRES_BOTH_CURRENT_AGREEMENT_SIGNATURES'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$guard$;

revoke all on function public.w3m_guard_deal_payment_requires_signed_agreement()
  from public, anon, authenticated, service_role;

drop trigger if exists w3m_deal_payment_requires_signed_agreement on public.deals;
create trigger w3m_deal_payment_requires_signed_agreement
before insert or update of payment_status on public.deals
for each row execute function public.w3m_guard_deal_payment_requires_signed_agreement();


-- Once funding is confirmed, the exact signed Asset Manifest is immutable.
-- The row lock serializes this mutation against payment confirmation.
create or replace function public.w3m_guard_asset_manifest_after_funding()
returns trigger
language plpgsql
security definer
set search_path = ''
as $manifest_guard$
declare
  v_payment_status text;
begin
  select d.payment_status into v_payment_status
    from public.deals d
   where d.id = new.deal_id
   for update;
  if not found then
    raise exception 'W3M manifest deal binding is missing' using errcode = '23503';
  end if;
  if v_payment_status = 'confirmed' then
    raise exception 'W3M_SIGNED_ASSET_MANIFEST_FROZEN_AFTER_FUNDING'
      using errcode = '55000';
  end if;
  return new;
end;
$manifest_guard$;

revoke all on function public.w3m_guard_asset_manifest_after_funding()
  from public, anon, authenticated, service_role;

drop trigger if exists w3m_asset_manifest_frozen_after_funding
  on public.w3m_deal_asset_manifest_drafts;
create trigger w3m_asset_manifest_frozen_after_funding
before insert or update on public.w3m_deal_asset_manifest_drafts
for each row execute function public.w3m_guard_asset_manifest_after_funding();


-- One comprehensive buyer receipt for every mandatory and optional asset in
-- the signed manifest. The receipt is bound to the exact APA, manifest and
-- latest unexpired PASS acquisition report.
create table if not exists public.w3m_deal_delivery_acceptances (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals(id) on delete restrict,
  buyer_id uuid not null references public.profiles(id) on delete restrict,
  terms_version_id uuid not null references public.w3m_deal_terms_versions(id) on delete restrict,
  terms_version bigint not null check (terms_version > 0),
  terms_hash text not null check (terms_hash ~ '^[0-9a-f]{64}
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
),
  asset_manifest_hash text not null check (asset_manifest_hash ~ '^[0-9a-f]{64}
),
  report_id uuid not null references public.w3m_acquisition_reports(id) on delete restrict,
  report_version integer not null check (report_version > 0),
  report_hash text not null check (report_hash ~ '^[0-9a-f]{64}
),
  evidence_hash text not null check (evidence_hash ~ '^[0-9a-f]{64}
),
  accepted_at timestamptz not null default now(),
  unique (deal_id, terms_version_id, report_id)
);

alter table public.w3m_deal_delivery_acceptances enable row level security;
revoke all on table public.w3m_deal_delivery_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.w3m_deal_delivery_acceptances to service_role;

create or replace function public.w3m_reject_delivery_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $immutable$
begin
  raise exception 'W3M buyer delivery acceptance is append-only'
    using errcode = '55000';
end;
$immutable$;

revoke all on function public.w3m_reject_delivery_acceptance_mutation()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_acceptance_immutable
  on public.w3m_deal_delivery_acceptances;
create trigger w3m_deal_delivery_acceptance_immutable
before update or delete on public.w3m_deal_delivery_acceptances
for each row execute function public.w3m_reject_delivery_acceptance_mutation();

create or replace function public.w3m_accept_deal_asset_delivery(
  p_deal_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $accept_delivery$
declare
  v_deal public.deals%rowtype;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_report public.w3m_acquisition_reports%rowtype;
  v_existing public.w3m_deal_delivery_acceptances%rowtype;
  v_manifest jsonb;
  v_manifest_hash text;
  v_current_terms jsonb;
  v_accepted_at timestamptz := pg_catalog.now();
  v_stale_evidence_count integer := 0;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'W3M delivery acceptance input is invalid' using errcode = '22023';
  end if;

  select d.* into v_deal
    from public.deals d
   where d.id = p_deal_id
   for update;
  if not found then raise exception 'W3M deal not found' using errcode = 'P0002'; end if;
  if p_actor_id is distinct from v_deal.buyer_id then
    raise exception 'Only the buyer may acknowledge receipt of the deal assets' using errcode = '42501';
  end if;
  if v_deal.payment_status is distinct from 'confirmed'
     or v_deal.payment_tx_hash is null
     or v_deal.payment_tx_hash !~ '^0x[0-9a-fA-F]{64}     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until is null or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;

     or v_deal.delivery_status = 'rejected'
     or v_deal.dispute_status is distinct from 'none' then
    raise exception 'W3M delivery receipt requires confirmed funding and no active dispute' using errcode = '23514';
  end if;
  if not public.w3m_deal_payment_agreement_ready(p_deal_id) then
    raise exception 'W3M delivery receipt requires both parties current APA signatures' using errcode = '23514';
  end if;

  select tv.* into v_terms
    from public.w3m_deal_terms_versions tv
   where tv.deal_id = p_deal_id
   order by tv.terms_version desc
   limit 1;
  if not found then
    raise exception 'W3M signed purchase agreement version is missing' using errcode = '23514';
  end if;
  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_terms.canonical_terms is distinct from v_current_terms then
    raise exception 'W3M signed purchase agreement is stale' using errcode = '23514';
  end if;
  v_manifest := v_terms.canonical_terms->'assetManifest';
  if jsonb_typeof(v_manifest->'assets') is distinct from 'array'
     or jsonb_array_length(v_manifest->'assets') < 1 then
    raise exception 'W3M signed asset manifest is missing' using errcode = '23514';
  end if;

  select r.* into v_report
    from public.w3m_acquisition_reports r
   where r.deal_id = p_deal_id::text
   order by r.report_version desc, r.issued_at desc
   limit 1;
  if not found
     or v_report.status is distinct from 'PASS'
     or v_report.issued_at > v_accepted_at
     or v_report.expires_at <= v_accepted_at
     or v_report.report_signature is null
     or v_report.report_payload->>'dealTermsHash' is distinct from v_terms.terms_hash
     or v_report.project_id is distinct from v_deal.project_id::text
     or v_report.buyer_id is distinct from v_deal.buyer_id::text
     or v_report.seller_id is distinct from v_deal.seller_id::text then
    raise exception 'A current signed PASS acquisition report for this exact APA and asset manifest is required'
      using errcode = '23514';
  end if;

  select pg_catalog.count(*) into v_stale_evidence_count
    from public.w3m_acquisition_evidence e
   where e.report_id = v_report.id
     and e.mandatory is true
     and e.evidence_type in ('OWNERSHIP_CONTROL','ASSET_TRANSFER')
     and (e.result is distinct from 'PASS' or e.valid_until <= v_accepted_at);
  if v_stale_evidence_count <> 0 then
    raise exception 'W3M mandatory asset transfer evidence is not current' using errcode = '23514';
  end if;

  v_manifest_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to((v_manifest::text),'UTF8'),
      'sha256'
    ),
    'hex'
  );

  select a.* into v_existing
    from public.w3m_deal_delivery_acceptances a
   where a.deal_id = p_deal_id
     and a.terms_version_id = v_terms.id
     and a.report_id = v_report.id;
  if found then
    if v_existing.buyer_id = p_actor_id
       and v_existing.terms_version_id = v_terms.id
       and v_existing.terms_hash = v_terms.terms_hash
       and v_existing.asset_manifest_hash = v_manifest_hash
       and v_existing.report_id = v_report.id
       and v_existing.report_hash = v_report.report_hash
       and v_existing.evidence_hash = v_report.evidence_hash then
      return pg_catalog.jsonb_build_object(
        'accepted',true,'idempotent',true,'deal_id',p_deal_id,
        'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
        'asset_manifest_hash',v_existing.asset_manifest_hash,
        'report_id',v_existing.report_id,'report_version',v_existing.report_version,
        'accepted_at',v_existing.accepted_at
      );
    end if;
    raise exception 'A different immutable W3M delivery receipt already exists for this deal'
      using errcode = '23505';
  end if;

  insert into public.w3m_deal_delivery_acceptances(
    deal_id,buyer_id,terms_version_id,terms_version,terms_hash,asset_manifest_hash,
    report_id,report_version,report_hash,evidence_hash,accepted_at
  ) values (
    p_deal_id,p_actor_id,v_terms.id,v_terms.terms_version,v_terms.terms_hash,v_manifest_hash,
    v_report.id,v_report.report_version,v_report.report_hash,v_report.evidence_hash,v_accepted_at
  ) returning * into v_existing;

  update public.deals
     set delivery_status = 'accepted',
         buyer_approved_at = v_accepted_at,
         delivery_accepted_at = v_accepted_at
   where id = p_deal_id;

  return pg_catalog.jsonb_build_object(
    'accepted',true,'idempotent',false,'deal_id',p_deal_id,
    'terms_version',v_existing.terms_version,'terms_hash',v_existing.terms_hash,
    'asset_manifest_hash',v_existing.asset_manifest_hash,
    'report_id',v_existing.report_id,'report_version',v_existing.report_version,
    'accepted_at',v_existing.accepted_at
  );
end;
$accept_delivery$;

revoke all on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_accept_deal_asset_delivery(uuid,uuid)
  to service_role;

create or replace function public.w3m_guard_deal_delivery_receipt_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $delivery_guard$
declare
  v_acceptance public.w3m_deal_delivery_acceptances%rowtype;
begin
  if new.delivery_status = 'accepted'
     and (old.delivery_status is distinct from 'accepted'
       or new.buyer_approved_at is distinct from old.buyer_approved_at) then
    select a.* into v_acceptance
      from public.w3m_deal_delivery_acceptances a
     where a.deal_id = new.id
       and a.buyer_id = new.buyer_id
       and a.accepted_at = new.buyer_approved_at
       and a.terms_version_id = (
         select tv.id from public.w3m_deal_terms_versions tv
          where tv.deal_id = new.id order by tv.terms_version desc limit 1
       )
       and a.report_id = (
         select r.id from public.w3m_acquisition_reports r
          where r.deal_id = new.id::text
          order by r.report_version desc, r.issued_at desc limit 1
       );
    if not found then
      raise exception 'W3M_DELIVERY_REQUIRES_SINGLE_BUYER_ASSET_RECEIPT_FOR_CURRENT_TERMS_AND_REPORT'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$delivery_guard$;

revoke all on function public.w3m_guard_deal_delivery_receipt_required()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_deal_delivery_requires_receipt on public.deals;
create trigger w3m_deal_delivery_requires_receipt
before update of delivery_status, buyer_approved_at on public.deals
for each row execute function public.w3m_guard_deal_delivery_receipt_required();

commit;
