-- Server-only wallet ownership verification.
-- Additive to the live wallets/wallet_verifications schema.
-- Run in isolated branch CI first; never apply directly to production.

begin;

-- Support multiple verified wallets per account/network. Keep global
-- (lower(address), chain_id) uniqueness to prevent cross-account reuse.
drop index if exists public.wallets_one_verified_per_user_chain;

-- Clients may read their own wallet records, but cannot create, verify, edit,
-- or delete them. Mutations are performed by the authenticated Edge Function.
revoke insert, update, delete on table public.wallets from anon, authenticated;
grant select on table public.wallets to authenticated;
grant all on table public.wallets to service_role;

-- Challenge rows are server-managed. Preserve the existing own-row SELECT policy.
revoke insert, update, delete on table public.wallet_verifications from anon, authenticated;
grant select on table public.wallet_verifications to authenticated;
grant all on table public.wallet_verifications to service_role;

create or replace function public.w3m_consume_wallet_verification(
  p_nonce text,
  p_user_id uuid,
  p_wallet_address text,
  p_chain_id bigint,
  p_signature text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $wallet_verify$
declare
  v_wallet_id uuid;
  v_now timestamptz := clock_timestamp();
begin
  if p_nonce is null or length(p_nonce) < 32
     or p_user_id is null
     or p_wallet_address is null
     or lower(p_wallet_address) !~ '^0x[0-9a-f]{40}$'
     or p_chain_id is distinct from 56
     or p_signature is null
     or p_signature !~ '^0x[0-9a-fA-F]{130}$' then
    raise exception 'Invalid wallet verification arguments' using errcode = '22023';
  end if;

  -- Conditional UPDATE is the atomic one-time consume operation.
  update public.wallet_verifications
     set status = 'verified',
         signature = p_signature,
         verified_at = v_now
   where nonce = p_nonce
     and user_id = p_user_id
     and lower(wallet_address) = lower(p_wallet_address)
     and chain_id = p_chain_id
     and status = 'pending'
     and expires_at > v_now
   returning wallet_id into v_wallet_id;

  if v_wallet_id is null then
    raise exception 'Wallet verification challenge is missing, expired, or already used'
      using errcode = '23505';
  end if;

  update public.wallets
     set is_verified = true,
         verified_at = v_now,
         updated_at = v_now
   where id = v_wallet_id
     and user_id = p_user_id
     and lower(address) = lower(p_wallet_address)
     and chain_id = p_chain_id;

  if not found then
    raise exception 'Wallet record does not match the consumed challenge'
      using errcode = '23503';
  end if;

  return jsonb_build_object(
    'verified', true,
    'wallet_id', v_wallet_id,
    'user_id', p_user_id,
    'address', lower(p_wallet_address),
    'chain_id', p_chain_id,
    'verified_at', v_now
  );
end;
$wallet_verify$;

revoke all on function public.w3m_consume_wallet_verification(text, uuid, text, bigint, text)
  from public, anon, authenticated, service_role;
grant execute on function public.w3m_consume_wallet_verification(text, uuid, text, bigint, text)
  to service_role;

comment on function public.w3m_consume_wallet_verification(text, uuid, text, bigint, text) is
  'Atomically consumes a pending one-time wallet challenge and marks its matching wallet verified. Callable only by the trusted service-role Edge Function after signature recovery.';

commit;
