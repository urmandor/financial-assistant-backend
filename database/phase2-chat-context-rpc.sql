-- ==============================================================================
-- Phase 2: Single-RPC Chat Context Loader (1 subrequest instead of 15)
-- ==============================================================================
-- Run this in your Supabase SQL Editor.
-- Uses SECURITY INVOKER so all existing Row-Level Security (auth.uid() = user_id)
-- policies remain strictly enforced.
-- Dynamically skips heavy transaction/alert subqueries unless requested in p_domains.
-- ==============================================================================

DROP FUNCTION IF EXISTS public.get_chat_context(date, date);

CREATE OR REPLACE FUNCTION public.get_chat_context(
  p_from date,
  p_to_exclusive date,
  p_domains text[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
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

GRANT EXECUTE ON FUNCTION public.get_chat_context(date, date, text[]) TO authenticated;
