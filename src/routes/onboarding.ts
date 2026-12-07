import { Hono } from "hono";

var onboarding = new Hono();

var DEFAULT_CATEGORIES = [
  { name: "Dining", kind: "expense", description: "Restaurants, cafes, food delivery" },
  { name: "Groceries", kind: "expense", description: "Supermarkets, markets, food shopping" },
  { name: "Transport", kind: "expense", description: "Fuel, ride-sharing, public transit" },
  { name: "Shopping", kind: "expense", description: "Clothes, electronics, household items" },
  { name: "Utilities", kind: "expense", description: "Electricity, internet, phone bills" },
  { name: "Health", kind: "expense", description: "Doctors, pharmacy, fitness" },
  { name: "Entertainment", kind: "expense", description: "Movies, subscriptions, games" },
  { name: "Salary", kind: "income", description: "Monthly employment salary" },
  { name: "Other income", kind: "income", description: "Freelancing, gifts, interest" },
  { name: "Other", kind: "expense", description: "Miscellaneous expenses" },
];

onboarding.post("/init", async (c) => {
  const userId = c.get("userId");
  const userEmail = c.get("userEmail");
  const db = c.get("db");

  if (!userId || !db) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let body: any = {};
  try {
    body = await c.req.json().catch(() => ({}));
  } catch {}

  const currency = typeof body.currency === "string" && body.currency.trim() ? body.currency.trim().toUpperCase() : "PKR";
  const currencySymbol = typeof body.currency_symbol === "string" && body.currency_symbol.trim() ? body.currency_symbol.trim() : "₨";
  const timezone = typeof body.timezone === "string" && body.timezone.trim() ? body.timezone.trim() : "Asia/Karachi";

  try {
    // 1. Check if user already has categories
    const { data: existingCats } = await db
      .from("categories")
      .select("id")
      .eq("user_id", userId)
      .limit(1);

    if (existingCats && existingCats.length > 0) {
      return c.json({
        status: "already_initialized",
        message: "User categories are already set up",
      });
    }

    // 2. Insert default categories
    const categoriesToInsert = DEFAULT_CATEGORIES.map((cat) => ({
      user_id: userId,
      name: cat.name,
      kind: cat.kind,
      description: cat.description,
    }));

    const { error: catError } = await db.from("categories").insert(categoriesToInsert);
    if (catError) {
      console.error("Failed to seed default categories:", catError);
      return c.json({ error: `Failed to create categories: ${catError.message}` }, 500);
    }

    // 3. Insert default Cash account if none exists
    const { data: existingAccounts } = await db
      .from("accounts")
      .select("id")
      .eq("user_id", userId)
      .limit(1);

    if (!existingAccounts || existingAccounts.length === 0) {
      await db.from("accounts").insert({
        user_id: userId,
        name: "Cash",
        type: "cash",
        identifiers: ["cash", "wallet"],
        notes: "Physical cash wallet",
      });
    }

    // 4. Update or create user_profile
    await db.from("user_profiles").upsert({
      id: userId,
      email: userEmail,
      currency,
      currency_symbol: currencySymbol,
      timezone,
      onboarding_completed: true,
      updated_at: new Date().toISOString(),
    });

    return c.json({
      success: true,
      message: "Onboarding initialized successfully",
      profile: {
        currency,
        currency_symbol: currencySymbol,
        timezone,
        onboarding_completed: true,
      },
    }, 201);
  } catch (err: any) {
    console.error("Onboarding init error:", err);
    return c.json({ error: "Internal server error during onboarding" }, 500);
  }
});

export default onboarding;
