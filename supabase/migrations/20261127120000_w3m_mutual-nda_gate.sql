-- W3M Mutual NDA gate (independent of W3M Protocol V1).
-- Draft migration only. Do not apply to production until separately reviewed and approved.
-- NDA is signed after seller offer acceptance and before Deal Room access.

-- Existing deals remain accessible; the NDA requirement applies to new offers.
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS nda_required boolean NOT NULL DEFAULT true;
UPDATE public.deals SET nda_required = false;
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS offer_message text;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'deals_offer_message_length_check'
      AND conrelid = 'public.deals'::regclass
  ) THEN
    ALTER TABLE public.deals
      ADD CONSTRAINT deals_offer_message_length_check
      CHECK (offer_message IS NULL OR length(btrim(offer_message)) <= 2000) NOT VALID;
  END IF;
END;
$$;
ALTER TABLE public.deals VALIDATE CONSTRAINT deals_offer_message_length_check;

create table if not exists public.w3m_nda_offer_acceptances (
  deal_id uuid primary key references public.deals(id) on delete restrict,
  seller_id uuid not null references public.profiles(id) on delete restrict,
  agreement_date date not null default (timezone('utc', now()))::date,
  accepted_at timestamptz not null default clock_timestamp()
);

create table if not exists public.w3m_nda_signatures (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals(id) on delete restrict,
  party_id uuid not null references public.profiles(id) on delete restrict,
  party_role text not null check (party_role in ('buyer','seller')),
  signer_name text not null check (length(btrim(signer_name)) between 2 and 160),
  wallet_address text not null check (wallet_address ~ '^0x[0-9a-fA-F]{40}$'),
  signature text not null check (signature ~ '^0x[0-9a-fA-F]{130}$'),
  document_version text not null check (document_version = '1.0'),
  document_hash text not null check (document_hash = 'c81c2610ce6bf00bb4cce12515abdc07ec36afacc59e822f64592b03a1cb4cf1'),
  jurisdiction text not null check (length(btrim(jurisdiction)) between 2 and 160),
  signed_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (deal_id, party_role),
  unique (deal_id, party_id)
);

alter table public.w3m_nda_offer_acceptances enable row level security;
alter table public.w3m_nda_signatures enable row level security;
revoke all on public.w3m_nda_offer_acceptances, public.w3m_nda_signatures from public, anon, authenticated;
grant all on public.w3m_nda_offer_acceptances, public.w3m_nda_signatures to service_role;

create or replace function public.w3m_nda_reject_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'w3m_nda_evidence_is_immutable' using errcode = '55000';
end;
$$;

drop trigger if exists w3m_nda_offer_acceptance_immutable on public.w3m_nda_offer_acceptances;
create trigger w3m_nda_offer_acceptance_immutable
before update or delete on public.w3m_nda_offer_acceptances
for each row execute function public.w3m_nda_reject_mutation();

drop trigger if exists w3m_nda_signature_immutable on public.w3m_nda_signatures;
create trigger w3m_nda_signature_immutable
before update or delete on public.w3m_nda_signatures
for each row execute function public.w3m_nda_reject_mutation();

