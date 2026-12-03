-- ============================================================
-- COLVY V443 — CONVERSATIONS REMEMBER WHAT THEY WERE MERGED INTO
--
-- The inbox's "Merge conversation", the "Same customer?" merge
-- (lib/same-customer) and every path that follows a merge (an incoming text
-- or call, an order, a Colvy app message: followMerged) read and write
-- conversations.merged_into, but no migration in this repo adds it (only
-- ideas.merged_into, in DATABASE_SETUP.sql). Where it's missing, closing the
-- merged-away conversation failed and it stayed open in the list.
--
-- Adds the column (and is_archived, from V118, in case that never ran), an
-- index for "not merged" lookups, and reloads PostgREST's schema cache.
--
-- ── WHEN TO RUN ─────────────────────────────────────────────────────────────
-- Any time. Safe to re-run: nothing changes if the columns are already there.
-- Merging works before it too (lib/conversation-merge archives the merged-in
-- conversation without it), but later texts from that number won't follow
-- the merge until it has run.
--
-- ── VERIFY AFTERWARDS ───────────────────────────────────────────────────────
-- Step 2 lists both columns. Merge two conversations in the inbox: the toast
-- says "Conversations merged" (without the V443 note), and the other one
-- leaves the list.
-- ============================================================

-- ── STEP 1: the columns ─────────────────────────────────────────────────────
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS merged_into UUID REFERENCES conversations(id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_conversations_merged_into ON conversations(merged_into) WHERE merged_into IS NOT NULL;

NOTIFY pgrst, 'reload schema';

-- ── STEP 2: confirm ─────────────────────────────────────────────────────────
SELECT column_name, data_type, column_default
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'conversations'
   AND column_name IN ('merged_into', 'is_archived')
 ORDER BY column_name;

-- ── ROLLBACK ────────────────────────────────────────────────────────────────
-- DROP INDEX IF EXISTS idx_conversations_merged_into;
-- ALTER TABLE conversations DROP COLUMN IF EXISTS merged_into;
