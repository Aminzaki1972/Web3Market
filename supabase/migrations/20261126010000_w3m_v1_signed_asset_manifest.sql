begin;

-- Dedicated mutable draft boundary. The signed copy is frozen inside
-- w3m_deal_terms_versions.canonical_terms.assetManifest.
create table if not exists public.w3m_deal_asset_manifest_drafts (
  deal_id uuid primary key references public.deals(id) on delete cascade,
  manifest jsonb not null,
  revision bigint not null default 1 check (revision > 0),
  created_by uuid not null references public.profiles(id),
  updated_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint w3m_deal_asset_manifest_drafts_manifest_object
    check (jsonb_typeof(manifest) = 'object')
);

alter table public.w3m_deal_asset_manifest_drafts enable row level security;
revoke all on table public.w3m_deal_asset_manifest_drafts from public, anon, authenticated, service_role;

create or replace function public.w3m_canonicalize_deal_asset_manifest(
  p_deal_id uuid,
  p_manifest jsonb
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $canonical$
declare
  v_deal public.deals%rowtype;
  v_count integer;
  v_mandatory_count integer;
  v_asset jsonb;
  v_asset_id text;
  v_provider text;
  v_provider_ref text;
  v_kind text;
  v_seller text;
  v_buyer text;
  v_ids text[] := array[]::text[];
  v_refs text[] := array[]::text[];
  v_assets jsonb;
begin
  if p_deal_id is null or p_manifest is null or jsonb_typeof(p_manifest) <> 'object' then
    raise exception 'Invalid W3M signed asset manifest envelope' using errcode = '22023';
  end if;
  if p_manifest->'schemaVersion' is distinct from '1'::jsonb
     or jsonb_typeof(p_manifest->'assets') is distinct from 'array' then
    raise exception 'Unsupported W3M signed asset manifest schema or assets array' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_manifest) as keys(key) where key not in ('schemaVersion','assets')) then
    raise exception 'Unsupported W3M signed asset manifest root field' using errcode = '22023';
  end if;
  select * into v_deal from public.deals d where d.id = p_deal_id;
  if not found or v_deal.buyer_id is null or v_deal.seller_id is null
     or v_deal.buyer_id = v_deal.seller_id then
    raise exception 'W3M deal parties are invalid' using errcode = '23514';
  end if;

  v_count := jsonb_array_length(p_manifest->'assets');
  if v_count < 1 or v_count > 100 then
    raise exception 'W3M asset manifest must contain between 1 and 100 assets' using errcode = '23514';
  end if;

  for v_asset in select value from jsonb_array_elements(p_manifest->'assets')
  loop
    if jsonb_typeof(v_asset) <> 'object' then
      raise exception 'W3M asset manifest entry must be an object' using errcode = '22023';
    end if;
    if exists (
         select 1 from jsonb_object_keys(v_asset) as keys(key)
         where key not in ('assetId','kind','provider','providerAssetRef','sellerIdentity','buyerIdentity','mandatory')
       )
       or (select count(*) from jsonb_object_keys(v_asset)) <> 7 then
      raise exception 'W3M asset manifest entry has missing or unsupported fields' using errcode = '22023';
    end if;

    v_asset_id := v_asset->>'assetId';
    v_kind := v_asset->>'kind';
    v_provider := v_asset->>'provider';
    v_provider_ref := v_asset->>'providerAssetRef';
    v_seller := v_asset->>'sellerIdentity';
    v_buyer := v_asset->>'buyerIdentity';

    if v_asset_id is null or length(v_asset_id) > 120 or v_asset_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
       or v_kind is null or v_kind not in ('GITHUB_REPOSITORY','DOMAIN','BLOCKCHAIN_WALLET','SMART_CONTRACT','HOSTING_ACCOUNT','CLOUD_RESOURCE','OTHER')
       or v_provider is null or v_provider not in ('github','nicenic','cloudflare','namecheap','godaddy','porkbun','aws','vercel','netlify','bnb-chain')
       or v_provider_ref is null or v_provider_ref = '' or length(v_provider_ref) > 512
       or v_provider_ref <> btrim(v_provider_ref)
       or v_provider_ref ~ '[[:space:]?#]'
       or v_provider_ref ~* '://[^/]*@'
       or v_provider_ref ~* '(access[_-]?token|api[_-]?key|secret|password)='
       or v_seller is distinct from v_deal.seller_id::text
       or v_buyer is distinct from v_deal.buyer_id::text
       or jsonb_typeof(v_asset->'mandatory') <> 'boolean' then
      raise exception 'W3M asset manifest entry failed validation' using errcode = '23514';
    end if;

    if v_asset_id = any(v_ids) then
      raise exception 'Duplicate W3M asset ID' using errcode = '23514';
    end if;
    if (v_provider || ':' || lower(v_provider_ref)) = any(v_refs) then
      raise exception 'Duplicate W3M provider asset reference' using errcode = '23514';
    end if;
    v_ids := array_append(v_ids, v_asset_id);
    v_refs := array_append(v_refs, v_provider || ':' || lower(v_provider_ref));
  end loop;

  select count(*) into v_mandatory_count
  from jsonb_array_elements(p_manifest->'assets') a
  where a->'mandatory' = 'true'::jsonb;
  if v_mandatory_count < 1 then
    raise exception 'W3M asset manifest requires at least one mandatory asset' using errcode = '23514';
  end if;

  select jsonb_agg(
    jsonb_build_object(
      'assetId', a->>'assetId',
      'kind', a->>'kind',
      'provider', a->>'provider',
      'providerAssetRef', a->>'providerAssetRef',
      'sellerIdentity', a->>'sellerIdentity',
      'buyerIdentity', a->>'buyerIdentity',
      'mandatory', (a->>'mandatory')::boolean
    ) order by (a->>'assetId') collate "C"
  ) into v_assets
  from jsonb_array_elements(p_manifest->'assets') a;

  return jsonb_build_object('schemaVersion', 1, 'assets', v_assets);