create or replace function public.w3m_nda_accept_offer(
  p_deal_id uuid,
  p_actor_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deal public.deals%rowtype;
  v_existing public.w3m_nda_offer_acceptances%rowtype;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'service_role_required' using errcode = '42501';
  end if;
  if p_deal_id is null or p_actor_id is null then
    raise exception 'invalid_nda_offer_acceptance_input' using errcode = '22023';
  end if;

  select * into v_deal from public.deals where id = p_deal_id for update;
  if not found then raise exception 'nda_offer_not_found' using errcode = 'P0002'; end if;
  if v_deal.nda_required is not true then
    raise exception 'nda_not_required_for_legacy_deal' using errcode = '23514';
  end if;
  if v_deal.seller_id is distinct from p_actor_id then
    raise exception 'only_the_seller_can_accept_this_offer' using errcode = '42501';
  end if;
  if v_deal.status not in ('pending','accepted') then
    raise exception 'offer_is_not_pending_acceptance' using errcode = '23514';
  end if;

  select * into v_existing from public.w3m_nda_offer_acceptances where deal_id = p_deal_id;
  if found then
    if v_existing.seller_id = p_actor_id then
      return jsonb_build_object('accepted',true,'agreement_date',v_existing.agreement_date,'idempotent_replay',true);
    end if;
    raise exception 'conflicting_nda_offer_acceptance' using errcode = '23505';
  end if;

  insert into public.w3m_nda_offer_acceptances(deal_id,seller_id)
  values (p_deal_id,p_actor_id)
  returning * into v_existing;

  return jsonb_build_object('accepted',true,'agreement_date',v_existing.agreement_date,'idempotent_replay',false);
end;
$$;

create or replace function public.w3m_nda_record_signature(
  p_deal_id uuid,
  p_actor_id uuid,
  p_party_role text,
  p_signer_name text,
  p_wallet_address text,
  p_signature text,
  p_document_version text,
  p_document_hash text,
  p_jurisdiction text,
  p_signed_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deal public.deals%rowtype;
  v_profile public.profiles%rowtype;
  v_existing public.w3m_nda_signatures%rowtype;
  v_acceptance public.w3m_nda_offer_acceptances%rowtype;
  v_count integer;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'service_role_required' using errcode = '42501';
  end if;
  if p_deal_id is null or p_actor_id is null
     or p_party_role not in ('buyer','seller')
     or p_signer_name is null or length(btrim(p_signer_name)) not between 2 and 160
     or p_wallet_address !~ '^0x[0-9a-fA-F]{40}$'
     or p_signature !~ '^0x[0-9a-fA-F]{130}$'
     or p_document_version is distinct from '1.0'
     or p_document_hash is distinct from 'c81c2610ce6bf00bb4cce12515abdc07ec36afacc59e822f64592b03a1cb4cf1'
     or p_jurisdiction is null or length(btrim(p_jurisdiction)) not between 2 and 160
     or p_signed_at is null then
    raise exception 'invalid_nda_signature_input' using errcode = '22023';
  end if;

  select * into v_deal from public.deals where id = p_deal_id for update;
  if not found then raise exception 'nda_deal_not_found' using errcode = 'P0002'; end if;
  if v_deal.nda_required is not true then
    raise exception 'nda_not_required_for_legacy_deal' using errcode = '23514';
  end if;
  if (p_party_role = 'buyer' and v_deal.buyer_id is distinct from p_actor_id)
     or (p_party_role = 'seller' and v_deal.seller_id is distinct from p_actor_id) then
    raise exception 'nda_signer_is_not_the_declared_party' using errcode = '42501';
  end if;
  if v_deal.status not in ('pending','accepted') then
    raise exception 'nda_signing_not_available_for_current_deal_state' using errcode = '23514';
  end if;

  select * into v_acceptance from public.w3m_nda_offer_acceptances
   where deal_id = p_deal_id and seller_id = v_deal.seller_id for share;
  if not found then raise exception 'seller_must_accept_offer_before_nda_signing' using errcode = '23514'; end if;

  select * into v_profile from public.profiles where id = p_actor_id;
  if not found or v_profile.wallet_verified is not true
     or lower(coalesce(v_profile.wallet_address,'')) <> lower(p_wallet_address) then
    raise exception 'nda_wallet_must_match_current_verified_profile_wallet' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.w3m_nda_signatures
    where deal_id = p_deal_id and jurisdiction <> btrim(p_jurisdiction)
  ) then
    raise exception 'nda_jurisdiction_must_match_both_signatures' using errcode = '23514';
  end if;

  select * into v_existing from public.w3m_nda_signatures
   where deal_id = p_deal_id and party_role = p_party_role for update;
  if found then
    if v_existing.party_id = p_actor_id
       and v_existing.signature = p_signature
       and v_existing.document_hash = p_document_hash
       and v_existing.jurisdiction = btrim(p_jurisdiction) then
      return jsonb_build_object('signed',true,'idempotent_replay',true);
    end if;
    raise exception 'conflicting_nda_signature_already_exists' using errcode = '23505';
  end if;

  insert into public.w3m_nda_signatures(
    deal_id,party_id,party_role,signer_name,wallet_address,signature,
    document_version,document_hash,jurisdiction,signed_at
  ) values (
    p_deal_id,p_actor_id,p_party_role,btrim(p_signer_name),lower(p_wallet_address),lower(p_signature),
    p_document_version,p_document_hash,btrim(p_jurisdiction),p_signed_at
  );

  select count(*) into v_count from public.w3m_nda_signatures where deal_id = p_deal_id;
  if v_count = 2 then
    update public.deals set status = 'accepted', updated_at = clock_timestamp()
     where id = p_deal_id and status in ('pending','accepted');
  end if;

  return jsonb_build_object('signed',true,'both_signed',v_count = 2,'deal_status',case when v_count = 2 then 'accepted' else 'pending' end);
end;
$$;

create or replace function public.w3m_nda_is_unlocked(p_deal_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.deals d
    where d.id = p_deal_id
      and (
        d.buyer_id = (select auth.uid())
        or d.seller_id = (select auth.uid())
        or public.is_admin()
      )
      and (
        d.nda_required is false
        or (
          exists (
            select 1 from public.w3m_nda_offer_acceptances a
            where a.deal_id = p_deal_id
          )
          and (
            select count(*) from public.w3m_nda_signatures s
            where s.deal_id = p_deal_id
          ) = 2
        )
      )
  );
$$;

-- Return only the pre-room offer summary to participants. Sensitive settlement
-- fields remain null until both parties have signed the NDA.
create or replace function public.w3m_nda_list_offer_previews(p_project_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_result jsonb;
begin
  if v_actor is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id,
    'project_id', d.project_id,
    'buyer_id', d.buyer_id,
    'seller_id', d.seller_id,
    'amount', d.amount,
    'currency', d.currency,
    'status', d.status,
    'created_at', d.created_at,
    'nda_unlocked', public.w3m_nda_is_unlocked(d.id),
    'platform_fee_amount', case when public.w3m_nda_is_unlocked(d.id) then d.platform_fee_amount else null end,
    'seller_net_amount', case when public.w3m_nda_is_unlocked(d.id) then d.seller_net_amount else null end,
    'payment_tx_hash', case when public.w3m_nda_is_unlocked(d.id) then d.payment_tx_hash else null end
  ) order by d.created_at desc), '[]'::jsonb)
  into v_result
  from public.deals d
  where (d.buyer_id = v_actor or d.seller_id = v_actor)
    and (p_project_id is null or d.project_id = p_project_id);

  return v_result;
