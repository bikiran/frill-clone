-- ============================================================
-- COLVY V446 — SAVED TEMPLATES FOR "MESSAGE CUSTOMERS"
--
-- The Message customers window (Orders page bulk bar, Out of Stock List)
-- lets the team save a message as a template, with its {name}, #{order},
-- {items}… placeholders, and start from it next time
-- (app/api/orders/message-templates).
--
-- They are kept apart from the inbox's Quick responses (quick_responses):
-- those fill {name} with the full name and know nothing of orders, so an
-- order template in the inbox's "/" menu would go out with "#{order}" in it.
--
-- Server only: the page reads and writes them through the API route, which
-- checks the caller is on the business's team.
--
-- ── WHEN TO RUN ─────────────────────────────────────────────────────────────
-- Any time. Safe to re-run. Before it runs, the window works as before with
-- its starter messages; saving a template says this update is needed.
--
-- ── VERIFY AFTERWARDS ───────────────────────────────────────────────────────
-- Open Message customers, write a message, press "Save as template": it shows
-- with the starter messages, for everyone on the team.
-- ============================================================

-- ── STEP 1: the table ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.order_message_templates (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       UUID NOT NULL,
  title            TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  body             TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_by       UUID,
  created_by_name  TEXT,
  updated_by       UUID,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_message_templates_company_idx ON public.order_message_templates (company_id, created_at);

-- ── STEP 2: server only ─────────────────────────────────────────────────────
DO $$ BEGIN
  ALTER TABLE public.order_message_templates ENABLE ROW LEVEL SECURITY;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.order_message_templates FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.order_message_templates FROM authenticated;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- ── STEP 3: check ───────────────────────────────────────────────────────────
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'order_message_templates' ORDER BY ordinal_position;

-- ── Rollback ───────────────────────────────────────────────
-- DROP TABLE IF EXISTS public.order_message_templates;
