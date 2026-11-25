-- One-time, account-bound wallet-browser handoff. No Supabase Auth session is issued.
create table if not exists public.wallet_connection_handoffs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role = 'buyer'),
  purpose text not null check (purpose = 'buyer_wallet_ownership'),
  ticket_hash text not null unique check (ticket_hash ~ '^[0-9a-f]{64}$'),
  capability_hash text unique check (capability_hash is null or capability_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  redeemed_at timestamptz,
  capability_expires_at timestamptz,
  challenge_started_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint wallet_connection_handoff_redemption_state check (
    (redeemed_at is null and capability_hash is null and capability_expires_at is null)
    or
    (redeemed_at is not null and capability_hash is not null and capability_expires_at is not null)
  )
);

create index if not exists wallet_connection_handoffs_user_created_idx
  on public.wallet_connection_handoffs (user_id, created_at desc);

create index if not exists wallet_connection_handoffs_expiry_idx
  on public.wallet_connection_handoffs (expires_at)
  where consumed_at is null;

alter table public.wallet_connection_handoffs enable row level security;
revoke all on table public.wallet_connection_handoffs from public, anon, authenticated;
grant all on table public.wallet_connection_handoffs to service_role;

-- Bind the narrowly scoped capability to the exact challenge created by this handoff.
alter table public.wallet_connection_handoffs
  add column if not exists verification_nonce_hash text
  check (verification_nonce_hash is null or verification_nonce_hash ~ '^[0-9a-f]{64}$');
