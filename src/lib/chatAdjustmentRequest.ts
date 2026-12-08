import type { ChatRequestIdentity } from "./chatRequest";

export type AdjustmentReceiptRow = {
  assumption_key: string;
  mode: string;
  value: number | null;
  start_month: string;
  end_month: string;
};

export async function findAdjustmentRequest(supabase, request: ChatRequestIdentity): Promise<
  | { status: "found"; rows: AdjustmentReceiptRow[] }
  | { status: "missing" | "conflict" | "unavailable" }
> {
  try {
    const { data, error } = await supabase.rpc("get_chat_adjustment_request", {
      p_operation_id: request.id,
      p_request_hash: request.fingerprint,
    });
    if (error?.code === "PT409") return { status: "conflict" };
    if (!error && Array.isArray(data) && data.length) return { status: "found", rows: data };
    if (!error && data === null) return { status: "missing" };
  } catch {
    // The request must fail closed when its prior outcome cannot be checked.
  }
  return { status: "unavailable" };
}

export function adjustmentReceipt(rows: AdjustmentReceiptRow[]): string {
  return ["Saved adjustments", ...rows.map((row) => {
    const value = row.value === null ? "" : " of PKR " + row.value.toLocaleString("en-PK");
    return "- " + row.assumption_key + ": " + row.mode + value + " from " +
      row.start_month + " through " + row.end_month + ".";
  })].join("\n");
}