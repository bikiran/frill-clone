-- ============================================================
-- COLVY V442 — WHICH SUBSCRIPTION PAYS FOR WHICH NUMBER
--
-- Run after COLVY_V441_MARKETPLACE_LISTINGS.sql. Adds:
--   phone_numbers.stripe_subscription_id   the number's own monthly Stripe
--                                           subscription (A$15, bought from
--                                           Settings → Calls & SMS)
--
-- So a business can cancel one number of several (lib/number-billing), and a
-- cancelled subscription releases the right number. Until this runs, the app
-- goes by the integration row's latest subscription, as before.
--
-- Backfills from the integration rows, which keep the latest purchase's
-- subscription next to that number's id. Safe to re-run. Rollback at the bottom.
-- ============================================================

ALTER TABLE public.phone_numbers ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT;
CREATE INDEX IF NOT EXISTS idx_phone_numbers_subscription ON public.phone_numbers(stripe_subscription_id) WHERE stripe_subscription_id IS NOT NULL;

UPDATE public.phone_numbers p
   SET stripe_subscription_id = t.stripe_subscription_id
  FROM public.twilio_integrations t
 WHERE p.stripe_subscription_id IS NULL
   AND t.company_id = p.company_id
   AND t.stripe_subscription_id IS NOT NULL
   AND t.number_sid IS NOT NULL
   AND p.twilio_sid = t.number_sid;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'telnyx_integrations' AND column_name = 'stripe_subscription_id')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'telnyx_integrations' AND column_name = 'number_order_id') THEN
    UPDATE public.phone_numbers p
       SET stripe_subscription_id = t.stripe_subscription_id
      FROM public.telnyx_integrations t
     WHERE p.stripe_subscription_id IS NULL
       AND t.company_id = p.company_id
       AND t.stripe_subscription_id IS NOT NULL
       AND t.number_order_id IS NOT NULL
       AND p.telnyx_number_id = t.number_order_id;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- Rollback:
--   DROP INDEX IF EXISTS idx_phone_numbers_subscription;
--   ALTER TABLE public.phone_numbers DROP COLUMN IF EXISTS stripe_subscription_id;
