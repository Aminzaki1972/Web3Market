-- Make wallet disconnection and primary-wallet selection atomic.
-- A disconnected wallet is no longer eligible to become primary until the
-- owner proves control again with a fresh one-time signature.
create or replace function public.w3m_disconnect_primary_wallet(
  p_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $wallet_disconnect$
declare
  v_address text;
  v_now timestamptz := clock_timestamp();
begin
  if p_user_id is null then
    raise exception 'A valid account is required' using errcode = '22023';
  end if;

  select wallet_address
    into v_address
    from public.profiles
   where id = p_user_id
   for update;

  if not found then
    raise exception 'Account profile does not exist' using errcode = '23503';
  end if;

  if v_address is not null then
    update public.wallets
       set is_verified = false,
           verified_at = null,
           updated_at = v_now
     where user_id = p_user_id
       and chain_id = 56
       and lower(address) = lower(v_address);

    update public.wallet_verifications
       set status = 'expired'
     where user_id = p_user_id
       and chain_id = 56
       and lower(wallet_address) = lower(v_address)
       and status = 'pending';
  end if;

  update public.profiles
     set wallet_address = null,
         wallet_verified = false,
         wallet_verified_at = null,
         updated_at = v_now
   where id = p_user_id;

  return jsonb_build_object(
    'disconnected', true,
    'user_id', p_user_id,
    'address', case when v_address is null then null else lower(v_address) end
  );
end;
$wallet_disconnect$;

create or replace function public.w3m_set_primary_wallet(
  p_user_id uuid,
  p_wallet_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $wallet_primary$
declare
  v_address text;
  v_verified_at timestamptz;
  v_now timestamptz := clock_timestamp();
begin
  if p_user_id is null or p_wallet_id is null then
    raise exception 'A valid account and wallet record are required' using errcode = '22023';
  end if;

  perform 1
    from public.profiles
   where id = p_user_id
   for update;

  if not found then
    raise exception 'Account profile does not exist' using errcode = '23503';
  end if;

  select address, verified_at
    into v_address, v_verified_at
    from public.wallets
   where id = p_wallet_id
     and user_id = p_user_id
     and chain_id = 56
     and is_verified = true
     and verified_at is not null
   for update;

  if not found then
    raise exception 'Only an actively verified BNB wallet can be selected as primary' using errcode = '23514';
  end if;

  update public.profiles
     set wallet_address = lower(v_address),
         wallet_verified = true,
         wallet_verified_at = v_verified_at,
         updated_at = v_now
   where id = p_user_id;

  return jsonb_build_object(
    'primary', true,
    'user_id', p_user_id,
    'wallet_id', p_wallet_id,
    'address', lower(v_address),
    'verified_at', v_verified_at
  );
end;
$wallet_primary$;

revoke all on function public.w3m_disconnect_primary_wallet(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.w3m_set_primary_wallet(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.w3m_disconnect_primary_wallet(uuid) to service_role;
grant execute on function public.w3m_set_primary_wallet(uuid, uuid) to service_role;

comment on function public.w3m_disconnect_primary_wallet(uuid) is
  'Atomically disconnects the account primary wallet, revokes its verified status, expires its pending challenges, and clears profile wallet fields. Service-role only.';
comment on function public.w3m_set_primary_wallet(uuid, uuid) is
  'Atomically selects only an actively verified BNB wallet as primary; disconnected wallet records cannot be reactivated without fresh ownership verification. Service-role only.';
