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

commit;
