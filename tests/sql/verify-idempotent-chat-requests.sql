-- Run after 20261208002000_idempotent_chat_requests.sql in the SQL Editor.
BEGIN;

SELECT set_config('test.chat_request_owner', gen_random_uuid()::text, true);
SELECT set_config('test.chat_request_other', gen_random_uuid()::text, true);

INSERT INTO auth.users (id, email)
SELECT owner_id, 'chat-claim-' || owner_id || '@example.invalid'
FROM (VALUES
  (current_setting('test.chat_request_owner')::uuid),
  (current_setting('test.chat_request_other')::uuid)
) AS users(owner_id);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('test.chat_request_owner'), true);

DO $$
DECLARE
  request_id uuid := gen_random_uuid();
  worker_id uuid := gen_random_uuid();
  retry_id uuid := gen_random_uuid();
  fingerprint text := repeat('a', 64);
  result jsonb;
BEGIN
  result := public.begin_chat_request(request_id, fingerprint, worker_id);
  IF result->>'status' IS DISTINCT FROM 'started' THEN
    RAISE EXCEPTION 'First request did not claim the key';
  END IF;
  result := public.begin_chat_request(request_id, fingerprint, retry_id);
  IF result->>'status' IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'A second request could claim the same key';
  END IF;
  IF public.finish_chat_request(request_id, retry_id, 'Wrong worker') THEN
    RAISE EXCEPTION 'The retry could finish the original request';
  END IF;
  IF NOT public.finish_chat_request(request_id, worker_id, 'Original reply') THEN
    RAISE EXCEPTION 'The original worker could not save the reply';
  END IF;
  IF public.finish_chat_request(request_id, worker_id, 'Overwritten reply') THEN
    RAISE EXCEPTION 'A completed reply could be overwritten';
  END IF;
  result := public.begin_chat_request(request_id, fingerprint, retry_id);
  IF result IS DISTINCT FROM '{"status":"completed","reply":"Original reply"}'::jsonb THEN
    RAISE EXCEPTION 'Completed reply could not be replayed';
  END IF;
  BEGIN
    PERFORM public.begin_chat_request(request_id, repeat('b', 64), retry_id);
    RAISE EXCEPTION 'Changed request should be rejected';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN
    NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub', current_setting('test.chat_request_other'), true);
  result := public.begin_chat_request(request_id, fingerprint, retry_id);
  IF result->>'status' IS DISTINCT FROM 'started' THEN
    RAISE EXCEPTION 'The original request leaked across users';
  END IF;
END;
$$;

ROLLBACK;

SELECT 'Passed: chat request claiming, reply replay, conflict, and user isolation' AS result;