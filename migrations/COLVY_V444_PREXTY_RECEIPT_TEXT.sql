-- ============================================================
-- COLVY V444 — PREXTY RECEIPTS CAN BE TEXTED
--
-- Prexty's Text receipt button sends the sale to Colvy, which texts the
-- customer a private link to their receipt (lib/receipt-text, the receipt
-- page's 'pos' source in lib/portal/receipts). The receipt shows what V437's
-- prexty_receipts doesn't keep yet:
--   detail      JSONB  GST, subtotal, discount, other adjustments, payments,
--                      the customer's name
--   contact_id  UUID   whose receipt it is (their customer account shows it,
--                      and Send receipt knows who to send it to)
--
-- ── WHEN TO RUN ─────────────────────────────────────────────────────────────
-- Any time after V437. Safe to re-run. Before it runs, Text receipt still
-- works: the receipt shows its lines and total, without GST, discount or how
-- it was paid (lib/pos-copies keeps the sale without the new columns).
--
-- ── VERIFY AFTERWARDS ───────────────────────────────────────────────────────
-- Step 2 lists both columns.
-- ============================================================

-- ── STEP 0: what this builds on ─────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.prexty_receipts') IS NULL THEN
    RAISE EXCEPTION 'prexty_receipts is missing — run COLVY_V437_PREXTY_RECEIPTS.sql first';
  END IF;
END $$;

-- ── STEP 1: the columns ─────────────────────────────────────────────────────
ALTER TABLE public.prexty_receipts ADD COLUMN IF NOT EXISTS detail JSONB;
ALTER TABLE public.prexty_receipts ADD COLUMN IF NOT EXISTS contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS prexty_receipts_contact_idx ON public.prexty_receipts (company_id, contact_id) WHERE contact_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';

-- ── STEP 2: confirm ─────────────────────────────────────────────────────────
SELECT column_name, data_type
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'prexty_receipts'
   AND column_name IN ('detail', 'contact_id')
 ORDER BY column_name;

-- ── ROLLBACK ────────────────────────────────────────────────────────────────
-- DROP INDEX IF EXISTS public.prexty_receipts_contact_idx;
-- ALTER TABLE public.prexty_receipts DROP COLUMN IF EXISTS contact_id;
-- ALTER TABLE public.prexty_receipts DROP COLUMN IF EXISTS detail;
