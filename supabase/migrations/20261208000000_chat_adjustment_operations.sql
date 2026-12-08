CREATE SCHEMA IF NOT EXISTS chat_execution;
GRANT USAGE ON SCHEMA chat_execution TO authenticated;

CREATE TABLE chat_execution.adjustment_operations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  request_hash bytea NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id)
);

ALTER TABLE chat_execution.adjustment_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON chat_execution.adjustment_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON chat_execution.adjustment_operations TO authenticated;

CREATE POLICY adjustment_operations_read_own ON chat_execution.adjustment_operations
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

CREATE POLICY adjustment_operations_insert_own ON chat_execution.adjustment_operations
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));

CREATE FUNCTION public.execute_chat_adjustment_operation(p_operation_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  owner_id uuid := auth.uid();
  input_hash bytea;
  saved chat_execution.adjustment_operations%ROWTYPE;
  committed_result jsonb;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_operation_id IS NULL OR p_rows IS NULL THEN
    RAISE EXCEPTION 'Operation ID and adjustment rows are required' USING ERRCODE = '22023';
  END IF;

  input_hash := sha256(convert_to(p_rows::text, 'UTF8'));

  -- Use the replacement lock before looking up the outcome. Same-user retries
  -- see the committed result before any replacement can be repeated.
  PERFORM pg_advisory_xact_lock(hashtextextended('chat-adjustments:' || owner_id::text, 0));

  SELECT * INTO saved
  FROM chat_execution.adjustment_operations
  WHERE user_id = owner_id AND operation_id = p_operation_id;

  IF FOUND THEN
    IF saved.request_hash <> input_hash THEN
      RAISE EXCEPTION 'Operation ID already used with different adjustment rows' USING ERRCODE = '22023';
    END IF;
    RETURN saved.result;
  END IF;

  committed_result := public.replace_chat_adjustments(p_rows);

  INSERT INTO chat_execution.adjustment_operations (user_id, operation_id, request_hash, result)
  VALUES (owner_id, p_operation_id, input_hash, committed_result);

  RETURN committed_result;
END;
$$;

CREATE FUNCTION public.get_chat_adjustment_operation(p_operation_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT result FROM chat_execution.adjustment_operations
  WHERE user_id = (SELECT auth.uid()) AND operation_id = p_operation_id;
$$;

REVOKE ALL ON FUNCTION public.execute_chat_adjustment_operation(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_chat_adjustment_operation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_chat_adjustment_operation(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_chat_adjustment_operation(uuid) TO authenticated;