end;
$$;

revoke all on function public.w3m_nda_accept_offer(uuid,uuid) from public, anon, authenticated;
revoke all on function public.w3m_nda_record_signature(uuid,uuid,text,text,text,text,text,text,text,timestamptz) from public, anon, authenticated;
revoke all on function public.w3m_nda_is_unlocked(uuid) from public, anon;
grant execute on function public.w3m_nda_accept_offer(uuid,uuid) to service_role;
grant execute on function public.w3m_nda_record_signature(uuid,uuid,text,text,text,text,text,text,text,timestamptz) to service_role;
grant execute on function public.w3m_nda_is_unlocked(uuid) to authenticated, service_role;
revoke all on function public.w3m_nda_list_offer_previews(uuid) from public, anon;
grant execute on function public.w3m_nda_list_offer_previews(uuid) to authenticated, service_role;
revoke all on function public.w3m_nda_reject_mutation() from public, anon, authenticated;

-- The deals row itself is hidden until the NDA is complete. Participants use
-- w3m_nda_list_offer_previews() for the limited pre-room offer summary.
drop policy if exists deals_nda_select_gate on public.deals;
create policy deals_nda_select_gate on public.deals
as restrictive for select to authenticated
using (nda_required is false or public.w3m_nda_is_unlocked(id));

-- A buyer cannot opt out of the NDA requirement when creating a new offer.
drop policy if exists deals_restrictive_buyer_insert_integrity on public.deals;
create policy deals_restrictive_buyer_insert_integrity on public.deals
as restrictive for insert to authenticated
with check (
  buyer_id = (select auth.uid())
  and buyer_id <> seller_id
  and amount > 0
  and platform_fee_percent = 7.5
  and multisig_required_signatures = 2
  and multisig_mode = '2-of-3'
  and payment_status = 'pending'
  and chain_id is null
  and safe_address is null
  and token_contract is null
  and token_symbol is null
  and expected_amount is null
  and payment_tx_hash is null
  and release_tx_hash is null
  and funded_at is null
  and completed_at is null
  and nda_required is true
  and (offer_message is null or length(btrim(offer_message)) <= 2000)
  and exists (
    select 1 from public.projects p
    where p.id = deals.project_id and p.owner_id = deals.seller_id
  )
);

