// Runnable tests for the Orders page laid out like Prexty's Online Orders page
// (lib/order-work): which tab an order is under, what its row says, the one
// thing to do next, which outlets it counts at, and what is kept of Prexty's row.
//
//   npx tsx scripts/order-work.test.mjs
//
// Zero-dependency, no database. Made-up orders. Exits non-zero if any check fails.

import {
  cleanBoard, workTab, workLabel, workTone, rowLabel, endingOf, isLate, oldestFirstUsually, nextStep, stageMoves, bulkStage, stageAsk,
  statusForStage, outletIds, handOutlet, outletColours, outletVerb, boardToKeep, dueOf,
} from '../lib/order-work.ts'
import { isAwaitingPayment, displayStatus } from '../lib/orders.ts'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const item = (over = {}) => ({ name: 'Test Plant', note: null, qty: 2, image: 'https://shop.example/img/tp1.jpg', held: false, gift: false, tag: null, back: false, ...over })
const rawBoard = (over = {}) => ({
  label: 'To pack', packer: null, held: false, gift: null, part: null, pay: 'Card (Stripe)', due: 0,
  next: { label: 'Start packing', ask: null, stage: 'processing', url: null }, till: null, exchange: 'https://prexty.example/pos?exchange=true&sale_id=9',
  outlets: [{ name: 'Somerton', colour: 1, bring: false, verb: 'Send from', items: [item()] }], ...over,
})
const px = (prexty = {}, over = {}) => ({
  id: 'o1', order_number: 'WEB-00041', sales_channel: 'prexty', external_order_id: '41', status: 'awaiting_shipment', payment_status: 'paid',
  shipping_method: 'Delivery', order_date: new Date().toISOString(), total: 59.9,
  metadata: { prexty: { stage: 'awaiting_fulfilment', next_stages: ['processing', 'ready_for_delivery', 'dispatched', 'completed'], admin_url: 'https://prexty.example/orders/41', ...prexty } }, ...over,
})
const woo = (over = {}) => ({ id: 'w1', order_number: '1042', sales_channel: 'woocommerce', status: 'awaiting_shipment', payment_status: 'paid', shipping_method: 'Flat rate', order_date: new Date().toISOString(), ...over })

console.log('Which tab')
{
  const at = (stage, over) => workTab(px({ stage }, over))
  ok(['awaiting_fulfilment', 'processing'].every(s => at(s) === 'pack'), 'to pack, and being packed: To pack')
  ok(['ready_for_collection', 'ready_for_delivery'].every(s => at(s) === 'ready') && at('dispatched') === 'sent', 'ready, and on the way')
  ok(at('pending_payment', { status: 'on_hold' }) === 'unpaid', 'a bank transfer not in yet: Waiting for payment, not On hold')
  ok(at('completed') === 'done' && at('cancelled') === 'done' && at('awaiting_fulfilment', { status: 'refunded' }) === 'done', 'completed, cancelled, refunded: Done')
  ok(at('awaiting_fulfilment', { status: 'on_hold' }) === 'hold' && at('dispatched', { status: 'on_hold' }) === 'sent', 'put on hold by the team in Colvy: On hold, until it has gone')
  // Marked collected in Colvy only (before this): Prexty still has it to pack.
  ok(at('awaiting_fulfilment', { status: 'shipped' }) === 'pack', 'Prexty says where a Prexty order is')
  ok(workTab(px({ stage: null })) === 'pack' && workTab(px({ stage: null }, { status: 'packed' })) === 'ready' && workTab(px({ stage: null }, { status: 'shipped' })) === 'done', 'a Prexty that doesn’t send its stage: Colvy’s status')
  ok(workTab({ sales_channel: 'pos', status: 'shipped' }) === 'pos' && workTab(woo({ pos_source: 'prexty', status: 'shipped' })) === 'pos', 'a register sale: In store')
  ok(workTab(woo()) === 'pack' && workTab(woo({ status: 'packed' })) === 'ready' && workTab(woo({ status: 'shipped' })) === 'done' && workTab(woo({ status: 'on_hold' })) === 'hold' && workTab(woo({ payment_status: 'pending' })) === 'unpaid', 'another store’s order, by its status')
  ok(workTab(woo(), { woocommerce: false }) === 'old' && workTab(woo({ status: 'shipped' }), { woocommerce: false }) === 'done' && workTab(woo(), {}) === 'pack' && workTab({ ...woo(), sales_channel: 'shopify' }, { woocommerce: false }) === 'pack', 'an open order of a store no longer connected: apart, so it doesn’t fill To pack')
  ok(endingOf(px({ stage: 'cancelled' })) === 'cancelled' && endingOf(px({}, { status: 'refunded' })) === 'refunded' && endingOf(px({ stage: 'completed' }, { status: 'shipped' })) === 'completed', 'how it ended')
}

