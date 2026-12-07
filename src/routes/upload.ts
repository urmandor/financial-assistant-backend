import { Hono } from "hono";
import { analyzeReceiptImage, getGenAI } from "../lib/gemini";
import { applyDefaultPeople } from "../lib/people";
import { matchCategoryForMerchant } from "../lib/rules";
import { getSupabase } from "../lib/supabase";

var upload = new Hono();
function arrayBufferToBase642(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 32768;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}
upload.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const genai = getGenAI(c.env.GEMINI_API_KEY);
    const formData = await c.req.formData();
    const file = formData.get("receipt");
    if (!file) {
      return c.json({ error: 'No receipt file provided. Use field name "receipt".' }, 400);
    }
    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/gif"];
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const extMimeMap = {
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      heic: "image/heic",
      gif: "image/gif"
    };
    const resolvedType = file.type || extMimeMap[ext] || "";
    if (!allowedTypes.includes(resolvedType)) {
      return c.json({ error: `Unsupported file type: ${resolvedType || "unknown"}` }, 400);
    }
    const arrayBuffer = await file.arrayBuffer();
    const base64 = arrayBufferToBase642(arrayBuffer);
    const rawJson = await analyzeReceiptImage(genai, base64, resolvedType);
    let extracted;
    try {
      extracted = JSON.parse(rawJson.replace(/```json|```/g, "").trim());
    } catch {
      return c.json({ error: "Failed to parse OCR response", raw: rawJson }, 422);
    }
    if (!extracted.merchant || extracted.amount == null) {
      return c.json({ error: "Could not extract merchant or amount from receipt", extracted }, 422);
    }
    const category = await matchCategoryForMerchant(supabase, extracted.merchant, extracted.suggested_category ?? "Other", extracted.merchant);
    const [tagged] = await applyDefaultPeople(supabase, [{ merchant: extracted.merchant, merchant_raw: extracted.merchant }]);
    const { data: transaction, error: insertError } = await supabase.from("transactions").insert({
      ...tagged.person ? { person: tagged.person } : {},
      merchant: extracted.merchant,
      merchant_raw: extracted.merchant,
      amount: extracted.amount,
      date: extracted.date ?? (new Date()).toISOString().split("T")[0],
      category,
      notes: extracted.items ? `Items: ${extracted.items.join(", ")}` : null,
      ...userId ? { user_id: userId } : {}
    }).select().single();
    if (insertError) {
      console.error("Insert error:", insertError);
      return c.json({ error: "Failed to save transaction" }, 500);
    }
    return c.json({
      success: true,
      transaction,
      ocr_result: extracted
    });
  } catch (err) {
    console.error("Upload error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default upload;