drop policy if exists deal_messages_select_authenticated on public.deal_messages;
create policy deal_messages_select_authenticated on public.deal_messages
for select to authenticated
using (
  public.is_admin()
  or (
    public.is_deal_participant(deal_id)
    and public.w3m_nda_is_unlocked(deal_id)
  )
);

drop policy if exists deal_messages_insert_sender_participant on public.deal_messages;
create policy deal_messages_insert_sender_participant on public.deal_messages
for insert to authenticated
with check (
  sender_id = (select auth.uid())
  and public.is_deal_participant(deal_id)
  and public.w3m_nda_is_unlocked(deal_id)
);

create or replace function public.open_deal_dispute(p_deal_id uuid, p_reason text)
returns public.deal_disputes
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_deal public.deals%rowtype;
  v_dispute public.deal_disputes%rowtype;
begin
  if v_actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_deal_id is null or p_reason is null
     or length(btrim(p_reason)) < 10
     or length(btrim(p_reason)) > 5000 then
    raise exception 'Dispute reason must contain between 10 and 5000 characters'
      using errcode = '22023';
  end if;

  select * into v_deal
    from public.deals
   where id = p_deal_id
   for update;

  if not found or (v_deal.buyer_id <> v_actor_id and v_deal.seller_id <> v_actor_id) then
    raise exception 'Not a deal participant' using errcode = '42501';
  end if;

  if not public.w3m_nda_is_unlocked(p_deal_id) then
    raise exception 'Both parties must complete the mutual NDA before using Deal Room dispute actions'
      using errcode = '23514';
  end if;

  if v_deal.status = 'completed' or v_deal.dispute_status in ('resolved_buyer','resolved_seller','closed') then
    raise exception 'Completed or resolved deals cannot be disputed' using errcode = '23514';
  end if;

  insert into public.deal_disputes(deal_id, opened_by, reason, status)
  values (v_deal.id, v_actor_id, btrim(p_reason), 'open')
  returning * into v_dispute;

  update public.deals
     set status = 'disputed',
         dispute_status = 'open',
         disputed_at = now(),
         updated_at = now()
   where id = v_deal.id;

  insert into public.deal_audit_logs(deal_id, actor_id, action, old_status, new_status, metadata)
  values (v_deal.id, v_actor_id, 'dispute_opened', v_deal.status, 'disputed',
          jsonb_build_object('reason', btrim(p_reason), 'dispute_status', 'open'));

  return v_dispute;
end;
$$;

