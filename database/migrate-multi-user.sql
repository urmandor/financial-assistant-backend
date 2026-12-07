-- ==============================================================================
-- Migration: Enable Multi-User Tenancy & Row Level Security (RLS)
-- ==============================================================================
-- INSTRUCTIONS:
-- 1. In Supabase Dashboard -> Authentication -> Users, create or locate your
--    owner account (e.g. your email address).
-- 2. Copy the UUID of your owner account.
-- 3. Replace 'PASTE-YOUR-OWNER-USER-UUID-HERE' below with that UUID.
-- 4. Run this script in the Supabase Dashboard SQL Editor.
-- ==============================================================================

DO $$
DECLARE
  owner_id UUID := 'PASTE-YOUR-OWNER-USER-UUID-HERE'::uuid;
  tbl text;
  tables text[] := ARRAY[
    'transactions',
    'budgets',
    'rules',
    'assumptions',
    'escalation_rules',
    'adjustments',
    'buckets',
    'bucket_transactions',
    'goals',
    'alerts',
    'digests',
    'deleted_transactions',
    'categories',
    'accounts',
    'people'
  ];
BEGIN
  -- Validate that owner_id exists in auth.users
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = owner_id) THEN
    RAISE EXCEPTION 'User % does not exist in auth.users. Please create or copy a valid user UUID from Supabase Auth.', owner_id;
  END IF;

  -- 1. Add user_id to all 15 tables, backfill with owner_id, set NOT NULL, create index
  FOREACH tbl IN ARRAY tables LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
      -- Add column if missing
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;', tbl);
      
      -- Backfill existing single-user records with the owner UUID
      EXECUTE format('UPDATE public.%I SET user_id = %L WHERE user_id IS NULL;', tbl, owner_id);
      
      -- Enforce NOT NULL constraint
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN user_id SET NOT NULL;', tbl);
      
      -- Add index for user queries
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I(user_id);', 'idx_' || tbl || '_user_id', tbl);
    ELSE
      RAISE NOTICE 'Table % does not exist in public schema, skipping column addition.', tbl;
    END IF;
  END LOOP;
END $$;

-- ==============================================================================
-- 2. Update Unique Constraints to be Per-User (Composite Uniqueness)
--    Uses CASCADE to cleanly detach single-tenant foreign keys, then re-links them
-- ==============================================================================

-- Budgets: category is unique per user
DO $$
BEGIN
  ALTER TABLE public.budgets DROP CONSTRAINT IF EXISTS budgets_category_key CASCADE;
  ALTER TABLE public.budgets DROP CONSTRAINT IF EXISTS budgets_pkey CASCADE;
  ALTER TABLE public.budgets DROP CONSTRAINT IF EXISTS unique_user_budget_category CASCADE;
  ALTER TABLE public.budgets ADD CONSTRAINT unique_user_budget_category UNIQUE (user_id, category);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping budgets constraint: %', SQLERRM;
END $$;

-- Categories: name is unique per user
DO $$
BEGIN
  ALTER TABLE public.categories DROP CONSTRAINT IF EXISTS categories_name_key CASCADE;
  ALTER TABLE public.categories DROP CONSTRAINT IF EXISTS unique_user_category_name CASCADE;
  ALTER TABLE public.categories ADD CONSTRAINT unique_user_category_name UNIQUE (user_id, name);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping categories constraint: %', SQLERRM;
END $$;

-- Accounts: name is unique per user
DO $$
BEGIN
  ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_name_key CASCADE;
  ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS unique_user_account_name CASCADE;
  ALTER TABLE public.accounts ADD CONSTRAINT unique_user_account_name UNIQUE (user_id, name);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping accounts constraint: %', SQLERRM;
END $$;

-- Buckets: name is unique per user (CASCADE drops goals_bucket_name_fkey if attached)
DO $$
BEGIN
  ALTER TABLE public.buckets DROP CONSTRAINT IF EXISTS buckets_name_key CASCADE;
  ALTER TABLE public.buckets DROP CONSTRAINT IF EXISTS unique_user_bucket_name CASCADE;
  ALTER TABLE public.buckets ADD CONSTRAINT unique_user_bucket_name UNIQUE (user_id, name);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping buckets constraint: %', SQLERRM;
END $$;

-- Goals: name is unique per user
DO $$
BEGIN
  ALTER TABLE public.goals DROP CONSTRAINT IF EXISTS goals_name_key CASCADE;
  ALTER TABLE public.goals DROP CONSTRAINT IF EXISTS unique_user_goal_name CASCADE;
  ALTER TABLE public.goals ADD CONSTRAINT unique_user_goal_name UNIQUE (user_id, name);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping goals constraint: %', SQLERRM;
END $$;

-- Re-establish composite foreign key from goals -> buckets (user_id, bucket_name) -> (user_id, name)
DO $$
BEGIN
  ALTER TABLE public.goals DROP CONSTRAINT IF EXISTS goals_bucket_name_fkey CASCADE;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'goals' AND column_name = 'bucket_name'
  ) THEN
    ALTER TABLE public.goals 
      ADD CONSTRAINT goals_bucket_name_fkey 
      FOREIGN KEY (user_id, bucket_name) 
      REFERENCES public.buckets(user_id, name) 
      ON DELETE SET NULL 
      ON UPDATE CASCADE;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Could not add composite goals_bucket_name_fkey (optional): %', SQLERRM;
