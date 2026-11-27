-- W3M Mutual NDA gate security/schema regression checks.
-- Runs only against the disposable PostgreSQL service in GitHub Actions.
-- This test does not connect to or mutate any hosted Supabase project.

DO $$
DECLARE
  v_enabled boolean;
  v_policy_count integer;
  v_function_count integer;
BEGIN
  SELECT c.relrowsecurity INTO v_enabled
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'w3m_nda_offer_acceptances';
  IF v_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS must be enabled on w3m_nda_offer_acceptances';
  END IF;

  SELECT c.relrowsecurity INTO v_enabled
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'w3m_nda_signatures';
  IF v_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS must be enabled on w3m_nda_signatures';
  END IF;

  IF has_table_privilege('anon', 'public.w3m_nda_offer_acceptances', 'SELECT')
     OR has_table_privilege('authenticated', 'public.w3m_nda_offer_acceptances', 'SELECT')
     OR has_table_privilege('anon', 'public.w3m_nda_signatures', 'SELECT')
     OR has_table_privilege('authenticated', 'public.w3m_nda_signatures', 'SELECT') THEN
    RAISE EXCEPTION 'Browser roles must not read raw NDA evidence tables';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.w3m_nda_offer_acceptances', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.w3m_nda_signatures', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.w3m_nda_signatures', 'INSERT') THEN
    RAISE EXCEPTION 'Service role is missing required NDA evidence access';
  END IF;

  IF has_function_privilege('anon',
       'public.w3m_nda_record_signature(uuid,uuid,text,text,text,text,text,text,text,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.w3m_nda_record_signature(uuid,uuid,text,text,text,text,text,text,text,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.w3m_nda_record_signature(uuid,uuid,text,text,text,text,text,text,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'NDA signature RPC must be executable only by service_role';
  END IF;

  IF has_function_privilege('anon',
       'public.w3m_nda_accept_offer(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.w3m_nda_accept_offer(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.w3m_nda_accept_offer(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'NDA offer acceptance RPC must be executable only by service_role';
  END IF;

  SELECT count(*) INTO v_policy_count
  FROM pg_policies
  WHERE schemaname = 'public'
    AND (
      (tablename = 'deals' AND policyname = 'deals_nda_select_gate' AND permissive = 'RESTRICTIVE')
      OR (tablename = 'deal_messages' AND policyname = 'deal_messages_select_authenticated')
      OR (tablename = 'deal_assets' AND policyname = 'deal_assets_participants_select')
    );
  IF v_policy_count <> 3 THEN
    RAISE EXCEPTION 'Expected restrictive Deal Room NDA policies are missing; found %', v_policy_count;
  END IF;

  SELECT count(*) INTO v_function_count
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('w3m_nda_is_unlocked', 'w3m_nda_record_signature', 'w3m_nda_accept_offer')
    AND p.prosecdef;
  IF v_function_count <> 3 THEN
    RAISE EXCEPTION 'Expected three SECURITY DEFINER NDA functions; found %', v_function_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'w3m_nda_signatures'
      AND t.tgname = 'w3m_nda_signature_immutable'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'NDA signature immutability trigger is missing';
  END IF;
END;
$$;
