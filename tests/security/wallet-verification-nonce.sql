-- Disposable PostgreSQL integration test for the server-issued wallet nonce flow.
-- Runs only in GitHub Actions against an ephemeral PostgreSQL service.

create extension if not exists pgcrypto;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid
language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table auth.users (id uuid primary key);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'buyer',
  wallet_address text,
  wallet_verified boolean not null default false,
  wallet_verified_at timestamptz,
  updated_at timestamptz not null default now()
);

create table public.wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  address text not null,
  chain_id bigint not null,
  network text not null default 'bnb',
  is_verified boolean not null default false,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, chain_id, address)
);
create unique index wallets_address_chain_lower_unique on public.wallets(lower(address), chain_id);
create unique index wallets_one_verified_per_user_chain on public.wallets(user_id, chain_id) where is_verified = true;
alter table public.wallets enable row level security;
create policy wallets_own_select on public.wallets for select to authenticated using (user_id = auth.uid());
create policy wallets_own_insert on public.wallets for insert to authenticated with check (user_id = auth.uid());
create policy wallets_own_update on public.wallets for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy wallets_own_delete on public.wallets for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.wallets to authenticated;
grant all on public.wallets to service_role;

create table public.wallet_verifications (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.wallets(id) on delete cascade,
  nonce text not null unique,
  message text not null,
  signature text,
  status text not null default 'pending' check (status in ('pending','verified','expired','failed')),
  expires_at timestamptz not null,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete cascade,
  wallet_address text,
  chain_id bigint
);
alter table public.wallet_verifications enable row level security;
create policy wallet_verifications_select_own on public.wallet_verifications for select to authenticated
using (exists (select 1 from public.wallets w where w.id = wallet_id and w.user_id = auth.uid()));
grant select on public.wallet_verifications to authenticated;
grant all on public.wallet_verifications to service_role;

insert into auth.users(id) values
 ('10000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-000000000002');

insert into public.profiles(id,role) values
 ('10000000-0000-4000-8000-000000000001','buyer');

\i supabase/migrations/20261123120000_wallet_verification_server_nonce_v1.sql
\i supabase/migrations/20261124162353_w3m_wallet_profile_atomic_sync_v1.sql
\i supabase/migrations/20261124190000_w3m_wallet_disconnect_primary_atomic_v1.sql

insert into public.wallets(id,user_id,address,chain_id)
values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','0x1111111111111111111111111111111111111111',56),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','0x2222222222222222222222222222222222222222',56);

insert into public.wallet_verifications(wallet_id,user_id,wallet_address,chain_id,nonce,message,expires_at)
values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','0x1111111111111111111111111111111111111111',56,repeat('a',64),'challenge-one',now()+interval '5 minutes'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','0x2222222222222222222222222222222222222222',56,repeat('b',64),'challenge-two',now()+interval '5 minutes');

-- Two distinct wallets for one user/network can both become verified.
set role service_role;
select public.w3m_consume_wallet_verification(
  repeat('a',64),'10000000-0000-4000-8000-000000000001',
  '0x1111111111111111111111111111111111111111',56,'0x'||repeat('a',130)
);
select public.w3m_consume_wallet_verification(
  repeat('b',64),'10000000-0000-4000-8000-000000000001',
  '0x2222222222222222222222222222222222222222',56,'0x'||repeat('b',130)
);
reset role;

do $$
begin
  if (select count(*) from public.wallets where user_id='10000000-0000-4000-8000-000000000001' and chain_id=56 and is_verified) <> 2 then
    raise exception 'Expected two independently verified wallets for one user/network';
  end if;
  if (select count(*) from public.wallet_verifications where status='verified') <> 2 then
    raise exception 'Both consumed challenges must be marked verified';
  end if;
  if not exists (
    select 1 from public.profiles
     where id='10000000-0000-4000-8000-000000000001'
       and wallet_address='0x2222222222222222222222222222222222222222'
       and wallet_verified=true
       and wallet_verified_at is not null
  ) then
    raise exception 'Verified wallet must be synchronized to the account profile';
  end if;
  if has_table_privilege('authenticated','public.wallets','INSERT')
     or has_table_privilege('authenticated','public.wallets','UPDATE')
     or has_table_privilege('authenticated','public.wallets','DELETE') then
    raise exception 'Authenticated clients unexpectedly retain wallet mutation privileges';
  end if;
  if has_table_privilege('authenticated','public.wallet_verifications','INSERT')
     or has_table_privilege('authenticated','public.wallet_verifications','UPDATE') then
    raise exception 'Authenticated clients unexpectedly retain challenge mutation privileges';
  end if;
  if has_function_privilege('authenticated','public.w3m_consume_wallet_verification(text,uuid,text,bigint,text)','EXECUTE') then
    raise exception 'Authenticated clients can execute the server-only nonce consumer';
  end if;
  if not has_function_privilege('service_role','public.w3m_consume_wallet_verification(text,uuid,text,bigint,text)','EXECUTE') then
    raise exception 'service_role cannot execute the nonce consumer';
  end if;
