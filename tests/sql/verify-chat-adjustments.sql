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

  PERFORM set_config('request.jwt.claim.sub', current_setting('test.adjustment_other'), true);
  IF (SELECT count(*) FROM public.adjustments WHERE assumption_key = 'atomic-check') <> 1
    OR NOT EXISTS (SELECT 1 FROM public.adjustments WHERE assumption_key = 'atomic-check' AND value = 30) THEN
    RAISE EXCEPTION 'The other user''s adjustment changed or isolation failed';
  END IF;
END;
$$;

ROLLBACK;

SELECT 'Passed: rollback, replacement, and user isolation' AS result;