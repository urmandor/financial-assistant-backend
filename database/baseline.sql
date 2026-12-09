


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE OR REPLACE FUNCTION "public"."get_chat_context"("p_from" "date", "p_to_exclusive" "date", "p_domains" "text"[] DEFAULT NULL::"text"[]) RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'transactions', CASE
      WHEN p_domains IS NULL OR 'transactions' = ANY(p_domains) THEN COALESCE((
        SELECT jsonb_agg(t) FROM (
          SELECT * FROM public.transactions
          ORDER BY date DESC
          LIMIT 25
        ) t
      ), '[]'::jsonb)
      ELSE '[]'::jsonb
    END,
    'budgets', COALESCE((
      SELECT jsonb_agg(b) FROM (
        SELECT * FROM public.budgets
      ) b
    ), '[]'::jsonb),
    'assumptions', COALESCE((
      SELECT jsonb_agg(a) FROM (
        SELECT * FROM public.assumptions
        ORDER BY category
      ) a
    ), '[]'::jsonb),
    'escalationRules', COALESCE((
      SELECT jsonb_agg(e) FROM (
        SELECT * FROM public.escalation_rules
      ) e
    ), '[]'::jsonb),
    'adjustments', COALESCE((
      SELECT jsonb_agg(adj) FROM (
        SELECT * FROM public.adjustments
      ) adj
    ), '[]'::jsonb),
    'buckets', COALESCE((
      SELECT jsonb_agg(bk) FROM (
        SELECT * FROM public.buckets
        ORDER BY name
      ) bk
    ), '[]'::jsonb),
    'goalRows', COALESCE((
      SELECT jsonb_agg(g) FROM (
        SELECT * FROM public.goals
      ) g
    ), '[]'::jsonb),
    'rules', COALESCE((
      SELECT jsonb_agg(r) FROM (
        SELECT * FROM public.rules
        ORDER BY category, merchant_pattern
      ) r
    ), '[]'::jsonb),
    'accounts', COALESCE((
      SELECT jsonb_agg(ac) FROM (
        SELECT * FROM public.accounts
        ORDER BY name
      ) ac
    ), '[]'::jsonb),
    'categoryRows', COALESCE((
      SELECT jsonb_agg(c) FROM (
        SELECT * FROM public.categories
      ) c
    ), '[]'::jsonb),
    'people', COALESCE((
      SELECT jsonb_agg(p) FROM (
        SELECT * FROM public.people
        ORDER BY name
      ) p
    ), '[]'::jsonb),
    'taggedRows', CASE
      WHEN p_domains IS NULL OR 'people' = ANY(p_domains) OR 'transactions' = ANY(p_domains) THEN COALESCE((
        SELECT jsonb_agg(tg) FROM (
          SELECT amount, kind, person, date FROM public.transactions
          WHERE person IS NOT NULL
          LIMIT 200
        ) tg
      ), '[]'::jsonb)
      ELSE '[]'::jsonb
    END,
    'alerts', CASE
      WHEN p_domains IS NULL OR 'alerts' = ANY(p_domains) THEN COALESCE((
        SELECT jsonb_agg(al) FROM (
          SELECT * FROM public.alerts
          WHERE status = 'active'
          LIMIT 10
        ) al
      ), '[]'::jsonb)
      ELSE '[]'::jsonb
    END,
    'uncategorized', CASE
      WHEN p_domains IS NULL OR 'categories' = ANY(p_domains) OR 'transactions' = ANY(p_domains) THEN COALESCE((
        SELECT jsonb_agg(u) FROM (
          SELECT * FROM public.transactions
          WHERE category IN ('Uncategorized', 'Other')
          ORDER BY date DESC
          LIMIT 30
        ) u
      ), '[]'::jsonb)
      ELSE '[]'::jsonb
    END,
    'monthTransactions', CASE
      WHEN p_domains IS NULL OR 'transactions' = ANY(p_domains) OR 'budgets' = ANY(p_domains) THEN COALESCE((
        SELECT jsonb_agg(mt) FROM (
          SELECT amount, merchant, category, date, kind, person FROM public.transactions
          WHERE date >= p_from AND date < p_to_exclusive
          ORDER BY date DESC
          LIMIT 300
        ) mt
      ), '[]'::jsonb)
      ELSE '[]'::jsonb
    END
  );
$$;


