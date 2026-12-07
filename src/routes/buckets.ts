import { Hono } from "hono";
import { deleteBucketByName } from "../lib/bucketDelete";
import { contributeToBucket, createBucket, drawFromBucket, listBucketTransactions, listBuckets } from "../lib/buckets";
import { getSupabase } from "../lib/supabase";

var buckets = new Hono();
buckets.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const { data, error } = await listBuckets(supabase);
    if (error) {
      console.error("Fetch buckets error:", error);
      return c.json({ error: "Failed to fetch buckets" }, 500);
    }
    const bucketsWithHistory = await Promise.all(
      (data ?? []).map(async (bucket) => {
        const { data: transactions2, error: txError } = await listBucketTransactions(supabase, bucket.id, 10);
        if (txError) {
          console.error(`Fetch transactions for bucket ${bucket.name} error:`, txError);
        }
        return { ...bucket, recent_transactions: transactions2 ?? [] };
      })
    );
    return c.json({ buckets: bucketsWithHistory });
  } catch (err) {
    console.error("Buckets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
buckets.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const body = await c.req.json();
    const name = body.name?.trim();
    if (!name) {
      return c.json({ error: "name is required" }, 400);
    }
    const monthlyContribution = body.monthly_contribution !== void 0 ? Number(body.monthly_contribution) : 0;
    if (Number.isNaN(monthlyContribution)) {
      return c.json({ error: "monthly_contribution must be a number" }, 400);
    }
    const { data, error } = await createBucket(supabase, {
      name,
      description: body.description?.trim() ?? null,
      monthly_contribution: monthlyContribution,
      user_id: userId
    });
    if (error) {
      console.error("Create bucket error:", error);
      if (error.code === "23505") {
        return c.json({ error: "A bucket with that name already exists" }, 409);
      }
      return c.json({ error: "Failed to create bucket" }, 500);
    }
    return c.json({ success: true, bucket: data });
  } catch (err) {
    console.error("Buckets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
buckets.delete("/:name", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const result = await deleteBucketByName(supabase, c.req.param("name"), c.req.query("confirm") === "true");
    if (!result.ok) {
      if (result.status === 409) return c.json({ error: result.error, needs_confirmation: true, summary: result.summary }, 409);
      return c.json({ error: result.error }, result.status);
    }
    return c.json({ success: true, ...result.value });
  } catch (err) {
    console.error("Buckets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
buckets.post("/:name/contribute", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const name = c.req.param("name");
    const body = await c.req.json();
    const amount = Number(body.amount);
    if (!name || Number.isNaN(amount)) {
      return c.json({ error: "amount is required" }, 400);
    }
    const { data, error } = await contributeToBucket(supabase, {
      name,
      amount,
      reason: body.reason ?? null,
      date: body.date ?? null
    });
    if (error) {
      console.error("Contribute to bucket error:", error);
      return c.json({ error: "Failed to contribute to bucket" }, 500);
    }
    return c.json({ success: true, bucket: data });
  } catch (err) {
    console.error("Buckets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
buckets.post("/:name/draw", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const name = c.req.param("name");
    const body = await c.req.json();
    const amount = Number(body.amount);
    if (!name || Number.isNaN(amount)) {
      return c.json({ error: "amount is required" }, 400);
    }
    const { data, error } = await drawFromBucket(supabase, {
      name,
      amount,
      reason: body.reason ?? null,
      date: body.date ?? null
    });
    if (error) {
      console.error("Draw from bucket error:", error);
      return c.json({ error: "Failed to draw from bucket" }, 500);
    }
    return c.json({ success: true, bucket: data });
  } catch (err) {
    console.error("Buckets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default buckets;
