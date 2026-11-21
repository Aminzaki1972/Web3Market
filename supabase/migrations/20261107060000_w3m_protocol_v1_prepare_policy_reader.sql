-- W3M Protocol V1: expose validated deal terms and the fixed commission basis as exact text.
-- Read-only and service-role-only; this RPC does not lock or write a policy.
begin;

-- Replace the legacy full-deal 7.5% validator with the W3M V1 fixed-basis rule.
create or replace function public.validate_deal_release_policy(p_deal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $validator$
declare
  d public.deals%rowtype;
  p public.deal_release_policies%rowtype;
  basis numeric;
  fee numeric;
  net numeric;
begin
  select * into d from public.deals where id=p_deal_id;
  if not found then return jsonb_build_object('valid',false,'error','deal_not_found'); end if;

  if coalesce(d.dispute_status,'none') not in ('none','resolved_seller') then
    return jsonb_build_object('valid',false,'error','deal_disputed');
  end if;
  if d.dispute_status='resolved_seller' then
    if d.status is distinct from 'disputed' or not exists (
      select 1
        from public.deal_disputes x
        join public.w3m_deal_dispute_decisions decision
          on decision.deal_id=x.deal_id and decision.dispute_id=x.id
        join lateral (
          select tv.id, tv.terms_hash
            from public.w3m_deal_terms_versions tv
           where tv.deal_id=p_deal_id
           order by tv.terms_version desc
           limit 1
        ) latest on true
       where x.deal_id=p_deal_id
         and x.status='resolved'
         and x.resolution='seller_wins'
         and decision.outcome='seller_wins'
         and decision.terms_version_id=latest.id
         and decision.terms_hash=latest.terms_hash
    ) then
      return jsonb_build_object('valid',false,'error','seller_win_decision_required');
    end if;
  end if;

  if d.payment_status <> 'confirmed' or d.payment_tx_hash is null then
    return jsonb_build_object('valid',false,'error','payment_not_confirmed');
  end if;
  if d.delivery_status <> 'accepted' or d.buyer_approved_at is null then
    return jsonb_build_object('valid',false,'error','buyer_delivery_approval_required');
  end if;
  if d.chain_id <> 56 or d.safe_address is null or d.token_contract is null
     or lower(d.token_contract) <> lower('0x55d398326f99059ff775485246999027b3197955')
     or upper(coalesce(d.token_symbol,d.currency,'')) <> 'USDT' then
    return jsonb_build_object('valid',false,'error','settlement_config_incomplete');
  end if;

  basis := round(d.amount * 50 / 100, 18);
  fee := round(basis * 7.5 / 100, 18);
  net := d.amount - fee;
  if d.platform_fee_percent <> 7.5
     or d.platform_fee is distinct from fee
     or d.platform_fee_amount is distinct from fee
     or d.seller_net_amount is distinct from net then
    return jsonb_build_object('valid',false,'error','deal_commission_snapshot_mismatch');
  end if;

  select * into p from public.deal_release_policies where deal_id=p_deal_id;
  if p.id is not null and p.status in ('locked','ready','released') then
    if p.deal_amount<>d.amount
       or p.commission_basis_amount is distinct from basis
       or p.fee_percent<>7.5
       or p.fee_amount<>fee
       or p.seller_net_amount<>net
       or lower(p.safe_address)<>lower(d.safe_address)
       or lower(p.token_contract)<>lower(d.token_contract)
       or p.chain_id<>56
       or p.safe_nonce is null then
      return jsonb_build_object('valid',false,'error','locked_policy_mismatch');
    end if;
  end if;

  return jsonb_build_object(
    'valid',true,'deal_amount',d.amount,
    'commission_basis_percent',50,'commission_basis_amount',basis,
    'fee_percent',7.5,'fee_amount',fee,'seller_net_amount',net,
    'safe_nonce',p.safe_nonce
  );
end;
$validator$;

create or replace function public.w3m_read_validated_release_policy(p_deal_id uuid)
returns table (
  valid text,
  deal_amount text,
  commission_basis_amount text,
  fee_percent text,
  fee_amount text,
  seller_net_amount text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
  v_amount numeric;
  v_basis numeric;
  v_fee numeric;
  v_net numeric;
begin
  if p_deal_id is null then
    raise exception 'Deal ID is required' using errcode = '22023';
  end if;

  v_result := to_jsonb(public.validate_deal_release_policy(p_deal_id));
  if v_result is null or jsonb_typeof(v_result) <> 'object'
     or coalesce(v_result ->> 'valid', 'false') <> 'true'
     or coalesce(v_result ->> 'deal_amount','') !~ '^(0|[1-9][0-9]*)([.][0-9]+)?$' then
    return query select 'false'::text, null::text, null::text, null::text, null::text, null::text;
    return;
  end if;

  v_amount := (v_result ->> 'deal_amount')::numeric;
  if v_amount <= 0 then
    return query select 'false'::text, null::text, null::text, null::text, null::text, null::text;
    return;
  end if;
  v_basis := round(v_amount * 50 / 100, 18);
  v_fee := round(v_basis * 7.5 / 100, 18);
  v_net := v_amount - v_fee;

  return query select 'true'::text, v_amount::text, v_basis::text, '7.5'::text, v_fee::text, v_net::text;
end;
$function$;

revoke all on function public.w3m_read_validated_release_policy(uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_read_validated_release_policy(uuid)
  to service_role;

comment on function public.w3m_read_validated_release_policy(uuid) is
  'Read-only wrapper around the existing release-policy validator; returns exact deal value, fixed 50% commission basis, 7.5% basis fee, and seller net as text.';

commit;