end;
$canonical$;

revoke all on function public.w3m_canonicalize_deal_asset_manifest(uuid,jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.w3m_set_deal_asset_manifest_draft(
  p_deal_id uuid,
  p_actor_id uuid,
  p_manifest jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $set_manifest$
declare
  v_deal public.deals%rowtype;
  v_project public.projects%rowtype;
  v_manifest jsonb;
  v_result public.w3m_deal_asset_manifest_drafts%rowtype;
begin
  if p_deal_id is null or p_actor_id is null then
    raise exception 'Deal and authenticated actor are required' using errcode = '22023';
  end if;
  -- Lock order is always deal first, then manifest draft, matching terms registration.
  select * into v_deal from public.deals d where d.id = p_deal_id for update;
  if not found then raise exception 'Deal not found' using errcode = 'P0002'; end if;
  select * into v_project from public.projects p where p.id = v_deal.project_id;
  if not found or v_deal.seller_id is distinct from p_actor_id or v_project.owner_id is distinct from p_actor_id then
    raise exception 'Only the current verified deal seller may edit the asset manifest' using errcode = '42501';
  end if;
  -- Freeze the draft as soon as a seller-release Safe transaction exists. This
  -- closes the edit-vs-sign/execute race; V1 has no in-place release-tx rewrite.
  if exists (
    select 1 from public.deal_multisig_transactions t
    where t.deal_id = p_deal_id and t.action = 'release_to_seller'
  ) then
    raise exception 'W3M asset manifest is frozen after Safe release preparation' using errcode = '55000';
  end if;

  v_manifest := public.w3m_canonicalize_deal_asset_manifest(p_deal_id, p_manifest);
  insert into public.w3m_deal_asset_manifest_drafts(
    deal_id, manifest, revision, created_by, updated_by, created_at, updated_at
  ) values (p_deal_id, v_manifest, 1, p_actor_id, p_actor_id, now(), now())
  on conflict (deal_id) do update
    set manifest = excluded.manifest,
        revision = public.w3m_deal_asset_manifest_drafts.revision + 1,
        updated_by = excluded.updated_by,
        updated_at = now()
  returning * into v_result;

  return jsonb_build_object(
    'deal_id', v_result.deal_id::text,
    'revision', v_result.revision,
    'manifest', v_result.manifest,
    'updated_at', v_result.updated_at
  );
end;
$set_manifest$;

revoke all on function public.w3m_set_deal_asset_manifest_draft(uuid,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.w3m_set_deal_asset_manifest_draft(uuid,uuid,jsonb) to service_role;

-- Rebuild canonical terms from locked deal rows and the current server-held
-- manifest draft. A missing draft is represented as null and is rejected by
-- the terms registration RPC below.
create or replace function public.w3m_current_deal_terms_json(p_deal_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $current$
  select jsonb_build_object(
    'protocol', 'W3M Protocol V1',
    'dealId', d.id::text,
    'projectId', d.project_id::text,
    'buyerId', d.buyer_id::text,
    'sellerId', d.seller_id::text,
    'amount', public.w3m_normalize_numeric_text(d.amount),
    'currency', upper(btrim(d.currency)),
    'expectedAmount', case when d.expected_amount is null then null
      else public.w3m_normalize_numeric_text(d.expected_amount) end,
    'chainId', 56,
    'safeAddress', lower(d.safe_address),
    'tokenContract', lower(d.token_contract),
    'agreementDocument', jsonb_build_object(
      'documentId', 'W3M-AGREEMENT',
      'version', '1.0',
      'locale', 'ar',
      'sha256', '721aaabcef891b8cdd43cdc34e1980f2166ce32282162d927da942ef8ec10531'
    ),
    'assetManifest', (
      select draft.manifest
      from public.w3m_deal_asset_manifest_drafts draft
      where draft.deal_id = d.id
    ),
    'releasePolicy', jsonb_build_object(
      'dealAmount', public.w3m_normalize_numeric_text(p.deal_amount),
      'feePercent', public.w3m_normalize_numeric_text(p.fee_percent),
      'feeAmount', public.w3m_normalize_numeric_text(p.fee_amount),
      'sellerNetAmount', public.w3m_normalize_numeric_text(p.seller_net_amount),
      'chainId', 56,
      'safeAddress', lower(p.safe_address),
      'tokenContract', lower(p.token_contract),
      'sellerWallet', lower(p.seller_wallet),
      'platformWallet', lower(p.platform_wallet),
      'safeNonce', p.safe_nonce::text,
      'status', p.status
    )
  )
  from public.deals d
  join public.deal_release_policies p on p.deal_id = d.id
  where d.id = p_deal_id;
$current$;

-- The signing snapshot now carries the same database-authoritative draft.
create or replace function public.w3m_read_deal_agreement_signing_snapshot(p_deal_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $read$
declare
  v_deal public.deals%rowtype;
  v_policy public.deal_release_policies%rowtype;
  v_project jsonb;
  v_buyer_profile jsonb;
  v_seller_profile jsonb;
  v_code_audit jsonb;
  v_asset_manifest jsonb;
begin
  if p_deal_id is null then raise exception 'Deal ID is required' using errcode = '22023'; end if;
  select * into v_deal from public.deals where id = p_deal_id;
  if not found then return null; end if;
  select * into v_policy from public.deal_release_policies where deal_id = p_deal_id;
  if not found then return null; end if;
  select jsonb_build_object('id',p.id::text,'owner_id',p.owner_id::text,'status',p.status)
    into v_project from public.projects p where p.id = v_deal.project_id;
  select jsonb_build_object('id',p.id::text,'wallet_address',p.wallet_address,
    'wallet_verified',p.wallet_verified,'wallet_verified_at',p.wallet_verified_at::text)
    into v_buyer_profile from public.profiles p where p.id = v_deal.buyer_id;
  select jsonb_build_object('id',p.id::text,'wallet_address',p.wallet_address,
    'wallet_verified',p.wallet_verified,'wallet_verified_at',p.wallet_verified_at::text)
    into v_seller_profile from public.profiles p where p.id = v_deal.seller_id;
  v_code_audit := public.w3m_current_deal_code_audit_json(v_deal.id);
  select draft.manifest into v_asset_manifest
    from public.w3m_deal_asset_manifest_drafts draft where draft.deal_id = v_deal.id;
  return jsonb_build_object(
    'deal',jsonb_build_object('id',v_deal.id::text,'project_id',v_deal.project_id::text,
      'buyer_id',v_deal.buyer_id::text,'seller_id',v_deal.seller_id::text,
      'amount',v_deal.amount::text,'currency',v_deal.currency,
      'expected_amount',v_deal.expected_amount::text,'chain_id',v_deal.chain_id::text,
      'safe_address',v_deal.safe_address,'token_contract',v_deal.token_contract,
      'updated_at',v_deal.updated_at::text),
    'policy',jsonb_build_object('deal_id',v_policy.deal_id::text,
      'deal_amount',v_policy.deal_amount::text,'fee_percent',v_policy.fee_percent::text,
      'fee_amount',v_policy.fee_amount::text,'seller_net_amount',v_policy.seller_net_amount::text,
      'chain_id',v_policy.chain_id::text,'safe_address',v_policy.safe_address,
      'token_contract',v_policy.token_contract,'seller_wallet',v_policy.seller_wallet,
      'platform_wallet',v_policy.platform_wallet,'safe_nonce',v_policy.safe_nonce::text,
      'status',v_policy.status,'updated_at',v_policy.updated_at::text),
    'project',v_project,'buyer_profile',v_buyer_profile,'seller_profile',v_seller_profile,
    'code_audit',v_code_audit,
    'asset_manifest',v_asset_manifest
  );
end;
$read$;

revoke all on function public.w3m_read_deal_agreement_signing_snapshot(uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_read_deal_agreement_signing_snapshot(uuid) to service_role;

-- Fail closed if a caller attempts to register terms before a manifest exists.
create or replace function public.w3m_register_deal_terms_version(
  p_deal_id uuid, p_terms_hash text, p_canonical_terms jsonb
)
returns jsonb language plpgsql security definer set search_path = ''
as $register$
declare
  v_deal public.deals%rowtype;
  v_policy public.deal_release_policies%rowtype;
  v_project public.projects%rowtype;
  v_buyer public.profiles%rowtype;
  v_seller public.profiles%rowtype;
  v_current_terms jsonb;
  v_latest public.w3m_deal_terms_versions%rowtype;
  v_version public.w3m_deal_terms_versions%rowtype;
  v_next_version bigint;
  v_manifest public.w3m_deal_asset_manifest_drafts%rowtype;
begin
  if p_deal_id is null or p_terms_hash is null or length(p_terms_hash) <> 64
     or p_terms_hash !~ '^[0-9a-f]+$' or p_canonical_terms is null
     or jsonb_typeof(p_canonical_terms) <> 'object' then
    raise exception 'Invalid deal terms registration request' using errcode = '22023';
  end if;
  select * into v_deal from public.deals where id = p_deal_id for update;
  if not found then raise exception 'Deal not found' using errcode = 'P0002'; end if;
  select * into v_policy from public.deal_release_policies where deal_id = p_deal_id for update;
  if not found then raise exception 'Locked release policy not found' using errcode = 'P0002'; end if;
  select * into v_manifest from public.w3m_deal_asset_manifest_drafts where deal_id = p_deal_id for update;
  if not found then
    raise exception 'A seller-defined signed asset manifest is required before agreement signing' using errcode = '23514';
  end if;
  select * into v_project from public.projects where id = v_deal.project_id;
  select * into v_buyer from public.profiles where id = v_deal.buyer_id;
  select * into v_seller from public.profiles where id = v_deal.seller_id;

  if v_deal.buyer_id = v_deal.seller_id or v_deal.chain_id <> 56 or v_policy.chain_id <> 56
     or lower(v_deal.safe_address) <> lower(v_policy.safe_address)
     or lower(v_deal.token_contract) <> lower(v_policy.token_contract)
     or v_policy.status not in ('locked','ready')
     or v_project.owner_id <> v_deal.seller_id
     or v_buyer.wallet_verified is distinct from true
     or v_seller.wallet_verified is distinct from true
     or v_buyer.wallet_address is null or v_seller.wallet_address is null
     or lower(v_buyer.wallet_address) = lower(v_seller.wallet_address)
     or v_buyer.wallet_verified_at is null or v_seller.wallet_verified_at is null
     or v_buyer.wallet_verified_at > now() or v_seller.wallet_verified_at > now()
     or lower(v_policy.seller_wallet) <> lower(v_seller.wallet_address) then
    raise exception 'Deal is not eligible for immutable agreement signing' using errcode = '23514';
  end if;

  v_current_terms := public.w3m_current_deal_terms_json(p_deal_id);
  if v_current_terms->'assetManifest' is null
     or v_current_terms->'assetManifest' = 'null'::jsonb
     or v_current_terms->'assetManifest' is distinct from v_manifest.manifest then
    raise exception 'Current signed asset manifest is missing or inconsistent' using errcode = '23514';
  end if;
  if v_current_terms->'codeAudit' is null or v_current_terms->'codeAudit' = 'null'::jsonb then
    raise exception 'A current complete Code Audit manifest is required before agreement signing' using errcode = '23514';
  end if;
  if p_canonical_terms is distinct from v_current_terms then
    raise exception 'Submitted canonical terms do not match current locked database terms' using errcode = '23514';
  end if;

  select * into v_latest from public.w3m_deal_terms_versions
   where deal_id = p_deal_id order by terms_version desc limit 1;
  if found and v_latest.terms_hash = p_terms_hash
     and v_latest.canonical_terms = v_current_terms then
    return jsonb_build_object('deal_id',p_deal_id,'terms_version',v_latest.terms_version,
      'terms_version_id',v_latest.id,'terms_hash',v_latest.terms_hash,'idempotent_replay',true);
  end if;

  v_next_version := coalesce(v_latest.terms_version,0) + 1;
  insert into public.w3m_deal_terms_versions(
    deal_id,terms_version,project_id,buyer_id,seller_id,chain_id,safe_address,terms_hash,canonical_terms
  ) values (
    p_deal_id,v_next_version,v_deal.project_id,v_deal.buyer_id,v_deal.seller_id,
    56,v_deal.safe_address,p_terms_hash,v_current_terms
  ) returning * into v_version;
  return jsonb_build_object('deal_id',p_deal_id,'terms_version',v_version.terms_version,
    'terms_version_id',v_version.id,'terms_hash',v_version.terms_hash,'idempotent_replay',false);
end;
$register$;

revoke all on function public.w3m_register_deal_terms_version(uuid,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.w3m_register_deal_terms_version(uuid,text,jsonb) to service_role;


-- A settlement-candidate PASS report must persist exactly one seller-control
-- and one buyer-control evidence row for every mandatory signed manifest asset.
create or replace function public.w3m_guard_report_signed_asset_manifest_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $asset_evidence$
declare
  v_deal_id uuid;
  v_terms public.w3m_deal_terms_versions%rowtype;
  v_asset jsonb;
  v_required_count integer := 0;
  v_ownership_count integer;
  v_transfer_count integer;
  v_actual_ownership integer;
  v_actual_transfer integer;
  v_seller_event_count integer;
  v_request_event_count integer;
  v_confirmed_event_count integer;
  v_buyer_event_count integer;
begin
  if new.status is distinct from new.report_payload->>'status' then
    raise exception 'W3M report status column and signed payload status must match'
      using errcode = '23514';
  end if;
  if new.status is distinct from 'PASS' then
    return new;
  end if;
  if new.deal_id is null or new.deal_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'W3M PASS report must reference a UUID deal for signed asset validation'
      using errcode = '23514';
  end if;
  v_deal_id := new.deal_id::uuid;
  select * into v_terms from public.w3m_deal_terms_versions t
    where t.deal_id = v_deal_id order by t.terms_version desc limit 1;
  -- A report without any terms version is left to the existing signed-terms
  -- guard. But a legacy terms version without a signed asset inventory must
  -- never authorize a new PASS report after this manifest gate is installed.
  if not found then
    return new;
  end if;
  if jsonb_typeof(v_terms.canonical_terms->'assetManifest'->'assets') is distinct from 'array' then
    raise exception 'W3M PASS report cannot use legacy deal terms without a signed asset manifest'
      using errcode = '23514';
  end if;

  for v_asset in
    select value from jsonb_array_elements(v_terms.canonical_terms->'assetManifest'->'assets')
    where value->'mandatory' = 'true'::jsonb
  loop
    v_required_count := v_required_count + 1;
    select count(*) into v_ownership_count
      from public.w3m_acquisition_evidence e
     where e.report_id = new.id
       and e.evidence_type = 'OWNERSHIP_CONTROL'
       and e.result = 'PASS' and e.mandatory is true
       and e.details->>'assetId' = v_asset->>'assetId'
       and e.details->>'provider' = v_asset->>'provider'
       and e.details->>'providerAssetRef' = v_asset->>'providerAssetRef'
       and e.details->>'sellerIdentity' = v_asset->>'sellerIdentity'
       and e.details->>'buyerIdentity' = v_asset->>'buyerIdentity'
       and e.details->>'sellerControlVerified' = 'true'
       and jsonb_typeof(e.details->'eventSequence') = 'array';
    select count(*) into v_transfer_count
      from public.w3m_acquisition_evidence e
     where e.report_id = new.id
       and e.evidence_type = 'ASSET_TRANSFER'
       and e.result = 'PASS' and e.mandatory is true
       and e.details->>'assetId' = v_asset->>'assetId'
       and e.details->>'provider' = v_asset->>'provider'
       and e.details->>'providerAssetRef' = v_asset->>'providerAssetRef'
       and e.details->>'sellerIdentity' = v_asset->>'sellerIdentity'
       and e.details->>'buyerIdentity' = v_asset->>'buyerIdentity'
       and e.details->>'buyerControlVerified' = 'true'
       and e.details->>'transferSequenceHash' = e.evidence_hash
       and jsonb_typeof(e.details->'eventSequence') = 'array';
    if v_ownership_count <> 1 or v_transfer_count <> 1 then
      raise exception 'W3M PASS report must contain exactly one verified seller and buyer evidence row for each mandatory signed asset'
        using errcode = '23514';
    end if;

    select count(*) into v_seller_event_count
      from public.w3m_acquisition_evidence e,
           jsonb_array_elements(e.details->'eventSequence') as seq(ev)
     where e.report_id = new.id and e.evidence_type = 'ASSET_TRANSFER'
       and e.details->>'assetId' = v_asset->>'assetId'
       and ev->>'eventType' = 'SELLER_CONTROL_VERIFIED'
       and ev->>'currentOwnerIdentity' = v_asset->>'sellerIdentity'
       and ev->>'sourceProvider' = v_asset->>'provider'
       and ev->>'proofHash' ~ '^[0-9a-f]{64}$';
    select count(*) into v_request_event_count
      from public.w3m_acquisition_evidence e,
           jsonb_array_elements(e.details->'eventSequence') as seq(ev)
     where e.report_id = new.id and e.evidence_type = 'ASSET_TRANSFER'
       and e.details->>'assetId' = v_asset->>'assetId'
       and ev->>'eventType' = 'TRANSFER_REQUESTED'
       and ev->>'fromIdentity' = v_asset->>'sellerIdentity'
       and ev->>'toIdentity' = v_asset->>'buyerIdentity';
    select count(*) into v_confirmed_event_count
      from public.w3m_acquisition_evidence e,
           jsonb_array_elements(e.details->'eventSequence') as seq(ev)
     where e.report_id = new.id and e.evidence_type = 'ASSET_TRANSFER'
       and e.details->>'assetId' = v_asset->>'assetId'
       and ev->>'eventType' = 'TRANSFER_CONFIRMED'
       and ev->>'fromIdentity' = v_asset->>'sellerIdentity'
       and ev->>'toIdentity' = v_asset->>'buyerIdentity';
    select count(*) into v_buyer_event_count
      from public.w3m_acquisition_evidence e,
           jsonb_array_elements(e.details->'eventSequence') as seq(ev)
     where e.report_id = new.id and e.evidence_type = 'ASSET_TRANSFER'
       and e.details->>'assetId' = v_asset->>'assetId'
       and ev->>'eventType' = 'BUYER_CONTROL_VERIFIED'
       and ev->>'currentOwnerIdentity' = v_asset->>'buyerIdentity'
       and ev->>'sourceProvider' = v_asset->>'provider'
       and ev->>'proofHash' ~ '^[0-9a-f]{64}$';
    if v_seller_event_count < 1 or v_request_event_count < 1
       or v_confirmed_event_count < 1 or v_buyer_event_count < 1 then
      raise exception 'W3M PASS report asset evidence lacks the full transfer and independent buyer-control event sequence'
        using errcode = '23514';
    end if;
  end loop;

  if v_required_count < 1 then
    raise exception 'W3M PASS report cannot use an empty mandatory signed asset manifest'
      using errcode = '23514';
  end if;
  select count(*) into v_actual_ownership
    from public.w3m_acquisition_evidence e
   where e.report_id = new.id and e.evidence_type = 'OWNERSHIP_CONTROL'
     and e.mandatory is true;
  select count(*) into v_actual_transfer
    from public.w3m_acquisition_evidence e
   where e.report_id = new.id and e.evidence_type = 'ASSET_TRANSFER'
     and e.mandatory is true;
  if v_actual_ownership <> v_required_count or v_actual_transfer <> v_required_count then
    raise exception 'W3M PASS report contains missing or unexpected mandatory asset evidence rows'
      using errcode = '23514';
  end if;
  return new;
end;
$asset_evidence$;

revoke all on function public.w3m_guard_report_signed_asset_manifest_evidence()
  from public, anon, authenticated, service_role;
drop trigger if exists w3m_report_signed_asset_manifest_evidence on public.w3m_acquisition_reports;
create constraint trigger w3m_report_signed_asset_manifest_evidence
after insert or update on public.w3m_acquisition_reports
deferrable initially deferred
for each row execute function public.w3m_guard_report_signed_asset_manifest_evidence();


-- The PREPARE/Deal Room gate must recompute terms against the same live draft
-- manifest used by the signing RPC. The immutable version remains the source
-- for report issuance and later Safe execution. Drop first because PostgreSQL
-- cannot change a table-returning function's OUT row shape with CREATE OR REPLACE.
drop function if exists public.w3m_read_dealroom_terms_snapshot(uuid);
create function public.w3m_read_dealroom_terms_snapshot(p_deal_id uuid)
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
  policy_status text,
  asset_manifest jsonb
)
language sql
stable
security definer
set search_path = ''
as $dealroom_snapshot$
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
    p.status,
    draft.manifest
  from public.deals d
  left join public.deal_release_policies p on p.deal_id = d.id
  left join public.projects project on project.id = d.project_id
  left join public.profiles buyer_profile on buyer_profile.id = d.buyer_id
  left join public.profiles seller_profile on seller_profile.id = d.seller_id
  left join public.w3m_deal_asset_manifest_drafts draft on draft.deal_id = d.id
  where d.id = p_deal_id;
$dealroom_snapshot$;

revoke all on function public.w3m_read_dealroom_terms_snapshot(uuid)
  from public, anon, authenticated;
grant execute on function public.w3m_read_dealroom_terms_snapshot(uuid) to service_role;

commit;