end $$;

-- Replaying a consumed nonce must fail.
do $$
begin
  begin
    perform public.w3m_consume_wallet_verification(
      repeat('a',64),'10000000-0000-4000-8000-000000000001',
      '0x1111111111111111111111111111111111111111',56,'0x'||repeat('a',130)
    );
    raise exception 'Consumed nonce replay unexpectedly succeeded';
  exception when sqlstate '23505' then
    null;
  end;
end $$;

-- Expired challenges must not be consumable.
insert into public.wallets(id,user_id,address,chain_id)
values ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','0x3333333333333333333333333333333333333333',56);
insert into public.wallet_verifications(wallet_id,user_id,wallet_address,chain_id,nonce,message,expires_at)
values ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','0x3333333333333333333333333333333333333333',56,repeat('c',64),'expired-challenge',now()-interval '1 minute');

do $$
begin
  begin
    perform public.w3m_consume_wallet_verification(
      repeat('c',64),'10000000-0000-4000-8000-000000000001',
      '0x3333333333333333333333333333333333333333',56,'0x'||repeat('c',130)
    );
    raise exception 'Expired nonce unexpectedly succeeded';
  exception when sqlstate '23505' then
    null;
  end;
end $$;


-- A missing account profile must roll back both nonce consumption and wallet verification.
insert into public.wallets(id,user_id,address,chain_id)
values ('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000002','0x4444444444444444444444444444444444444444',56);
insert into public.wallet_verifications(wallet_id,user_id,wallet_address,chain_id,nonce,message,expires_at)
values ('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000002','0x4444444444444444444444444444444444444444',56,repeat('d',64),'missing-profile-challenge',now()+interval '5 minutes');

set role service_role;
do $$
begin
  begin
    perform public.w3m_consume_wallet_verification(
      repeat('d',64),'10000000-0000-4000-8000-000000000002',
      '0x4444444444444444444444444444444444444444',56,'0x'||repeat('d',130)
    );
    raise exception 'Wallet verification without an account profile unexpectedly succeeded';
  exception when sqlstate '23503' then
    null;
  end;
end $$;
reset role;

do $$
begin
  if (select status from public.wallet_verifications where nonce=repeat('d',64)) <> 'pending' then
    raise exception 'Failed profile sync must roll back nonce consumption';
  end if;
  if (select is_verified from public.wallets where id='20000000-0000-4000-8000-000000000004') then
    raise exception 'Failed profile sync must roll back wallet verification';
  end if;
end $$;


-- Selecting primary must never reactivate a wallet after explicit disconnect.
set role service_role;
select public.w3m_set_primary_wallet(
  '10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001'
);
select public.w3m_disconnect_primary_wallet(
  '10000000-0000-4000-8000-000000000001'
);
reset role;

do $wallet_test$
begin
  if exists (
    select 1 from public.profiles
     where id='10000000-0000-4000-8000-000000000001'
       and (wallet_address is not null or wallet_verified or wallet_verified_at is not null)
  ) then
    raise exception 'Disconnect must clear the profile primary wallet fields';
  end if;
  if exists (
    select 1 from public.wallets
     where id='20000000-0000-4000-8000-000000000001'
       and (is_verified or verified_at is not null)
  ) then
    raise exception 'Disconnect must revoke the disconnected wallet verified state';
  end if;
  if not exists (
    select 1 from public.wallets
     where id='20000000-0000-4000-8000-000000000002'
       and is_verified and verified_at is not null
  ) then
    raise exception 'Disconnect must not revoke a different verified wallet';
  end if;
  if has_function_privilege('authenticated','public.w3m_disconnect_primary_wallet(uuid)','EXECUTE')
     or has_function_privilege('authenticated','public.w3m_set_primary_wallet(uuid,uuid)','EXECUTE') then
    raise exception 'Authenticated clients unexpectedly retain service-only wallet RPC access';
  end if;
end $wallet_test$;

-- The disconnected wallet cannot be selected as primary again without fresh verification.
set role service_role;
do $wallet_test$
begin
  begin
    perform public.w3m_set_primary_wallet(
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001'
    );
    raise exception 'Disconnected wallet unexpectedly became primary again';
  exception when sqlstate '23514' then
    null;
  end;
end $wallet_test$;
select public.w3m_set_primary_wallet(
  '10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000002'
);
reset role;

do $wallet_test$
begin
  if not exists (
    select 1 from public.profiles
     where id='10000000-0000-4000-8000-000000000001'
       and wallet_address='0x2222222222222222222222222222222222222222'
       and wallet_verified=true
  ) then
    raise exception 'A different actively verified wallet should remain selectable as primary';
  end if;
end $wallet_test$;

select 'Wallet verification nonce migration tests passed' as result;