END $$;

-- People: name is unique per user
DO $$
BEGIN
  ALTER TABLE public.people DROP CONSTRAINT IF EXISTS people_name_key CASCADE;
  ALTER TABLE public.people DROP CONSTRAINT IF EXISTS unique_user_person_name CASCADE;
  ALTER TABLE public.people ADD CONSTRAINT unique_user_person_name UNIQUE (user_id, name);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping people constraint: %', SQLERRM;
END $$;

-- Rules: pattern is unique per user
DO $$
BEGIN
  ALTER TABLE public.rules DROP CONSTRAINT IF EXISTS rules_pattern_key CASCADE;
  ALTER TABLE public.rules DROP CONSTRAINT IF EXISTS unique_user_rule_pattern CASCADE;
  ALTER TABLE public.rules ADD CONSTRAINT unique_user_rule_pattern UNIQUE (user_id, pattern);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping rules constraint: %', SQLERRM;
END $$;

-- Assumptions: key is unique per user
DO $$
BEGIN
  ALTER TABLE public.assumptions DROP CONSTRAINT IF EXISTS assumptions_key_key CASCADE;
  ALTER TABLE public.assumptions DROP CONSTRAINT IF EXISTS assumptions_pkey CASCADE;
  ALTER TABLE public.assumptions DROP CONSTRAINT IF EXISTS unique_user_assumption_key CASCADE;
  ALTER TABLE public.assumptions ADD CONSTRAINT unique_user_assumption_key UNIQUE (user_id, key);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipping assumptions constraint: %', SQLERRM;
END $$;

-- Re-establish composite foreign keys to assumptions (if escalation_rules/adjustments exist)
DO $$
BEGIN
  ALTER TABLE public.escalation_rules DROP CONSTRAINT IF EXISTS escalation_rules_assumption_key_fkey CASCADE;
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' AND table_name = 'escalation_rules'
  ) THEN
    ALTER TABLE public.escalation_rules 
      ADD CONSTRAINT escalation_rules_assumption_key_fkey 
      FOREIGN KEY (user_id, assumption_key) 
      REFERENCES public.assumptions(user_id, key) 
      ON DELETE CASCADE 
      ON UPDATE CASCADE;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Could not add escalation_rules FK: %', SQLERRM;
END $$;

DO $$
BEGIN
  ALTER TABLE public.adjustments DROP CONSTRAINT IF EXISTS adjustments_assumption_key_fkey CASCADE;
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' AND table_name = 'adjustments'
  ) THEN
    ALTER TABLE public.adjustments 
      ADD CONSTRAINT adjustments_assumption_key_fkey 
      FOREIGN KEY (user_id, assumption_key) 
      REFERENCES public.assumptions(user_id, key) 
      ON DELETE CASCADE 
      ON UPDATE CASCADE;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Could not add adjustments FK: %', SQLERRM;
END $$;

-- ==============================================================================
-- 3. Enable Row-Level Security (RLS) & Add Isolation Policies
-- ==============================================================================

DO $$
DECLARE
  tbl text;
  tables text[] := ARRAY[
    'transactions',
    'budgets',
    'rules',
    'assumptions',
    'escalation_rules',
    'adjustments',
    'buckets',
    'bucket_transactions',
    'goals',
    'alerts',
    'digests',
    'deleted_transactions',
    'categories',
    'accounts',
    'people'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
      -- Enable RLS
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
      
      -- Remove existing policy if any
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', 'user_isolation_policy', tbl);
      
      -- Create policy: authenticated users can only read, insert, update, delete their own rows
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);',
        'user_isolation_policy', tbl
      );
    END IF;
  END LOOP;
END $$;

-- ==============================================================================
-- 4. User Profiles Table (For user preferences: currency, timezone, etc.)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  display_name TEXT,
  currency TEXT NOT NULL DEFAULT 'PKR',
  currency_symbol TEXT NOT NULL DEFAULT '₨',
  timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
  quickadd_key TEXT UNIQUE,
  onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Backfill owner into user_profiles
DO $$
DECLARE
  owner_id UUID := 'PASTE-YOUR-OWNER-USER-UUID-HERE'::uuid;
  owner_email TEXT;
BEGIN
  SELECT email INTO owner_email FROM auth.users WHERE id = owner_id;
  
  INSERT INTO public.user_profiles (id, email, onboarding_completed)
  VALUES (owner_id, owner_email, TRUE)
  ON CONFLICT (id) DO NOTHING;
END $$;

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_profiles_isolation_policy ON public.user_profiles;
CREATE POLICY user_profiles_isolation_policy ON public.user_profiles
  FOR ALL TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- ==============================================================================
-- 5. Grant Table & Sequence Privileges to `authenticated`
--    (PostgreSQL checks table-level GRANTs before evaluating RLS policies)
-- ==============================================================================
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO authenticated;
