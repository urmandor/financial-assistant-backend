export const CHAT_REQUEST_KEY = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export type ChatRequestIdentity = { id: string; fingerprint: string };

export async function chatRequestFingerprint(message: string, history: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([message, history]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function beginChatRequest(supabase, request: ChatRequestIdentity, executionId: string): Promise<
  | { status: "completed"; reply: string }
  | { status: "started" | "pending" | "conflict" | "unavailable" }
> {
  try {
    const { data, error } = await supabase.rpc("begin_chat_request", {
      p_request_id: request.id,
      p_request_hash: request.fingerprint,
      p_execution_id: executionId,
    });
    if (error?.code === "PT409") return { status: "conflict" };
    if (!error && data?.status === "completed" && typeof data.reply === "string") {
      return { status: "completed", reply: data.reply };
    }
    if (!error && (data?.status === "started" || data?.status === "pending")) {
      return { status: data.status };
    }
  } catch {
    // A failed claim response is ambiguous and must never start the graph.
  }
  return { status: "unavailable" };
}

export async function updateChatRequestExecution(
  supabase, action: "mark_chat_request_write" | "release_chat_request", id: string, executionId: string
): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc(action, { p_request_id: id, p_execution_id: executionId });
    return !error && data === true;
  } catch {
    return false;
  }
}

export async function finishChatRequest(supabase, id: string, executionId: string, reply: string): Promise<boolean> {
  try {
    const result = await supabase.rpc("finish_chat_request", {
      p_request_id: id,
      p_execution_id: executionId,
      p_reply: reply,
    });
    return !result.error && result.data === true;
  } catch {
    return false;
  }
}