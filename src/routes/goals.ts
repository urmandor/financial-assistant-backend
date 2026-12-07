import { Hono } from "hono";
import { listGoals, removeGoal, upsertGoal } from "../lib/goals";
import { getSupabase } from "../lib/supabase";

var goals = new Hono();
goals.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const { data, error } = await listGoals(supabase);
    if (error) {
      console.error("Fetch goals error:", error);
      return c.json({ error: "Failed to fetch goals" }, 500);
    }
    return c.json({ goals: data });
  } catch (err) {
    console.error("Goals error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
goals.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const body = await c.req.json();
    const name = body.name?.trim();
    if (!name) {
      return c.json({ error: "name is required" }, 400);
    }
    let targetAmount;
    if (body.target_amount !== void 0 && body.target_amount !== null && body.target_amount !== "") {
      targetAmount = Number(body.target_amount);
      if (Number.isNaN(targetAmount)) {
        return c.json({ error: "target_amount must be a number" }, 400);
      }
    }
    let monthlyContribution;
    if (body.monthly_contribution !== void 0 && body.monthly_contribution !== null && body.monthly_contribution !== "") {
      monthlyContribution = Number(body.monthly_contribution);
      if (Number.isNaN(monthlyContribution) || monthlyContribution < 0) {
        return c.json({ error: "monthly_contribution must be a number >= 0" }, 400);
      }
    }
    if (body.funds_assumption_key !== void 0 && body.funds_assumption_key !== null && typeof body.funds_assumption_key !== "string") {
      return c.json({ error: "funds_assumption_key must be a string" }, 400);
    }
    if (body.contribution_assumption_key !== void 0 && body.contribution_assumption_key !== null && typeof body.contribution_assumption_key !== "string") {
      return c.json({ error: "contribution_assumption_key must be a string" }, 400);
    }
    if (body.horizon !== void 0 && body.horizon !== "short" && body.horizon !== "long") {
      return c.json({ error: "horizon must be 'short' or 'long'" }, 400);
    }
    let currentAmount;
    if (body.current_amount !== void 0 && body.current_amount !== null && body.current_amount !== "") {
      currentAmount = Number(body.current_amount);
      if (Number.isNaN(currentAmount)) {
        return c.json({ error: "current_amount must be a number" }, 400);
      }
    }
    const description = body.description === void 0 ? void 0 : body.description?.trim() || null;
    const targetDate = body.target_date === void 0 ? void 0 : body.target_date || null;
    const bucketName = body.bucket_name === void 0 ? void 0 : body.bucket_name?.trim() || null;
    const fundsAssumptionKey = body.funds_assumption_key === void 0 ? void 0 : body.funds_assumption_key?.trim() || null;
    const afterGoal = body.after_goal === void 0 ? void 0 : typeof body.after_goal === "string" ? body.after_goal.trim() || null : null;
    const contributionKey = body.contribution_assumption_key === void 0 ? void 0 : body.contribution_assumption_key?.trim() || null;
    const { data, error } = await upsertGoal(supabase, {
      name,
      description,
      horizon: body.horizon,
      target_amount: targetAmount,
      current_amount: currentAmount,
      target_date: targetDate,
      bucket_name: bucketName,
      monthly_contribution: monthlyContribution,
      funds_assumption_key: fundsAssumptionKey,
      contribution_assumption_key: contributionKey,
      after_goal: afterGoal,
      ...userId ? { user_id: userId } : {}
    });
    if (error) {
      console.error("Upsert goal error:", error);
      if (error.message.includes("not found") || error.message.includes("is required") || error.message.includes("cannot fund") || error.message.includes("alter-goals-contribution-key") || error.message.includes("alter-goals-priority") || error.message.includes("cycle") || error.message.includes("after itself")) {
        return c.json({ error: error.message }, 400);
      }
      return c.json({ error: "Failed to save goal" }, 500);
    }
    return c.json({ success: true, goal: data });
  } catch (err) {
    console.error("Goals error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
goals.delete("/:name", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const name = c.req.param("name");
    const { error } = await removeGoal(supabase, name);
    if (error) {
      console.error("Delete goal error:", error);
      return c.json({ error: "Failed to delete goal" }, 500);
    }
    return c.json({ success: true });
  } catch (err) {
    console.error("Goals error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default goals;
