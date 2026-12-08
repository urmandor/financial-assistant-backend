-- Run after 20261208001000_retry_chat_adjustment_requests.sql in the SQL Editor.
BEGIN;

SELECT set_config('test.request_owner', gen_random_uuid()::text, true);
SELECT set_config('test.request_other', gen_random_uuid()::text, true);

INSERT INTO auth.users (id, email)
SELECT owner_id, 'request-' || owner_id || '@example.invalid'
FROM (VALUES
  (current_setting('test.request_owner')::uuid),
  (current_setting('test.request_other')::uuid)
) AS users(owner_id);

INSERT INTO public.assumptions (user_id, key, label, value)
VALUES (current_setting('test.request_owner')::uuid, 'request-check', 'Chat request replay check', 10);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('test.request_owner'), true);

DO $$
DECLARE
  request_id uuid := gen_random_uuid();
  fingerprint text := repeat('a', 64);
  original jsonb := '[{"assumption_key":"request-check","mode":"override","value":20,"start_month":"2027-01-01","end_month":"2027-01-01"}]';
  later jsonb := '[{"assumption_key":"request-check","mode":"override","value":30,"start_month":"2027-01-01","end_month":"2027-01-01"}]';
  receipt jsonb;
BEGIN
  IF public.get_chat_adjustment_request(request_id, fingerprint) IS NOT NULL THEN
    RAISE EXCEPTION 'A new request unexpectedly has a receipt';
  END IF;

  receipt := public.execute_chat_adjustment_request(request_id, fingerprint, original);
  IF (receipt->0->>'value')::numeric IS DISTINCT FROM 20
    OR public.get_chat_adjustment_request(request_id, fingerprint) IS DISTINCT FROM receipt THEN
    RAISE EXCEPTION 'The original receipt could not be recovered';
  END IF;

  PERFORM public.execute_chat_adjustment_request(gen_random_uuid(), repeat('b', 64), later);
  IF public.execute_chat_adjustment_request(request_id, fingerprint, later) IS DISTINCT FROM receipt
    OR NOT EXISTS (SELECT 1 FROM public.adjustments WHERE assumption_key = 'request-check' AND value = 30) THEN
    RAISE EXCEPTION 'Retry failed to return the original receipt or overwrote a later adjustment';
  END IF;

  BEGIN
    PERFORM public.execute_chat_adjustment_request(request_id, repeat('c', 64), later);
    RAISE EXCEPTION 'Expected a changed request to be rejected';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN
    NULL;
  END;

  PERFORM set_config('request.jwt.claim.sub', current_setting('test.request_other'), true);
  IF public.get_chat_adjustment_request(request_id, fingerprint) IS NOT NULL THEN
    RAISE EXCEPTION 'Another user could see the committed receipt';
  END IF;
END;
$$;

ROLLBACK;

SELECT 'Passed: keyed chat replay, conflict, and user isolation' AS result;