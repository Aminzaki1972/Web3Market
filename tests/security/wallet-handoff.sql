\set ON_ERROR_STOP on
BEGIN;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);

\ir ../../supabase/migrations/20261123140000_wallet_connection_handoff_v1.sql

INSERT INTO auth.users (id) VALUES ('22222222-2222-4222-8222-222222222222');

DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.wallet_connection_handoffs'::regclass) THEN
    RAISE EXCEPTION 'wallet handoff RLS is not enabled';
  END IF;
  IF has_table_privilege('anon','public.wallet_connection_handoffs','SELECT')
     OR has_table_privilege('authenticated','public.wallet_connection_handoffs','SELECT') THEN
    RAISE EXCEPTION 'public client roles must not read wallet handoff tickets';
  END IF;
  IF NOT has_table_privilege('service_role','public.wallet_connection_handoffs','SELECT')
     OR NOT has_table_privilege('service_role','public.wallet_connection_handoffs','UPDATE') THEN
    RAISE EXCEPTION 'service_role must manage wallet handoff tickets';
  END IF;
END $$;

SET ROLE service_role;
INSERT INTO public.wallet_connection_handoffs (
  id,user_id,role,purpose,ticket_hash,expires_at
) VALUES (
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  'buyer','buyer_wallet_ownership',repeat('a',64),now()+interval '2 minutes'
);

DO $$
DECLARE affected integer;
BEGIN
  UPDATE public.wallet_connection_handoffs
     SET redeemed_at=now(), capability_hash=repeat('b',64),
         capability_expires_at=now()+interval '5 minutes'
   WHERE id='11111111-1111-4111-8111-111111111111'
     AND redeemed_at IS NULL AND expires_at>now();
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'first ticket redemption should succeed'; END IF;

  UPDATE public.wallet_connection_handoffs
     SET redeemed_at=now(), capability_hash=repeat('c',64),
         capability_expires_at=now()+interval '5 minutes'
   WHERE id='11111111-1111-4111-8111-111111111111'
     AND redeemed_at IS NULL AND expires_at>now();
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'ticket replay must fail'; END IF;

  UPDATE public.wallet_connection_handoffs
     SET challenge_started_at=now()
   WHERE id='11111111-1111-4111-8111-111111111111'
     AND challenge_started_at IS NULL AND consumed_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'first challenge claim should succeed'; END IF;

  UPDATE public.wallet_connection_handoffs
     SET verification_nonce_hash=repeat('d',64)
   WHERE id='11111111-1111-4111-8111-111111111111'
     AND verification_nonce_hash IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'handoff must bind exactly one verification nonce hash'; END IF;

  BEGIN
    UPDATE public.wallet_connection_handoffs
       SET verification_nonce_hash='not-a-sha256-hash'
     WHERE id='11111111-1111-4111-8111-111111111111';
    RAISE EXCEPTION 'malformed verification nonce hash should be rejected';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  UPDATE public.wallet_connection_handoffs
     SET challenge_started_at=now()
   WHERE id='11111111-1111-4111-8111-111111111111'
     AND challenge_started_at IS NULL AND consumed_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'challenge capability must be single-use'; END IF;

  UPDATE public.wallet_connection_handoffs
     SET consumed_at=now()
   WHERE id='11111111-1111-4111-8111-111111111111'
     AND consumed_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'first capability consume should succeed'; END IF;

  UPDATE public.wallet_connection_handoffs
     SET consumed_at=now()
   WHERE id='11111111-1111-4111-8111-111111111111'
     AND consumed_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'capability replay must fail'; END IF;
END $$;

RESET ROLE;
ROLLBACK;