console.log('Waiting for payment')
{
  const store = px({}, { payment_status: 'pending', status: 'click_and_collect' })
  ok(!isAwaitingPayment(store) && displayStatus(store) === 'click_and_collect', 'pay in store: packed before it’s paid, so it isn’t “awaiting payment”')
  ok(isAwaitingPayment(px({ stage: 'pending_payment' }, { status: 'on_hold', payment_status: 'pending' })), 'a bank transfer is')
  ok(!isAwaitingPayment(px({ stage: 'cancelled' }, { status: 'cancelled', payment_status: 'failed' })), 'a cancelled one isn’t')
  ok(isAwaitingPayment(woo({ payment_status: 'pending' })) && !isAwaitingPayment(woo()), 'WooCommerce and Shopify as before')
}

console.log('What the row says')
{
  const o = px({ stage: 'processing', board: cleanBoard(rawBoard({ label: 'Being packed', packer: 'Sam' })) })
  ok(rowLabel(o, 'pack') === 'Being packed · Sam', 'who is packing it')
  ok(rowLabel(px({ stage: 'processing', packed_by: 'Alex', board: cleanBoard(rawBoard({ label: 'Being packed' })) }), 'pack') === 'Being packed · Alex', '…also when it was started from Colvy')
  ok(rowLabel(px({ board: cleanBoard(rawBoard()) }), 'pack') === null && rowLabel(px({ board: cleanBoard(rawBoard()) }), 'all') === 'To pack', 'the tab already says “To pack”')
  ok(workLabel(px({ stage: 'ready_for_collection' }, { shipping_method: 'Click & Collect - Somerton' })) === 'Ready to collect' && workLabel(px({ stage: 'completed' }, { status: 'shipped' })) === 'Delivered', 'without Prexty’s own words: the same ones')
  ok(workLabel(woo({ status: 'shipped' })) === 'Sent' && workLabel(woo()) === 'To pack' && workLabel(woo({ status: 'cancelled' })) === 'Cancelled', 'other stores’ orders in the same words')
  ok(workLabel({ sales_channel: 'pos', status: 'shipped' }) === 'Sold' && workLabel({ sales_channel: 'pos', status: 'refunded' }) === 'Refunded', 'a register sale: sold, or refunded')
  ok(workTone(px({ stage: 'completed' }, { status: 'shipped' })) === 'good' && workTone(px({ stage: 'cancelled' }, { status: 'cancelled' })) === 'off' && workTone(px({ stage: 'pending_payment' }, { status: 'on_hold' })) === 'wait' && workTone(px()) === 'on', 'its colour')
  const old = new Date(Date.now() - 50 * 3600000).toISOString()
  ok(isLate(px({}, { order_date: old })) && !isLate(px()) && !isLate(px({ stage: 'dispatched' }, { order_date: old })), 'late after two days, until it’s gone')
  ok(dueOf(px({ board: cleanBoard(rawBoard({ due: 25, pay: 'Pay in store' })) })).due === 25, 'what’s left to pay')
  ok(oldestFirstUsually('pack') && oldestFirstUsually('ready') && !oldestFirstUsually('done') && !oldestFirstUsually('sent'), 'oldest first where there’s work to do')
}

console.log('The next step')
{
  const s = nextStep(px({ board: cleanBoard(rawBoard()) }))
  ok(s?.kind === 'stage' && s.stage === 'processing' && s.label === 'Start packing', 'Prexty’s own', s)
  const till = nextStep(px({ stage: 'ready_for_collection', board: cleanBoard(rawBoard({ next: { label: 'Take payment', ask: null, stage: null, url: 'https://prexty.example/pos?sale_id=9' } })) }))
  ok(till?.kind === 'link' && till.label === 'Take payment', 'done in Prexty: a link there', till)
  ok(nextStep(px({ stage: 'completed', board: cleanBoard(rawBoard({ next: null })) }, { status: 'shipped' })) === null, 'nothing left: no button')
  const f = nextStep(px({ stage: 'ready_for_collection', next_stages: ['completed'] }, { shipping_method: 'Click & Collect', order_number: 'WEB-7' }))
  ok(f?.kind === 'stage' && f.label === 'Mark collected' && f.ask === 'Has WEB-7 been collected?', 'before Prexty sends its row: from the stages it can move to', f)
  ok(nextStep(px({}, { status: 'on_hold' }))?.label === 'Take off hold' && nextStep(px({}, { status: 'on_hold' }))?.status === 'awaiting_shipment', 'on hold: take it off')
  ok(nextStep(woo())?.status === 'packed' && nextStep(woo({ status: 'packed' }))?.kind === 'open', 'a WooCommerce order: packed here, completed from its panel')
  ok(nextStep({ sales_channel: 'manual', status: 'packed', order_number: 'M-1' })?.status === 'shipped', 'one made in Colvy: sent here')
  ok(nextStep({ sales_channel: 'pos', status: 'shipped' }) === null, 'a register sale: nothing')
  ok(stageMoves(px()).map(m => m.label).join() === 'Being packed,Ready to send,On the way,Delivered', 'every stage it can still move to')
  ok(bulkStage(px(), 'ready') === 'ready_for_delivery' && bulkStage(px({ next_stages: ['ready_for_collection'] }), 'ready') === 'ready_for_collection' && bulkStage(px({ next_stages: ['processing'] }), 'completed') === null, 'several at once: each to its own “ready”, none where it can’t go')
  ok(stageAsk(px(), 'dispatched') === 'Has WEB-00041 been sent?' && stageAsk(px(), 'processing') === null, 'asked where the customer hears about it')
}

