ALTER TABLE chat_execution.chat_requests
  ALTER COLUMN execution_id DROP NOT NULL,
  ADD COLUMN write_started boolean NOT NULL DEFAULT true;

ALTER TABLE chat_execution.chat_requests ALTER COLUMN write_started SET DEFAULT false;

GRANT UPDATE (execution_id, write_started) ON chat_execution.chat_requests TO authenticated;
ALTER POLICY chat_requests_finish_own ON chat_execution.chat_requests
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE FUNCTION public.mark_chat_request_write(p_request_id uuid, p_execution_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  UPDATE chat_execution.chat_requests
  SET write_started = true
  WHERE user_id = (SELECT auth.uid()) AND request_id = p_request_id
    AND execution_id = p_execution_id AND reply IS NULL;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.release_chat_request(p_request_id uuid, p_execution_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  UPDATE chat_execution.chat_requests
  SET execution_id = NULL
  WHERE user_id = (SELECT auth.uid()) AND request_id = p_request_id
    AND execution_id = p_execution_id AND reply IS NULL AND NOT write_started;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_chat_request_write(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.release_chat_request(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_chat_request_write(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_chat_request(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.begin_chat_request(p_request_id uuid, p_request_hash text, p_execution_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  owner_id uuid := auth.uid();
  fingerprint bytea;
  saved chat_execution.chat_requests%ROWTYPE;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_execution_id IS NULL OR p_request_hash IS NULL OR p_request_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid chat request identity' USING ERRCODE = '22023';
  END IF;
  fingerprint := decode(p_request_hash, 'hex');

  INSERT INTO chat_execution.chat_requests (user_id, request_id, request_hash, execution_id)
  VALUES (owner_id, p_request_id, fingerprint, p_execution_id)
  ON CONFLICT (user_id, request_id) DO UPDATE SET execution_id = EXCLUDED.execution_id
  WHERE chat_requests.execution_id IS NULL AND chat_requests.reply IS NULL
    AND NOT chat_requests.write_started AND chat_requests.request_hash = EXCLUDED.request_hash;

  IF FOUND THEN
    -- An adjustment may have committed before request-wide claims were introduced.
    IF EXISTS (
      SELECT 1 FROM chat_execution.adjustment_operations
      WHERE user_id = owner_id AND operation_id = p_request_id AND chat_request_hash IS NOT NULL
    ) THEN
      PERFORM public.get_chat_adjustment_request(p_request_id, p_request_hash);
      RETURN jsonb_build_object('status', 'pending');
    END IF;
    RETURN jsonb_build_object('status', 'started');
  END IF;

  SELECT * INTO STRICT saved FROM chat_execution.chat_requests
  WHERE user_id = owner_id AND request_id = p_request_id;
  IF saved.request_hash <> fingerprint THEN
    RAISE EXCEPTION 'Idempotency key already used for a different request' USING ERRCODE = 'PT409';
  END IF;
  IF saved.reply IS NULL THEN
    RETURN jsonb_build_object('status', 'pending');
  END IF;
  RETURN jsonb_build_object('status', 'completed', 'reply', saved.reply);
END;
$$;
