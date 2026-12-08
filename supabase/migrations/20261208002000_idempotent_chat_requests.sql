CREATE TABLE chat_execution.chat_requests (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  request_hash bytea NOT NULL,
  execution_id uuid NOT NULL,
  reply text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, request_id)
);

ALTER TABLE chat_execution.chat_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON chat_execution.chat_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON chat_execution.chat_requests TO authenticated;
GRANT UPDATE (reply) ON chat_execution.chat_requests TO authenticated;

CREATE POLICY chat_requests_read_own ON chat_execution.chat_requests
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

CREATE POLICY chat_requests_insert_own ON chat_execution.chat_requests
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY chat_requests_finish_own ON chat_execution.chat_requests
  FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid()) AND reply IS NULL)
  WITH CHECK (user_id = (SELECT auth.uid()) AND reply IS NOT NULL);

CREATE FUNCTION public.begin_chat_request(p_request_id uuid, p_request_hash text, p_execution_id uuid)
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
  ON CONFLICT (user_id, request_id) DO NOTHING;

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

CREATE FUNCTION public.finish_chat_request(p_request_id uuid, p_execution_id uuid, p_reply text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE chat_execution.chat_requests
  SET reply = p_reply
  WHERE user_id = (SELECT auth.uid()) AND request_id = p_request_id
    AND execution_id = p_execution_id AND reply IS NULL AND p_reply IS NOT NULL;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_chat_request(uuid, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_chat_request(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.begin_chat_request(uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_chat_request(uuid, uuid, text) TO authenticated;