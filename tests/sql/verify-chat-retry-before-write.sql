BEGIN;
SELECT set_config('test.retry_user', gen_random_uuid()::text, true);
INSERT INTO auth.users (id, email)
SELECT id, 'retry-' || id || '@example.invalid'
FROM (VALUES (current_setting('test.retry_user')::uuid)) AS test(id);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('test.retry_user'), true);

DO $$
DECLARE
  request_id uuid := gen_random_uuid();
  worker_id uuid := gen_random_uuid();
  retry_id uuid := gen_random_uuid();
  fingerprint text := repeat('a', 64);
  state jsonb;
BEGIN
  state := public.begin_chat_request(request_id, fingerprint, worker_id);
  IF state->>'status' IS DISTINCT FROM 'started' THEN
    RAISE EXCEPTION 'Initial claim failed';
  END IF;
  IF public.release_chat_request(request_id, retry_id) THEN
    RAISE EXCEPTION 'A different execution could release the claim';
  END IF;
  IF NOT public.release_chat_request(request_id, worker_id) THEN
    RAISE EXCEPTION 'Safe request was not released';
  END IF;
  BEGIN
    PERFORM public.begin_chat_request(request_id, repeat('b', 64), retry_id);
    RAISE EXCEPTION 'Released key accepted a different request';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN
    NULL;
  END;
  state := public.begin_chat_request(request_id, fingerprint, retry_id);
  IF state->>'status' IS DISTINCT FROM 'started' THEN
    RAISE EXCEPTION 'Same request could not claim the released key';
  END IF;
  IF NOT public.mark_chat_request_write(request_id, retry_id) THEN
    RAISE EXCEPTION 'Could not mark write dispatch';
  END IF;
  IF public.release_chat_request(request_id, retry_id) THEN
    RAISE EXCEPTION 'A request with a possible write was released';
  END IF;
  state := public.begin_chat_request(request_id, fingerprint, worker_id);
  IF state->>'status' IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'A pending write was restarted';
  END IF;
  IF NOT public.finish_chat_request(request_id, retry_id, 'Saved reply') THEN
    RAISE EXCEPTION 'Could not finish the retry';
  END IF;
  state := public.begin_chat_request(request_id, fingerprint, worker_id);
  IF state IS DISTINCT FROM '{"status":"completed","reply":"Saved reply"}'::jsonb THEN
    RAISE EXCEPTION 'Finished reply could not be replayed';
  END IF;
END;
$$;
ROLLBACK;
SELECT 'Passed: safe release, protected writes, and replay' AS result;