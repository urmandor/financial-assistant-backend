import { Hono } from "hono";
import { applyDefaultPeople } from "../lib/people";
import { matchCategoryForMerchant } from "../lib/rules";
import { getSupabase } from "../lib/supabase";

var importCsv = new Hono();
function parseCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      fields.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields.map((f) => f.trim());
}
function parseCsv(text5) {
  return text5.split(/\r\n|\n|\r/).filter((line) => line.trim().length > 0).map(parseCsvLine);
}
function parseDate(raw2) {
  const trimmed = raw2.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().split("T")[0];
}
function parseAmount2(raw2) {
  const cleaned = raw2.replace(/[$,]/g, "").trim();
  if (!cleaned) return null;
  const value = Number(cleaned);
  return Number.isNaN(value) ? null : value;
}
importCsv.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const formData = await c.req.formData();
    const file = formData.get("file");
    if (!file) {
      return c.json({ error: 'No CSV file provided. Use field name "file".' }, 400);
    }
    const text5 = await file.text();
    const rows2 = parseCsv(text5);
    if (rows2.length === 0) {
      return c.json({ error: "CSV file is empty" }, 400);
    }
    const header = rows2[0].map((h) => h.toLowerCase());
    const dateIdx = header.indexOf("date");
    const merchantIdx = header.indexOf("merchant") !== -1 ? header.indexOf("merchant") : header.indexOf("description");
    const amountIdx = header.indexOf("amount");
    const categoryIdx = header.indexOf("category");
    if (dateIdx === -1 || merchantIdx === -1 || amountIdx === -1) {
      return c.json({ error: "CSV must include date, merchant (or description), and amount columns" }, 400);
    }
    const errors = [];
    const validRows = [];
    for (let i = 1; i < rows2.length; i++) {
      const row = rows2[i];
      const rowNumber = i + 1;
      const merchant = row[merchantIdx]?.trim();
      if (!merchant) {
        errors.push({ row: rowNumber, reason: "Missing merchant/description" });
        continue;
      }
      const date = parseDate(row[dateIdx] ?? "");
      if (!date) {
        errors.push({ row: rowNumber, reason: `Unparseable date: "${row[dateIdx] ?? ""}"` });
        continue;
      }
      const amount = parseAmount2(row[amountIdx] ?? "");
      if (amount == null) {
        errors.push({ row: rowNumber, reason: `Unparseable amount: "${row[amountIdx] ?? ""}"` });
        continue;
      }
      let category = categoryIdx !== -1 ? row[categoryIdx]?.trim() : "";
      if (!category) {
        category = await matchCategoryForMerchant(supabase, merchant, void 0, merchant);
      }
      validRows.push({
        date,
        merchant,
        merchant_raw: merchant,
        amount,
        category,
        ...userId ? { user_id: userId } : {}
      });
    }
    let inserted = 0;
    if (validRows.length > 0) {
      const { error: insertError } = await supabase.from("transactions").insert(await applyDefaultPeople(supabase, validRows));
      if (insertError) {
        console.error("CSV import insert error:", insertError);
        return c.json({ error: "Failed to save imported transactions" }, 500);
      }
      inserted = validRows.length;
    }
    return c.json({
      inserted,
      skipped: errors.length,
      errors
    });
  } catch (err) {
    console.error("CSV import error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default importCsv;
