-- W3M wallet-test preview: create a least-privilege profile row at Auth signup.
-- This migration is applied only to the isolated wallet test project.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_role text;
begin
  requested_role := lower(coalesce(new.raw_user_meta_data ->> 'role', 'buyer'));

  -- Public signup may choose only ordinary marketplace roles.
  -- Elevated roles such as admin can never be assigned through signup metadata.
  if requested_role not in ('buyer', 'seller') then
    requested_role := 'buyer';
  end if;

  insert into public.profiles (id, role)
  values (new.id, requested_role)
  on conflict (id) do nothing;

  return new;
end;
$$;

revoke all on function private.handle_new_user_profile() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function private.handle_new_user_profile();

-- Backfill Auth users created before this trigger was installed.
insert into public.profiles (id, role)
select
  u.id,
  case
    when lower(coalesce(u.raw_user_meta_data ->> 'role', 'buyer')) in ('buyer', 'seller')
      then lower(coalesce(u.raw_user_meta_data ->> 'role', 'buyer'))
    else 'buyer'
  end
from auth.users as u
on conflict (id) do nothing;

-- The login page only needs to read the signed-in user's own role.
grant select on table public.profiles to authenticated;

drop policy if exists "profiles_select_own_role" on public.profiles;
create policy "profiles_select_own_role"
on public.profiles
for select
to authenticated
using ((select auth.uid()) = id);
