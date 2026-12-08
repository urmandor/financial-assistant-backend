ALTER TABLE chat_execution.adjustment_operations
  ADD COLUMN chat_request_hash bytea;

CREATE FUNCTION public.get_chat_adjustment_request(p_operation_id uuid, p_request_hash text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  saved chat_execution.adjustment_operations%ROWTYPE;
BEGIN
  IF p_operation_id IS NULL OR p_request_hash IS NULL OR p_request_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid adjustment request identity' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO saved
  FROM chat_execution.adjustment_operations
  WHERE user_id = (SELECT auth.uid()) AND operation_id = p_operation_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF saved.chat_request_hash IS DISTINCT FROM decode(p_request_hash, 'hex') THEN
    RAISE EXCEPTION 'Idempotency key already used for a different request' USING ERRCODE = 'PT409';
  END IF;

  RETURN saved.result;
END;
$$;

CREATE FUNCTION public.execute_chat_adjustment_request(p_operation_id uuid, p_request_hash text, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  owner_id uuid := auth.uid();
  saved_result jsonb;
  current_rows jsonb;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('chat-adjustments:' || owner_id::text, 0));

  -- A simultaneous retry can propose different rows. The first committed
  -- receipt for the same HTTP request wins and no later proposal is executed.
  saved_result := public.get_chat_adjustment_request(p_operation_id, p_request_hash);
  IF saved_result IS NOT NULL THEN
    RETURN saved_result;
  END IF;

  current_rows := public.replace_chat_adjustments(p_rows);
  SELECT jsonb_agg(saved.payload ORDER BY saved.ordinal) INTO saved_result
  FROM jsonb_array_elements(current_rows) WITH ORDINALITY AS saved(payload, ordinal)
  WHERE EXISTS (
    SELECT 1
    FROM jsonb_populate_recordset(NULL::public.adjustments, p_rows) AS requested
    WHERE requested.assumption_key = saved.payload->>'assumption_key'
      AND requested.mode = saved.payload->>'mode'
      AND requested.start_month = (saved.payload->>'start_month')::date
  );

  IF saved_result IS NULL OR jsonb_array_length(saved_result) <> jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'Unable to confirm the applied adjustments';
  END IF;

  INSERT INTO chat_execution.adjustment_operations (user_id, operation_id, request_hash, chat_request_hash, result)
  VALUES (owner_id, p_operation_id, sha256(convert_to(p_rows::text, 'UTF8')), decode(p_request_hash, 'hex'), saved_result);

  RETURN saved_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_chat_adjustment_request(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.execute_chat_adjustment_request(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_chat_adjustment_request(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.execute_chat_adjustment_request(uuid, text, jsonb) TO authenticated;