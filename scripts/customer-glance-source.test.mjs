// Runnable tests for the order marks in the customer summary (the "$180 ·
// 2 orders · Returning" popover in a conversation's header,
// components/inbox/CustomerGlance orderSource): a Prexty online store order
// gets Prexty's mark, not WooCommerce's (it carries a woo_order_id too), and
// a register sale, or WooCommerce's copy of one, is "in store".
//
//   npx tsx scripts/customer-glance-source.test.mjs
//
// Zero-dependency, made-up orders. Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-only'
const { orderSource } = await import('../components/inbox/CustomerGlance.tsx')

console.log('Which mark each order gets')
ok(orderSource({ woo_order_id: 'prexty-24', order_number: 'WEB-00024', _channel: 'prexty' })?.kind === 'prexty', 'a Prexty online store order: Prexty')
ok(orderSource({ woo_order_id: 'pos-9051', order_number: 'R51621', _channel: 'prexty', pos_source: 'prexty', pos_sale_id: 'R51621' })?.kind === 'in_store', 'a Prexty register sale: in store')
ok(orderSource({ woo_order_id: 133382, order_number: '133382', pos_source: 'prexty', pos_sale_id: 'R51700' })?.saleId === 'R51700', 'WooCommerce’s copy of a register sale (its columns): in store, with the receipt')
ok(orderSource({ woo_order_id: 133383, meta_data: [{ key: '_prexty_source', value: 'pos' }, { key: '_prexty_sale_id', value: 'R51701' }] })?.kind === 'in_store', '…or only its Prexty tags: in store')
ok(orderSource({ woo_order_id: 133384, order_number: '133384' })?.kind === 'woocommerce', 'a WooCommerce web order: WooCommerce')
ok(orderSource({ woo_order_id: 'shopify-1044', _channel: 'shopify' })?.kind === 'shopify', 'a Shopify order: Shopify')
ok(orderSource({ id: 'x', order_number: 'M-1' }) === null, 'anything else: no mark')

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
