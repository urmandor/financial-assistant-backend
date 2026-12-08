-- Run the entire script in the Supabase SQL Editor using the postgres role.
BEGIN;

SELECT set_config('test.adjustment_owner', gen_random_uuid()::text, true);
SELECT set_config('test.adjustment_other', gen_random_uuid()::text, true);

INSERT INTO auth.users (id, email)
SELECT owner_id, 'atomic-' || owner_id || '@example.invalid'
FROM (VALUES
  (current_setting('test.adjustment_owner')::uuid),
  (current_setting('test.adjustment_other')::uuid)
) AS users(owner_id);

INSERT INTO public.assumptions (user_id, key, label, value)
SELECT id, 'atomic-check', 'Atomic rollback check', 100
FROM auth.users
WHERE id IN (current_setting('test.adjustment_owner')::uuid, current_setting('test.adjustment_other')::uuid);

INSERT INTO public.adjustments (user_id, assumption_key, mode, value, start_month, end_month)
VALUES
  (current_setting('test.adjustment_owner')::uuid, 'atomic-check', 'delta', 10, '2026-12-01', '2026-12-01'),
  (current_setting('test.adjustment_other')::uuid, 'atomic-check', 'delta', 30, '2026-12-01', '2026-12-01');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('test.adjustment_owner'), true);

DO $$
DECLARE
  saved jsonb;
  operation_id uuid := gen_random_uuid();
  failed_operation_id uuid := gen_random_uuid();
  adjustment_rows jsonb := '[
    {"assumption_key":"atomic-check","mode":"delta","value":25,"start_month":"2026-12-01","end_month":"2026-12-01"}
  ]';
BEGIN
  BEGIN
    PERFORM public.replace_chat_adjustments('[
      {"assumption_key":"atomic-check","mode":"delta","value":20,"start_month":"2026-12-01","end_month":"2026-12-01"},
      {"assumption_key":"atomic-check","mode":"invalid-mode","value":40,"start_month":"2027-01-01","end_month":"2027-01-01"}
    ]');
    RAISE EXCEPTION 'Expected a check constraint failure';
  EXCEPTION
    WHEN check_violation THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.adjustments
        WHERE assumption_key = 'atomic-check' AND start_month = '2026-12-01' AND value = 10
      ) OR EXISTS (
        SELECT 1 FROM public.adjustments
        WHERE assumption_key = 'atomic-check' AND start_month = '2027-01-01'
      ) THEN
        RAISE EXCEPTION 'Failed batch changed the stored adjustments';
      END IF;
  END;

  saved := public.replace_chat_adjustments('[
    {"assumption_key":"atomic-check","mode":"delta","value":20,"start_month":"2026-12-01","end_month":"2026-12-01"}
  ]');
  IF jsonb_array_length(saved) IS DISTINCT FROM 1 OR (saved->0->>'value')::numeric IS DISTINCT FROM 20 THEN
    RAISE EXCEPTION 'Successful replacement returned incorrect adjustments';
  END IF;

  IF public.get_chat_adjustment_operation(operation_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown operation should have no result';
  END IF;

  saved := public.execute_chat_adjustment_operation(operation_id, adjustment_rows);
  IF (saved->0->>'value')::numeric IS DISTINCT FROM 25 THEN
    RAISE EXCEPTION 'First execution returned the wrong value';
  END IF;
  IF public.get_chat_adjustment_operation(operation_id) IS DISTINCT FROM saved THEN
    RAISE EXCEPTION 'Committed outcome could not be recovered independently';
  END IF;

  -- A later adjustment proves a replay does not write the earlier value again.
  PERFORM public.replace_chat_adjustments('[
    {"assumption_key":"atomic-check","mode":"delta","value":27,"start_month":"2026-12-01","end_month":"2026-12-01"}
  ]');
  IF public.execute_chat_adjustment_operation(operation_id, adjustment_rows) IS DISTINCT FROM saved
    OR NOT EXISTS (SELECT 1 FROM public.adjustments WHERE assumption_key = 'atomic-check' AND value = 27) THEN
    RAISE EXCEPTION 'Replay changed the new value or failed to return the original outcome';
  END IF;

  BEGIN
    PERFORM public.execute_chat_adjustment_operation(operation_id, '[]');
    RAISE EXCEPTION 'Expected reuse with different arguments to fail';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  BEGIN
    PERFORM public.execute_chat_adjustment_operation(failed_operation_id, '[
      {"assumption_key":"atomic-check","mode":"delta","value":29,"start_month":"2026-12-01","end_month":"2026-12-01"},
      {"assumption_key":"atomic-check","mode":"invalid-mode","start_month":"2027-01-01","end_month":"2027-01-01"}
    ]');
    RAISE EXCEPTION 'Expected adjustment batch to fail';
  EXCEPTION WHEN check_violation THEN
    IF public.get_chat_adjustment_operation(failed_operation_id) IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM public.adjustments WHERE assumption_key = 'atomic-check' AND value = 27) THEN
      RAISE EXCEPTION 'A failed operation persisted an outcome or changed the adjustment';
    END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub', current_setting('test.adjustment_other'), true);
  IF public.get_chat_adjustment_operation(operation_id) IS NOT NULL THEN
    RAISE EXCEPTION 'The other user could read the operation outcome';
  END IF;
  IF (SELECT count(*) FROM public.adjustments WHERE assumption_key = 'atomic-check') <> 1
    OR NOT EXISTS (SELECT 1 FROM public.adjustments WHERE assumption_key = 'atomic-check' AND value = 30) THEN
    RAISE EXCEPTION 'The other user''s adjustment changed or isolation failed';
  END IF;
END;
$$;

ROLLBACK;

SELECT 'Passed: atomic replacement, durable replay, rollback, and user isolation' AS result;