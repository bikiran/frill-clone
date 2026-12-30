-- ============================================================
-- COLVY V449 — AGREEMENTS (contracts, waivers, anything to sign)
--
-- Admin → Agreements: write a document, send it to a customer or a staff
-- member, and they read and sign it on their phone (/sign/<link>).
--
--   agreements            one document for one person. The wording can change
--                         only while it's a draft. Sending freezes what they
--                         will read (sent_doc) with its fingerprint
--                         (sent_hash), and a signature is only taken against
--                         that exact fingerprint.
--   agreement_templates   the business's own reusable wording
--   agreement_events      what happened and when (sent, opened, signed…)
--
-- Access: server only. Row level security is on with no policies and no grants
-- to anon or authenticated; the app goes through /api/agreements (which
-- checks the caller is on the team and may use Agreements) and /api/sign
-- (which needs the long random link).
--
-- ── WHEN TO RUN ─────────────────────────────────────────────────────────────
-- Any time, once. Safe to re-run. Until it runs, the Agreements page says this
-- update is needed and nothing else changes.
--
-- ── VERIFY AFTERWARDS ───────────────────────────────────────────────────────
-- Open Agreements in the admin: the "needs a database update" note is gone.
-- ============================================================

-- ── STEP 1: the tables ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.agreements (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  title              TEXT NOT NULL,
  body               TEXT NOT NULL DEFAULT '',                   -- cleaned HTML, with [Blanks] left in
  checks             JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array'),   -- points they tick one by one
  fields             JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(fields) = 'object'),  -- what goes in each [Blank]
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','signed','declined','cancelled')),
  admins_only        BOOLEAN NOT NULL DEFAULT false,             -- e.g. employment contracts
  contact_id         UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  conversation_id    UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  signer_name        TEXT,
  signer_email       TEXT,
  signer_phone       TEXT,
  expires_on         DATE,
  token              TEXT,                                       -- the link; opens nothing until it's sent
  sent_doc           JSONB,                                      -- exactly what they were asked to sign
  sent_hash          TEXT,
  sent_at            TIMESTAMPTZ,
  sent_via           TEXT,
  viewed_at          TIMESTAMPTZ,
  business_signature JSONB,
  signature          JSONB,
  signed_name        TEXT,
  signed_at          TIMESTAMPTZ,
  signed_ip          TEXT,
  signed_user_agent  TEXT,
  copy_email         TEXT,                                       -- where the signed copy went
  declined_at        TIMESTAMPTZ,
  declined_reason    TEXT,
  created_by         UUID,
  created_by_name    TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS agreements_token_uniq ON public.agreements (token) WHERE token IS NOT NULL;
CREATE INDEX IF NOT EXISTS agreements_company_idx ON public.agreements (company_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS agreements_contact_idx ON public.agreements (contact_id) WHERE contact_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.agreement_templates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  title           TEXT NOT NULL,
  body            TEXT NOT NULL DEFAULT '',
  checks          JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array'),
  admins_only     BOOLEAN NOT NULL DEFAULT false,
  created_by      UUID,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agreement_templates_company_idx ON public.agreement_templates (company_id, created_at);

CREATE TABLE IF NOT EXISTS public.agreement_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  agreement_id UUID NOT NULL REFERENCES public.agreements(id) ON DELETE CASCADE,
  type         TEXT NOT NULL,
  actor_type   TEXT NOT NULL DEFAULT 'staff',   -- 'staff' or 'signer'
  actor_id     UUID,
  actor_name   TEXT,
  summary      TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agreement_events_agreement_idx ON public.agreement_events (agreement_id, created_at);

-- ── STEP 2: server only ─────────────────────────────────────────────────────
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['agreements', 'agreement_templates', 'agreement_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- ── STEP 3: check (three rows) ──────────────────────────────────────────────
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN ('agreements', 'agreement_templates', 'agreement_events') ORDER BY table_name;

-- ── Rollback (deletes every agreement, signed ones included) ────────────────
-- DROP TABLE IF EXISTS public.agreement_events, public.agreement_templates, public.agreements;
