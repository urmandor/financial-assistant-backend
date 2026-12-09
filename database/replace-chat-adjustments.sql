-- Apply after migrate-multi-user.sql and fix-authenticated-grants.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.replace_chat_adjustments(p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  owner_id uuid := auth.uid();
  inserted_count integer;
  current_rows jsonb;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Expected an adjustment array' USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'Expected 1 to 25 adjustments' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_populate_recordset(NULL::public.adjustments, p_rows) AS requested
    GROUP BY requested.assumption_key, requested.mode, requested.start_month
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Multiple adjustments target the same row' USING ERRCODE = '22023';
  END IF;

  -- Serialize replacements for the same user, including when a target has no row yet.
  PERFORM pg_advisory_xact_lock(hashtextextended('chat-adjustments:' || owner_id::text, 0));

  DELETE FROM public.adjustments AS existing
  USING jsonb_populate_recordset(NULL::public.adjustments, p_rows) AS requested
  WHERE existing.user_id = owner_id
    AND existing.assumption_key = requested.assumption_key
    AND existing.mode = requested.mode
    AND existing.start_month = requested.start_month;

  INSERT INTO public.adjustments (user_id, assumption_key, mode, value, start_month, end_month, reason)
  SELECT owner_id, requested.assumption_key, requested.mode, requested.value,
         requested.start_month, requested.end_month, requested.reason
  FROM jsonb_populate_recordset(NULL::public.adjustments, p_rows) AS requested;

  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  IF inserted_count <> jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'Adjustment replacement was incomplete';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'assumption_key', saved.assumption_key,
    'mode', saved.mode,
    'value', saved.value,
    'start_month', saved.start_month,
    'end_month', saved.end_month
  ) ORDER BY saved.start_month, saved.mode), '[]'::jsonb)
  INTO current_rows
  FROM public.adjustments AS saved
  WHERE saved.user_id = owner_id
    AND EXISTS (
      SELECT 1
      FROM jsonb_populate_recordset(NULL::public.adjustments, p_rows) AS requested
      WHERE requested.assumption_key = saved.assumption_key
    );

  RETURN current_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_chat_adjustments(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_chat_adjustments(jsonb) TO authenticated;

COMMIT;