ALTER FUNCTION "public"."get_chat_context"("p_from" "date", "p_to_exclusive" "date", "p_domains" "text"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."rls_auto_enable"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."rls_auto_enable"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."accounts" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "name" "text" NOT NULL,
    "type" "text" DEFAULT 'bank'::"text" NOT NULL,
    "identifiers" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "default_person" "text",
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "accounts_type_check" CHECK (("type" = ANY (ARRAY['bank'::"text", 'card'::"text", 'wallet'::"text", 'cash'::"text", 'other'::"text"])))
);


ALTER TABLE "public"."accounts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."adjustments" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "assumption_key" "text" NOT NULL,
    "mode" "text" NOT NULL,
    "value" numeric(14,2),
    "start_month" "date" NOT NULL,
    "end_month" "date" NOT NULL,
    "reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "adjustments_mode_check" CHECK (("mode" = ANY (ARRAY['override'::"text", 'pause'::"text", 'delta'::"text"])))
);


ALTER TABLE "public"."adjustments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."alerts" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "dedupe_key" "text" NOT NULL,
    "type" "text" NOT NULL,
    "severity" "text" NOT NULL,
    "title" "text" NOT NULL,
    "detail" "text" NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "first_seen" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_seen" timestamp with time zone DEFAULT "now"() NOT NULL,
    "resolved_at" timestamp with time zone,
    "dismissed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "alerts_severity_check" CHECK (("severity" = ANY (ARRAY['info'::"text", 'warning'::"text", 'critical'::"text"]))),
    CONSTRAINT "alerts_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'resolved'::"text", 'dismissed'::"text"])))
);


ALTER TABLE "public"."alerts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."assumptions" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "key" "text" NOT NULL,
    "label" "text" NOT NULL,
    "value" numeric(14,2) NOT NULL,
    "category" "text" DEFAULT 'General'::"text" NOT NULL,
    "start_month" "date",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "assumption_type" "text" DEFAULT 'cost'::"text" NOT NULL,
    "is_recurring" boolean DEFAULT true NOT NULL,
    "end_month" "date",
    "paid_from_bucket" "text",
    "spend_categories" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "recurrence" "text" DEFAULT 'monthly'::"text" NOT NULL,
    "into_bucket" "text",
    "repeat_every_months" integer DEFAULT 1 NOT NULL,
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "assumptions_assumption_type_check" CHECK (("assumption_type" = ANY (ARRAY['income'::"text", 'cost'::"text", 'reference'::"text"]))),
    CONSTRAINT "assumptions_recurrence_check" CHECK (("recurrence" = ANY (ARRAY['monthly'::"text", 'yearly'::"text"]))),
    CONSTRAINT "assumptions_repeat_every_months_check" CHECK ((("repeat_every_months" >= 1) AND ("repeat_every_months" <= 120)))
);


ALTER TABLE "public"."assumptions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."bucket_transactions" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "bucket_id" "uuid" NOT NULL,
    "amount" numeric(14,2) NOT NULL,
    "type" "text" NOT NULL,
    "reason" "text",
    "date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "bucket_transactions_type_check" CHECK (("type" = ANY (ARRAY['contribution'::"text", 'draw'::"text"])))
);


ALTER TABLE "public"."bucket_transactions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."buckets" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "current_balance" numeric(14,2) DEFAULT 0 NOT NULL,
    "monthly_contribution" numeric(14,2) DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "saving_assumption_keys" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "user_id" "uuid" NOT NULL
);


ALTER TABLE "public"."buckets" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."budgets" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "category" "text" NOT NULL,
    "monthly_limit" numeric(12,2) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid" NOT NULL
);


ALTER TABLE "public"."budgets" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."categories" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "kind" "text" DEFAULT 'expense'::"text" NOT NULL,
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "categories_kind_check" CHECK (("kind" = ANY (ARRAY['expense'::"text", 'income'::"text"])))
);


ALTER TABLE "public"."categories" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."deleted_transactions" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "batch_id" "uuid" NOT NULL,
    "original" "jsonb" NOT NULL,
    "deleted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "restored_at" timestamp with time zone,
    "user_id" "uuid" NOT NULL
);


ALTER TABLE "public"."deleted_transactions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."digests" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "period_start" "date" NOT NULL,
    "period_end" "date" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "summary_text" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "read_at" timestamp with time zone,
    "user_id" "uuid" NOT NULL
);