console.log('Colvy’s status for a stage')
{
  ok(statusForStage('ready_for_delivery', 'awaiting_shipment') === 'packed' && statusForStage('ready_for_collection', 'click_and_collect') === 'packed', 'ready: Packed')
  ok(statusForStage('dispatched', 'packed') === 'shipped' && statusForStage('completed', 'on_hold') === 'shipped', 'gone: Shipped')
  ok(statusForStage('processing', 'awaiting_shipment') === null && statusForStage('ready_for_delivery', 'on_hold') === null && statusForStage('completed', 'refunded') === null, 'otherwise left alone')
}

console.log('Which outlets')
{
  const two = cleanBoard(rawBoard({ outlets: [{ name: 'Somerton', colour: 1, verb: 'Send from', loc: 'L1', items: [item()] }, { name: 'Oakleigh', colour: 2, verb: 'Send from', loc: 'L2', items: [item({ name: 'Filter' })] }] }))
  const o = px({ board: two, auto_outlet: 'L1' }, { store_location_id: 'L1' })
  ok(outletIds(o).join() === 'L1,L2' && handOutlet(o) === null, 'sent from two: counts at both', outletIds(o))
  const byHand = { ...o, store_location_id: 'L3' }
  ok(outletIds(byHand).join() === 'L1,L2,L3' && handOutlet(byHand) === 'L3', 'given to another by the team in Colvy: there too', outletIds(byHand))
  ok(outletIds(woo({ store_location_id: 'L2' })).join() === 'L2' && outletIds(woo()).length === 0, 'another store’s order: its own outlet, or none')
  const c = outletColours([o], [{ id: 'L1' }, { id: 'L2' }, { id: 'L3' }])
  ok(c.L1 === 1 && c.L2 === 2 && c.L3 === 3, 'Prexty’s colours, then the ones left over', c)
  ok(outletVerb(woo({ shipping_method: 'Local pickup' })) === 'Collect at' && outletVerb(woo({ status: 'shipped' })) === 'Sent from' && outletVerb({ sales_channel: 'pos', status: 'shipped' }) === 'Sold at', 'collect at, sent from, sold at')
}

console.log('What is kept of Prexty’s row')
{
  ok(cleanBoard(null) === null && cleanBoard([]) === null && cleanBoard({ label: '' }) === null, 'nothing sent: nothing kept')
  const b = cleanBoard(rawBoard({
    label: 'x'.repeat(500), due: 'abc', gift: 'sky', part: 'refunded', till: 'javascript:alert(1)',
    next: { label: 'Open', stage: null, url: 'javascript:alert(1)' },
    outlets: [{ name: 'A', colour: 99, items: [item({ image: 'data:image/png;base64,AAAA', qty: '1.5', name: { a: 1 } })] }],
  }))
  ok(b.label.length === 60 && b.due === 0 && b.gift === null && b.part === 'refunded' && b.till === null && b.next === null, 'only safe values and web links', b)
  ok(b.outlets[0].colour === 6 && b.outlets[0].items[0].image === null && b.outlets[0].items[0].qty === 1.5 && b.outlets[0].items[0].name === 'Item', '…in its items too', b.outlets)
  const plain = cleanBoard(rawBoard())
  ok(boardToKeep(plain, false).outlets[0].items.length === 1 && boardToKeep(plain, true).outlets[0].items.length === 0 && boardToKeep(plain, true).outlets[0].name === 'Somerton', 'a finished order: its outlet, not its items again')
  const back = cleanBoard(rawBoard({ outlets: [{ name: 'Somerton', colour: 1, items: [item({ tag: 'Refunded', back: true })] }] }))
  ok(boardToKeep(back, true).outlets[0].items[0].tag === 'Refunded', 'unless something was refunded or swapped')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
