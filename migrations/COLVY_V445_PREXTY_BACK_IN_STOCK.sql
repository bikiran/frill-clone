-- ============================================================
-- COLVY V445 — PREXTY BACK IN STOCK
--
-- Back-in-stock waitlists for products in a Prexty online store. Shoppers join
-- from "Notify me when it's back" on a sold-out product; Prexty sends the
-- sign-up to Colvy (waitlist.join, lib/prexty-store), and when the product is
-- in stock again (stock.back) everyone waiting gets one SMS (or email),
-- exactly like WooCommerce and Shopify.
--
-- Entries keep Prexty's two ids, like Shopify's: the variant they asked for
-- (null = any option) and its product, so a restock is matched without
-- scanning.
--
-- ── WHEN TO RUN ─────────────────────────────────────────────────────────────
-- Any time after V342. Safe to re-run. Before it runs, a Prexty sign-up is
-- still kept, by product name: it shows on the Waitlists page and can be
-- notified from there, but a restock in Prexty doesn't notify it on its own.
--
-- ── VERIFY AFTERWARDS ───────────────────────────────────────────────────────
-- Step 3 lists both columns.
-- ============================================================

-- ── STEP 0: what this builds on ─────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.stock_waitlist') IS NULL THEN
    RAISE EXCEPTION 'stock_waitlist is missing — run COLVY_V321_STOCK_WAITLIST.sql first';
  END IF;
END $$;

-- ── STEP 1: the columns ─────────────────────────────────────────────────────
ALTER TABLE public.stock_waitlist ADD COLUMN IF NOT EXISTS prexty_product_id BIGINT;
ALTER TABLE public.stock_waitlist ADD COLUMN IF NOT EXISTS prexty_variant_id BIGINT;
CREATE INDEX IF NOT EXISTS idx_waitlist_company_prexty_product ON public.stock_waitlist (company_id, prexty_product_id) WHERE prexty_product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_waitlist_company_prexty_variant ON public.stock_waitlist (company_id, prexty_variant_id) WHERE prexty_variant_id IS NOT NULL;

-- ── STEP 2: one open entry per customer per item, Prexty items included ────
-- A Prexty variant, else "any option" of a Prexty product, is its own item, so
-- joining twice from the store is still a no-op.
DROP INDEX IF EXISTS public.uniq_waitlist_open_entry;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_waitlist_open_entry ON public.stock_waitlist (
  company_id,
  COALESCE(contact_id::text, phone, email),
  COALESCE(
    woo_product_id::text,
    'shopify:' || COALESCE(shopify_variant_id::text, 'p' || shopify_product_id::text),
    'prexty:' || COALESCE(prexty_variant_id::text, 'p' || prexty_product_id::text),
    lower(item_name)
  )
) WHERE status IN ('waiting', 'queued');

NOTIFY pgrst, 'reload schema';

-- ── STEP 3: confirm ─────────────────────────────────────────────────────────
SELECT column_name, data_type
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'stock_waitlist'
   AND column_name IN ('prexty_product_id', 'prexty_variant_id')
 ORDER BY column_name;

-- ── ROLLBACK ────────────────────────────────────────────────────────────────
-- DROP INDEX IF EXISTS public.uniq_waitlist_open_entry;
-- CREATE UNIQUE INDEX IF NOT EXISTS uniq_waitlist_open_entry ON public.stock_waitlist (
--   company_id, COALESCE(contact_id::text, phone, email),
--   COALESCE(woo_product_id::text, 'shopify:' || COALESCE(shopify_variant_id::text, 'p' || shopify_product_id::text), lower(item_name))
-- ) WHERE status IN ('waiting', 'queued');
-- DROP INDEX IF EXISTS public.idx_waitlist_company_prexty_variant;
-- DROP INDEX IF EXISTS public.idx_waitlist_company_prexty_product;
-- ALTER TABLE public.stock_waitlist DROP COLUMN IF EXISTS prexty_variant_id;
-- ALTER TABLE public.stock_waitlist DROP COLUMN IF EXISTS prexty_product_id;
