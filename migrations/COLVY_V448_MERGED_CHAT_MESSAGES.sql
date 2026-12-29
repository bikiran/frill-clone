-- ============================================================
-- COLVY V448 — MESSAGES LEFT IN CONVERSATIONS THAT WERE MERGED AWAY
--
-- When a website chat was merged into another conversation, the customer's
-- browser kept writing to the old one, which the inbox doesn't show: their
-- later messages went unseen (emails, WhatsApp and Messenger messages too, when
-- that conversation was the one merged away). New messages now go to the open
-- conversation (lib/widget-access, liveConversation). This moves the ones
-- already left behind, and marks those conversations open and unread.
--
-- Needs V443. Safe to re-run: with nothing left behind it changes nothing.
-- Nothing is deleted and no message is sent.
--
-- The result lists each conversation that got messages back: no rows means
-- none were hidden.
-- ============================================================

WITH RECURSIVE chain AS (
  SELECT id AS source, company_id, merged_into AS target, 1 AS depth
    FROM conversations WHERE merged_into IS NOT NULL
  UNION ALL
  SELECT c.source, c.company_id, v.merged_into, c.depth + 1
    FROM chain c JOIN conversations v ON v.id = c.target
   WHERE v.merged_into IS NOT NULL AND c.depth < 10
),
open_one AS (
  SELECT DISTINCT ON (ch.source) ch.source, ch.target
    FROM chain ch JOIN conversations t ON t.id = ch.target AND t.company_id = ch.company_id
   WHERE t.merged_into IS NULL
   ORDER BY ch.source, ch.depth DESC
),
moved AS (
  UPDATE messages m SET conversation_id = o.target
    FROM open_one o WHERE m.conversation_id = o.source
  RETURNING m.id, m.conversation_id, m.sender_type, m.content, m.created_at
),
theirs AS (
  SELECT conversation_id, count(*) AS n, max(created_at) AS at,
         (array_agg(content ORDER BY created_at DESC))[1] AS latest
    FROM moved WHERE sender_type = 'visitor' GROUP BY conversation_id
)
UPDATE conversations t
   SET status = 'open', is_archived = false, is_unread = true,
       unread_count = COALESCE(t.unread_count, 0) + h.n,
       last_message = CASE WHEN t.last_message_at IS NULL OR h.at > t.last_message_at THEN left(COALESCE(NULLIF(h.latest, ''), 'Sent an attachment'), 200) ELSE t.last_message END,
       last_message_at = GREATEST(t.last_message_at, h.at)
  FROM theirs h
 WHERE t.id = h.conversation_id
RETURNING t.id, t.subject, h.n AS messages_found, h.at AS latest_at, t.last_message;