ALTER TABLE "public"."digests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."escalation_rules" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "assumption_key" "text" NOT NULL,
    "escalation_pct" numeric(6,4) NOT NULL,
    "trigger_month" integer NOT NULL,
    "start_month" "date",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "escalation_rules_trigger_month_check" CHECK ((("trigger_month" >= 1) AND ("trigger_month" <= 12)))
);


ALTER TABLE "public"."escalation_rules" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."goals" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "horizon" "text" DEFAULT 'short'::"text" NOT NULL,
    "target_amount" numeric(14,2) NOT NULL,
    "current_amount" numeric(14,2) DEFAULT 0 NOT NULL,
    "target_date" "date",
    "bucket_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "monthly_contribution" numeric(14,2) DEFAULT 0 NOT NULL,
    "funds_assumption_key" "text",
    "contribution_assumption_key" "text",
    "after_goal" "text",
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "goals_horizon_check" CHECK (("horizon" = ANY (ARRAY['short'::"text", 'long'::"text"])))
);


ALTER TABLE "public"."goals" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."people" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "identifiers" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "user_id" "uuid" NOT NULL
);


ALTER TABLE "public"."people" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."rules" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "merchant_pattern" "text" NOT NULL,
    "category" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "person" "text",
    "user_id" "uuid" NOT NULL
);


ALTER TABLE "public"."rules" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."transactions" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "amount" numeric(12,2) NOT NULL,
    "merchant" "text" NOT NULL,
    "category" "text" DEFAULT 'Uncategorized'::"text" NOT NULL,
    "date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "notes" "text",
    "image_url" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "source" "text",
    "external_id" "text",
    "merchant_raw" "text",
    "source_text" "text",
    "kind" "text" DEFAULT 'expense'::"text" NOT NULL,
    "account_id" "uuid",
    "counterparty_account_id" "uuid",
    "person" "text",
    "user_id" "uuid" NOT NULL,
    CONSTRAINT "transactions_kind_check" CHECK (("kind" = ANY (ARRAY['expense'::"text", 'income'::"text", 'transfer'::"text"])))
);


