-- W3M Protocol V1: server-only, read-only exact-text Deal Room snapshot.
-- This RPC exists only in the isolated branch until separately reviewed/approved.
-- Add the V1 fixed commission basis before any later snapshot/signature migration reads it.
alter table public.deal_release_policies
  add column if not exists commission_basis_amount numeric(38,18);

-- Keep legacy deal fee snapshots aligned with the V1 fixed 50% commission basis.
create or replace function public.enforce_deal_financials_on_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
declare
  owner uuid;
  basis numeric;
  fee numeric;
begin
  select owner_id into owner from public.projects where id=new.project_id;
  if owner is null then raise exception 'Listing not found'; end if;
  if new.buyer_id<>auth.uid() and auth.uid() is not null then raise exception 'Buyer must be the authenticated user'; end if;
  if new.seller_id<>owner then raise exception 'Invalid seller for listing'; end if;
  if new.amount is null or new.amount<=0 then raise exception 'Invalid deal amount'; end if;
  basis := round(new.amount * 50 / 100, 18);
  fee := round(basis * 7.5 / 100, 18);
  new.platform_fee_percent := 7.5;
  new.platform_fee := fee;
  new.seller_net_amount := new.amount - fee;
  new.fee_locked_at := coalesce(new.fee_locked_at, now());
  return new;
end;
$function$;

create or replace function public.set_web3market_deal_fee()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
declare
  basis numeric;
begin
  if tg_op='INSERT' then
    basis := round(coalesce(new.amount,0) * 50 / 100, 18);
    new.platform_fee_percent := 7.50;
    new.platform_fee := round(basis * 7.5 / 100, 18);
    new.seller_net_amount := new.amount - new.platform_fee;
    new.fee_locked_at := coalesce(new.fee_locked_at, now());
  else
    new.platform_fee_percent := old.platform_fee_percent;
    new.platform_fee := old.platform_fee;
    new.seller_net_amount := old.seller_net_amount;
    new.fee_locked_at := old.fee_locked_at;
  end if;
  if coalesce(new.amount,0)<=0 then raise exception 'Deal amount must be greater than zero'; end if;
  return new;
end;
$function$;

create or replace function public.w3m_read_dealroom_terms_snapshot(p_deal_id uuid)
returns table (
  deal_id text,
  deal_status text,
  project_id text,
  buyer_id text,
  seller_id text,
  project_owner_id text,
  project_status text,
  buyer_wallet text,
  buyer_wallet_verified text,
  buyer_wallet_verified_at text,
  seller_wallet text,
  seller_wallet_verified text,
  seller_wallet_verified_at text,
  deal_amount text,
  currency text,
  expected_amount text,
  deal_chain_id text,
  deal_safe_address text,
  deal_token_contract text,
  payment_status text,
  payment_tx_hash text,
  delivery_status text,
  buyer_approved_at text,
  dispute_status text,
  release_tx_hash text,
  policy_deal_id text,
  policy_deal_amount text,
  policy_fee_percent text,
  policy_fee_amount text,
  policy_seller_net_amount text,
  policy_chain_id text,
  policy_safe_address text,
  policy_token_contract text,
  policy_seller_wallet text,
  policy_platform_wallet text,
  policy_safe_nonce text,
  policy_status text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    d.id::text,
    d.status::text,
    d.project_id::text,
    d.buyer_id::text,
    d.seller_id::text,
    project.owner_id::text,
    project.status::text,
    buyer_profile.wallet_address,
    buyer_profile.wallet_verified::text,
    buyer_profile.wallet_verified_at::text,
    seller_profile.wallet_address,
    seller_profile.wallet_verified::text,
    seller_profile.wallet_verified_at::text,
    d.amount::text,
    d.currency,
    d.expected_amount::text,
    d.chain_id::text,
    d.safe_address,
    d.token_contract,
    d.payment_status,
    d.payment_tx_hash,
    d.delivery_status,
    d.buyer_approved_at::text,
    d.dispute_status,
    d.release_tx_hash,
    p.deal_id::text,
    p.deal_amount::text,
    p.fee_percent::text,
    p.fee_amount::text,
    p.seller_net_amount::text,
    p.chain_id::text,
    p.safe_address,
    p.token_contract,
    p.seller_wallet,
    p.platform_wallet,
    p.safe_nonce::text,
    p.status
  from public.deals d
  left join public.deal_release_policies p on p.deal_id = d.id
  left join public.projects project on project.id = d.project_id
  left join public.profiles buyer_profile on buyer_profile.id = d.buyer_id
  left join public.profiles seller_profile on seller_profile.id = d.seller_id
  where d.id = p_deal_id;
$$;

revoke all on function public.w3m_read_dealroom_terms_snapshot(uuid) from public, anon, authenticated;
grant execute on function public.w3m_read_dealroom_terms_snapshot(uuid) to service_role;