-- Apply the same pre-room gate to deal assets, evidence, events, terms and Safe metadata.
drop policy if exists deal_assets_participants_select on public.deal_assets;
create policy deal_assets_participants_select on public.deal_assets
for select to authenticated
using (
  public.is_admin()
  or (
    exists (select 1 from public.deals d
      where d.id = deal_assets.deal_id
        and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
    and public.w3m_nda_is_unlocked(deal_id)
  )
);

drop policy if exists deal_assets_participants_insert on public.deal_assets;
create policy deal_assets_participants_insert on public.deal_assets
for insert to authenticated
with check (
  exists (select 1 from public.deals d
    where d.id = deal_assets.deal_id
      and d.seller_id = (select auth.uid()))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_assets_participants_update on public.deal_assets;
create policy deal_assets_participants_update on public.deal_assets
for update to authenticated
using (
  exists (select 1 from public.deals d
    where d.id = deal_assets.deal_id
      and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
  and public.w3m_nda_is_unlocked(deal_id)
)
with check (
  exists (select 1 from public.deals d
    where d.id = deal_assets.deal_id
      and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_audit_logs_participant_read on public.deal_audit_logs;
create policy deal_audit_logs_participant_read on public.deal_audit_logs
for select to authenticated
using (
  public.is_admin()
  or (
    exists (select 1 from public.deals d
      where d.id = deal_audit_logs.deal_id
        and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
    and public.w3m_nda_is_unlocked(deal_id)
  )
);

drop policy if exists deal_disputes_insert_participant on public.deal_disputes;
create policy deal_disputes_insert_participant on public.deal_disputes
for insert to authenticated
with check (
  opened_by = (select auth.uid())
  and exists (select 1 from public.deals d
    where d.id = deal_disputes.deal_id
      and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_disputes_select on public.deal_disputes;
create policy deal_disputes_select on public.deal_disputes
for select to authenticated
using (
  public.is_admin()
  or (
    exists (select 1 from public.deals d
      where d.id = deal_disputes.deal_id
        and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
    and public.w3m_nda_is_unlocked(deal_id)
  )
);

drop policy if exists deal_events_insert_actor_participant on public.deal_events;
create policy deal_events_insert_actor_participant on public.deal_events
for insert to authenticated
with check (
  actor_id = (select auth.uid())
  and public.is_deal_participant(deal_id)
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_events_select_participant on public.deal_events;
create policy deal_events_select_participant on public.deal_events
for select to authenticated
using (public.is_deal_participant(deal_id) and public.w3m_nda_is_unlocked(deal_id));

drop policy if exists deal_signers_participants on public.deal_multisig_signers;
create policy deal_signers_participants on public.deal_multisig_signers
for select to authenticated
using (
  exists (select 1 from public.deals d
    where d.id = deal_multisig_signers.deal_id
      and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_tx_participants on public.deal_multisig_transactions;
create policy deal_tx_participants on public.deal_multisig_transactions
for select to authenticated
using (
  exists (select 1 from public.deals d
    where d.id = deal_multisig_transactions.deal_id
      and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_party_agreements_insert on public.deal_party_agreements;
create policy deal_party_agreements_insert on public.deal_party_agreements
for insert to authenticated
with check (
  party_id = (select auth.uid())
  and exists (select 1 from public.deals d
    where d.id = deal_party_agreements.deal_id
      and (
        (deal_party_agreements.party_role = 'buyer' and d.buyer_id = (select auth.uid()))
        or (deal_party_agreements.party_role = 'seller' and d.seller_id = (select auth.uid()))
      ))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_party_agreements_select_authenticated on public.deal_party_agreements;
create policy deal_party_agreements_select_authenticated on public.deal_party_agreements
for select to authenticated
using (
  public.is_admin()
  or (
    (party_id = (select auth.uid()) or exists (
      select 1 from public.deals d
      where d.id = deal_party_agreements.deal_id
        and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid()))
    ))
    and public.w3m_nda_is_unlocked(deal_id)
  )
);

drop policy if exists deal_party_agreements_update_owner on public.deal_party_agreements;
drop policy if exists deal_party_agreements_restrictive_owner_update on public.deal_party_agreements;
create policy deal_party_agreements_update_owner on public.deal_party_agreements
for update to authenticated
using (
  party_id = (select auth.uid())
  and party_role in ('buyer','seller')
  and exists (select 1 from public.deals d
    where d.id = deal_party_agreements.deal_id
      and (
        (deal_party_agreements.party_role = 'buyer' and d.buyer_id = (select auth.uid()))
        or (deal_party_agreements.party_role = 'seller' and d.seller_id = (select auth.uid()))
      ))
  and public.w3m_nda_is_unlocked(deal_id)
)
with check (
  party_id = (select auth.uid())
  and party_role in ('buyer','seller')
  and exists (select 1 from public.deals d
    where d.id = deal_party_agreements.deal_id
      and (
        (deal_party_agreements.party_role = 'buyer' and d.buyer_id = (select auth.uid()))
        or (deal_party_agreements.party_role = 'seller' and d.seller_id = (select auth.uid()))
      ))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_release_policies_participant_select on public.deal_release_policies;
create policy deal_release_policies_participant_select on public.deal_release_policies
for select to authenticated
using (
  exists (select 1 from public.deals d
    where d.id = deal_release_policies.deal_id
      and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
  and public.w3m_nda_is_unlocked(deal_id)
);

drop policy if exists deal_terms_participants on public.deal_terms;
create policy deal_terms_participants on public.deal_terms
for select to authenticated
using (
  exists (select 1 from public.deals d
    where d.id = deal_terms.deal_id
      and (d.buyer_id = (select auth.uid()) or d.seller_id = (select auth.uid())))
  and public.w3m_nda_is_unlocked(deal_id)
);
