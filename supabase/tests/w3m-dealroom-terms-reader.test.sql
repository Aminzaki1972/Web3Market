-- Contract test for the server-only exact-text Deal Room snapshot RPC.
do $$
declare
  v record;
  v_manifest_result jsonb;
  v_manifest jsonb := jsonb_build_object('schemaVersion',1,'assets',jsonb_build_array(jsonb_build_object(
    'assetId','repo-main','kind','GITHUB_REPOSITORY','provider','github',
    'providerAssetRef','https://github.com/example/project',
    'sellerIdentity','40000000-0000-0000-0000-000000000001',
    'buyerIdentity','30000000-0000-0000-0000-000000000001','mandatory',true
  )));
begin
  if not has_function_privilege('service_role',
      'public.w3m_read_dealroom_terms_snapshot(uuid)', 'EXECUTE')
     or has_function_privilege('anon',
      'public.w3m_read_dealroom_terms_snapshot(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated',
      'public.w3m_read_dealroom_terms_snapshot(uuid)', 'EXECUTE') then
    raise exception 'Deal Room snapshot RPC must be service-role-only';
  end if;

  insert into public.projects(id,owner_id,status,github_url) values ('10000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','active','https://github.com/example/project');
  insert into public.profiles(id,wallet_address,wallet_verified,wallet_verified_at)
  values
    ('30000000-0000-0000-0000-000000000001','0x5555555555555555555555555555555555555555',true,now()),
    ('40000000-0000-0000-0000-000000000001','0x4444444444444444444444444444444444444444',true,now());
  insert into public.deals(
    id, project_id, buyer_id, seller_id, amount, currency, expected_amount, status,
    payment_status, payment_tx_hash, delivery_status, buyer_approved_at,
    dispute_status, chain_id, safe_address, token_contract
  ) values (
    '20000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001',
    '30000000-0000-0000-0000-000000000001',
    '40000000-0000-0000-0000-000000000001',
    100.000000000000000001, 'USDT', 100.000000000000000001, 'funded',
    'confirmed', repeat('b', 64), 'accepted', now(), 'none', 56,
    '0x2222222222222222222222222222222222222222',
    '0x55d398326f99059ff775485246999027b3197955'
  );
  insert into public.deal_release_policies(
    id, deal_id, status, chain_id, safe_address, token_contract,
    deal_amount, fee_percent, fee_amount, seller_net_amount,
    seller_wallet, platform_wallet, safe_nonce
  ) values (
    '50000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    'locked', 56,
    '0x2222222222222222222222222222222222222222',
    '0x55d398326f99059ff775485246999027b3197955',
    100.000000000000000001, 7.5, 7.500000000000000000, 92.500000000000000001,
    '0x4444444444444444444444444444444444444444',
    '0x2B15cC63eE3b833F502C065767695Fa2B584f8c9', 7
  );

  if has_table_privilege('authenticated','public.w3m_deal_asset_manifest_drafts','SELECT')
     or has_table_privilege('service_role','public.w3m_deal_asset_manifest_drafts','SELECT')
     or has_table_privilege('authenticated','public.w3m_deal_asset_manifest_drafts','INSERT')
     or has_table_privilege('service_role','public.w3m_deal_asset_manifest_drafts','INSERT')
     or not has_function_privilege('service_role','public.w3m_set_deal_asset_manifest_draft(uuid,uuid,jsonb)','EXECUTE')
     or has_function_privilege('authenticated','public.w3m_set_deal_asset_manifest_draft(uuid,uuid,jsonb)','EXECUTE') then
    raise exception 'Asset manifest draft table/RPC privileges are not least-privilege';
  end if;
  v_manifest_result := public.w3m_set_deal_asset_manifest_draft(
    '20000000-0000-0000-0000-000000000001',
    '40000000-0000-0000-0000-000000000001',
    v_manifest
  );
  if (v_manifest_result->>'revision')::bigint <> 1 then
    raise exception 'Seller manifest draft was not created at revision one';
  end if;
  begin
    perform public.w3m_set_deal_asset_manifest_draft(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      v_manifest
    );
    raise exception 'Buyer was allowed to edit the seller asset manifest draft';
  exception when insufficient_privilege then null;
  end;

  select * into v
  from public.w3m_read_dealroom_terms_snapshot('20000000-0000-0000-0000-000000000001'::uuid);

  if v.deal_status <> 'funded'
     or v.deal_amount <> '100.000000000000000001'
     or v.policy_fee_amount <> '7.500000000000000000'
     or v.policy_seller_net_amount <> '92.500000000000000001'
     or v.deal_chain_id <> '56'
     or v.policy_safe_nonce <> '7'
     or v.buyer_wallet <> '0x5555555555555555555555555555555555555555'
     or v.seller_wallet <> '0x4444444444444444444444444444444444444444'
     or v.project_owner_id <> '40000000-0000-0000-0000-000000000001'
     or v.project_status <> 'active'
     or v.buyer_wallet_verified <> 'true'
     or v.seller_wallet_verified <> 'true'
     or v.buyer_wallet_verified_at is null
     or v.seller_wallet_verified_at is null
     or v.code_audit is not null
     or v.asset_manifest->>'schemaVersion' <> '1'
     or jsonb_array_length(v.asset_manifest->'assets') <> 1
     or v.asset_manifest->'assets'->0->>'assetId' <> 'repo-main' then
    raise exception 'Exact-text Deal Room snapshot did not preserve canonical values';
  end if;
end;
$$;