ALTER TABLE "public"."transactions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_profiles" (
    "id" "uuid" NOT NULL,
    "email" "text",
    "display_name" "text",
    "currency" "text" DEFAULT 'PKR'::"text" NOT NULL,
    "currency_symbol" "text" DEFAULT '₨'::"text" NOT NULL,
    "timezone" "text" DEFAULT 'Asia/Karachi'::"text" NOT NULL,
    "quickadd_key" "text",
    "onboarding_completed" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."user_profiles" OWNER TO "postgres";


ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."adjustments"
    ADD CONSTRAINT "adjustments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."alerts"
    ADD CONSTRAINT "alerts_dedupe_key_key" UNIQUE ("dedupe_key");



ALTER TABLE ONLY "public"."alerts"
    ADD CONSTRAINT "alerts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."bucket_transactions"
    ADD CONSTRAINT "bucket_transactions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."buckets"
    ADD CONSTRAINT "buckets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."categories"
    ADD CONSTRAINT "categories_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."deleted_transactions"
    ADD CONSTRAINT "deleted_transactions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."digests"
    ADD CONSTRAINT "digests_period_end_key" UNIQUE ("period_end");



ALTER TABLE ONLY "public"."digests"
    ADD CONSTRAINT "digests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."escalation_rules"
    ADD CONSTRAINT "escalation_rules_key_month_unique" UNIQUE ("assumption_key", "trigger_month");



ALTER TABLE ONLY "public"."escalation_rules"
    ADD CONSTRAINT "escalation_rules_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "goals_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."people"
    ADD CONSTRAINT "people_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."rules"
    ADD CONSTRAINT "rules_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "unique_user_account_name" UNIQUE ("user_id", "name");



ALTER TABLE ONLY "public"."assumptions"
    ADD CONSTRAINT "unique_user_assumption_key" UNIQUE ("user_id", "key");



ALTER TABLE ONLY "public"."buckets"
    ADD CONSTRAINT "unique_user_bucket_name" UNIQUE ("user_id", "name");



ALTER TABLE ONLY "public"."budgets"
    ADD CONSTRAINT "unique_user_budget_category" UNIQUE ("user_id", "category");



ALTER TABLE ONLY "public"."categories"
    ADD CONSTRAINT "unique_user_category_name" UNIQUE ("user_id", "name");



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "unique_user_goal_name" UNIQUE ("user_id", "name");



ALTER TABLE ONLY "public"."people"
    ADD CONSTRAINT "unique_user_person_name" UNIQUE ("user_id", "name");



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_quickadd_key_key" UNIQUE ("quickadd_key");



CREATE UNIQUE INDEX "accounts_name_lower_unique" ON "public"."accounts" USING "btree" ("lower"(TRIM(BOTH FROM "name")));



CREATE UNIQUE INDEX "categories_name_lower_unique" ON "public"."categories" USING "btree" ("lower"(TRIM(BOTH FROM "name")));



CREATE INDEX "deleted_transactions_batch_idx" ON "public"."deleted_transactions" USING "btree" ("batch_id");



CREATE INDEX "idx_accounts_user_id" ON "public"."accounts" USING "btree" ("user_id");



CREATE INDEX "idx_adjustments_user_id" ON "public"."adjustments" USING "btree" ("user_id");



CREATE INDEX "idx_alerts_user_id" ON "public"."alerts" USING "btree" ("user_id");



CREATE INDEX "idx_assumptions_user_id" ON "public"."assumptions" USING "btree" ("user_id");



CREATE INDEX "idx_bucket_transactions_user_id" ON "public"."bucket_transactions" USING "btree" ("user_id");



CREATE INDEX "idx_buckets_user_id" ON "public"."buckets" USING "btree" ("user_id");



CREATE INDEX "idx_budgets_user_id" ON "public"."budgets" USING "btree" ("user_id");



CREATE INDEX "idx_categories_user_id" ON "public"."categories" USING "btree" ("user_id");



CREATE INDEX "idx_deleted_transactions_user_id" ON "public"."deleted_transactions" USING "btree" ("user_id");



CREATE INDEX "idx_digests_user_id" ON "public"."digests" USING "btree" ("user_id");



CREATE INDEX "idx_escalation_rules_user_id" ON "public"."escalation_rules" USING "btree" ("user_id");



CREATE INDEX "idx_goals_user_id" ON "public"."goals" USING "btree" ("user_id");



CREATE INDEX "idx_people_user_id" ON "public"."people" USING "btree" ("user_id");



CREATE INDEX "idx_rules_user_id" ON "public"."rules" USING "btree" ("user_id");



CREATE INDEX "idx_transactions_user_id" ON "public"."transactions" USING "btree" ("user_id");



CREATE UNIQUE INDEX "people_name_lower_key" ON "public"."people" USING "btree" ("lower"("name"));



CREATE UNIQUE INDEX "rules_pattern_lower_unique" ON "public"."rules" USING "btree" ("lower"(TRIM(BOTH FROM "merchant_pattern")));



CREATE INDEX "transactions_kind_date_idx" ON "public"."transactions" USING "btree" ("kind", "date");



CREATE INDEX "transactions_person_idx" ON "public"."transactions" USING "btree" ("person");



CREATE UNIQUE INDEX "transactions_source_external_id_unique" ON "public"."transactions" USING "btree" ("source", "external_id") WHERE ("external_id" IS NOT NULL);



ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."adjustments"
    ADD CONSTRAINT "adjustments_assumption_key_fkey" FOREIGN KEY ("user_id", "assumption_key") REFERENCES "public"."assumptions"("user_id", "key") ON UPDATE CASCADE ON DELETE CASCADE;



ALTER TABLE ONLY "public"."adjustments"
    ADD CONSTRAINT "adjustments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."alerts"
    ADD CONSTRAINT "alerts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."assumptions"
    ADD CONSTRAINT "assumptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."bucket_transactions"
    ADD CONSTRAINT "bucket_transactions_bucket_id_fkey" FOREIGN KEY ("bucket_id") REFERENCES "public"."buckets"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."bucket_transactions"
    ADD CONSTRAINT "bucket_transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."buckets"
    ADD CONSTRAINT "buckets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."budgets"
    ADD CONSTRAINT "budgets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."categories"
    ADD CONSTRAINT "categories_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."deleted_transactions"
    ADD CONSTRAINT "deleted_transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."digests"
    ADD CONSTRAINT "digests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."escalation_rules"
    ADD CONSTRAINT "escalation_rules_assumption_key_fkey" FOREIGN KEY ("user_id", "assumption_key") REFERENCES "public"."assumptions"("user_id", "key") ON UPDATE CASCADE ON DELETE CASCADE;



ALTER TABLE ONLY "public"."escalation_rules"
    ADD CONSTRAINT "escalation_rules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "goals_bucket_name_fkey" FOREIGN KEY ("user_id", "bucket_name") REFERENCES "public"."buckets"("user_id", "name") ON UPDATE CASCADE ON DELETE SET NULL;



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "goals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."people"
    ADD CONSTRAINT "people_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."rules"
    ADD CONSTRAINT "rules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_counterparty_account_id_fkey" FOREIGN KEY ("counterparty_account_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE "public"."accounts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."adjustments" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."alerts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."assumptions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."bucket_transactions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."buckets" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."budgets" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."categories" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."deleted_transactions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."digests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."escalation_rules" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."goals" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."people" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."rules" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."transactions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_isolation_policy" ON "public"."accounts" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."adjustments" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."alerts" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."assumptions" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."bucket_transactions" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."buckets" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."budgets" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."categories" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."deleted_transactions" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."digests" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."escalation_rules" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."goals" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."people" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."rules" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "user_isolation_policy" ON "public"."transactions" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."user_profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_profiles_isolation_policy" ON "public"."user_profiles" TO "authenticated" USING (("auth"."uid"() = "id")) WITH CHECK (("auth"."uid"() = "id"));





ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";


GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";






















































































































































GRANT ALL ON FUNCTION "public"."get_chat_context"("p_from" "date", "p_to_exclusive" "date", "p_domains" "text"[]) TO "authenticated";


















GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."accounts" TO "anon";
GRANT ALL ON TABLE "public"."accounts" TO "authenticated";
GRANT ALL ON TABLE "public"."accounts" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."adjustments" TO "anon";
GRANT ALL ON TABLE "public"."adjustments" TO "authenticated";
GRANT ALL ON TABLE "public"."adjustments" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."alerts" TO "anon";
GRANT ALL ON TABLE "public"."alerts" TO "authenticated";
GRANT ALL ON TABLE "public"."alerts" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."assumptions" TO "anon";
GRANT ALL ON TABLE "public"."assumptions" TO "authenticated";
GRANT ALL ON TABLE "public"."assumptions" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."bucket_transactions" TO "anon";
GRANT ALL ON TABLE "public"."bucket_transactions" TO "authenticated";
GRANT ALL ON TABLE "public"."bucket_transactions" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."buckets" TO "anon";
GRANT ALL ON TABLE "public"."buckets" TO "authenticated";
GRANT ALL ON TABLE "public"."buckets" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."budgets" TO "anon";
GRANT ALL ON TABLE "public"."budgets" TO "authenticated";
GRANT ALL ON TABLE "public"."budgets" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."categories" TO "anon";
GRANT ALL ON TABLE "public"."categories" TO "authenticated";
GRANT ALL ON TABLE "public"."categories" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."deleted_transactions" TO "anon";
GRANT ALL ON TABLE "public"."deleted_transactions" TO "authenticated";
GRANT ALL ON TABLE "public"."deleted_transactions" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."digests" TO "anon";
GRANT ALL ON TABLE "public"."digests" TO "authenticated";
GRANT ALL ON TABLE "public"."digests" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."escalation_rules" TO "anon";
GRANT ALL ON TABLE "public"."escalation_rules" TO "authenticated";
GRANT ALL ON TABLE "public"."escalation_rules" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."goals" TO "anon";
GRANT ALL ON TABLE "public"."goals" TO "authenticated";
GRANT ALL ON TABLE "public"."goals" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."people" TO "anon";
GRANT ALL ON TABLE "public"."people" TO "authenticated";
GRANT ALL ON TABLE "public"."people" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."rules" TO "anon";
GRANT ALL ON TABLE "public"."rules" TO "authenticated";
GRANT ALL ON TABLE "public"."rules" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."transactions" TO "anon";
GRANT ALL ON TABLE "public"."transactions" TO "authenticated";
GRANT ALL ON TABLE "public"."transactions" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."user_profiles" TO "anon";
GRANT ALL ON TABLE "public"."user_profiles" TO "authenticated";
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."user_profiles" TO "service_role";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,USAGE ON SEQUENCES TO "authenticated";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "service_role";
