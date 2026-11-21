-- W3M Protocol V1: expose validated deal terms and the fixed commission basis as exact text.
-- Read-only and service-role-only; this RPC does not lock or write a policy.
begin;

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
