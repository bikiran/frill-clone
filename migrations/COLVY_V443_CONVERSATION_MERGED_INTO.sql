-- ============================================================
-- COLVY V443 — CONVERSATIONS: WHERE A MERGED CONVERSATION WENT
--
-- Run after COLVY_V442_NUMBER_SUBSCRIPTIONS.sql. Adds:
--   conversations.merged_into   the conversation this one was merged into
--                               (the web inbox's Merge, and "Same customer?"
--                               for a second mobile, lib/same-customer)
--
-- The code has written and read this column since the inbox's Merge (Sep) and
-- relied on it for calls and texts since 26 Nov (#1211, #1213), but no
-- migration created it. Where it is missing, merging leaves the old
-- conversation open, and a later text or call to a merged number doesn't
-- follow the merge.
--
-- Safe to re-run: nothing changes where the column already exists.
-- Rollback at the bottom.
-- ============================================================

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS merged_into UUID REFERENCES public.conversations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_merged_into
  ON public.conversations(merged_into) WHERE merged_into IS NOT NULL;

-- PostgREST caches the schema: reload it so the API sees the new column now.
NOTIFY pgrst, 'reload schema';

-- ── Rollback ────────────────────────────────────────────────
-- DROP INDEX IF EXISTS public.idx_conversations_merged_into;
-- ALTER TABLE public.conversations DROP COLUMN IF EXISTS merged_into;
