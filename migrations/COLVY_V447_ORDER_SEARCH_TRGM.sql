-- ============================================================
-- COLVY V447 — INDEXES FOR "LINK TO AN ORDER" SEARCH
--
-- The order search (Tasks → Link to an order; app/api/orders/search) matches
-- '%term%' with ILIKE on order numbers, customer names and emails. A leading
-- wildcard can't use a normal b-tree index, so on a business with tens of
-- thousands of orders each of those lookups read every one of its orders.
-- Item names already have one (order_items.product_name, V394).
--
-- Trigram (pg_trgm) GIN indexes serve ILIKE '%term%' directly. The search
-- works without them, just slower on large stores.
--
-- HOW TO RUN
-- CREATE INDEX CONCURRENTLY builds without blocking writes (orders keep
-- arriving), but it cannot run inside a transaction block. In the Supabase
-- SQL editor, run each statement ON ITS OWN (highlight one, Run). Each may
-- take a minute on a large table. Safe to re-run.
-- ============================================================

create extension if not exists pg_trgm;

-- Shopify orders and Prexty's own sales and online orders (OAK1094, WEB-00030).
create index concurrently if not exists orders_order_number_trgm_idx
  on public.orders using gin (order_number gin_trgm_ops);

create index concurrently if not exists orders_customer_name_trgm_idx
  on public.orders using gin (customer_name gin_trgm_ops);

create index concurrently if not exists orders_customer_email_trgm_idx
  on public.orders using gin (customer_email gin_trgm_ops);

-- WooCommerce orders: the customer's email, their billing name, and the
-- number of a Prexty sale copied into WooCommerce (R49966).
create index concurrently if not exists woo_orders_customer_email_trgm_idx
  on public.woocommerce_orders using gin (customer_email gin_trgm_ops);

create index concurrently if not exists woo_orders_first_name_trgm_idx
  on public.woocommerce_orders using gin ((billing->>'first_name') gin_trgm_ops);

create index concurrently if not exists woo_orders_last_name_trgm_idx
  on public.woocommerce_orders using gin ((billing->>'last_name') gin_trgm_ops);

create index concurrently if not exists woo_orders_pos_sale_id_trgm_idx
  on public.woocommerce_orders using gin (pos_sale_id gin_trgm_ops);

-- Confirm (all seven listed, indisvalid = true):
--   select c.relname, i.indisvalid
--   from pg_index i join pg_class c on c.oid = i.indexrelid
--   where c.relname in ('orders_order_number_trgm_idx', 'orders_customer_name_trgm_idx',
--     'orders_customer_email_trgm_idx', 'woo_orders_customer_email_trgm_idx',
--     'woo_orders_first_name_trgm_idx', 'woo_orders_last_name_trgm_idx',
--     'woo_orders_pos_sale_id_trgm_idx');
-- If one shows indisvalid = false (the build was interrupted), drop it
-- (drop index concurrently <name>;) and run its create statement again.
--
-- ── Rollback ───────────────────────────────────────────────
-- drop index concurrently if exists orders_order_number_trgm_idx;  (and so on)
