// Runnable tests for putting refunded Shopify items back in stock
// (lib/shopify-order-actions restockLines). Shopify refuses a restock without
// a location ("You need to set a location to restock items"), so each item
// gets one: where it's waiting to be sent (CANCEL) or where it was sent from
// (RETURN), else the shop's first active location.
//
//   npx tsx scripts/shopify-refund-restock.test.mjs
//
// Zero-dependency: a fake Shopify answers the GraphQL queries. Made-up order
// and locations. Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'

const { restockLines } = await import('../lib/shopify-order-actions.ts')

const SOM = 'gid://shopify/Location/1', OAK = 'gid://shopify/Location/2', WAREHOUSE = 'gid://shopify/Location/3'
const line = n => `gid://shopify/LineItem/${n}`
const fo = (status, loc, ids) => ({ status, assignedLocation: loc ? { location: { id: loc } } : null, lineItems: { nodes: ids.map(id => ({ lineItem: { id: line(id) } })) } })

// A fake Shopify: the order's lines and fulfillment orders, and its locations.
const shopify = (order, locations = [{ id: WAREHOUSE, isActive: true }]) => {
  const calls = []
  return {
    calls,
    async gql(query, vars) {
      calls.push(/Locations/.test(query) ? 'locations' : 'order')
      if (/Locations/.test(query)) return { data: { locations: { nodes: locations } }, errors: [] }
      return { data: { order }, errors: [] }
    },
  }
}

console.log('Not sent yet')
{
  const svc = shopify({ lineItems: { nodes: [{ id: line(10), unfulfilledQuantity: 1 }] }, fulfillmentOrders: { nodes: [fo('OPEN', OAK, [10])] } })
  const [r] = await restockLines(svc, '555', [{ lineItemId: line(10), quantity: 1 }])
  ok(r.restockType === 'CANCEL' && r.locationId === OAK, 'cancelled back into stock where it’s waiting to be sent', r)
  ok(svc.calls.join() === 'order', 'one question to Shopify', svc.calls)
}

console.log('Sent')
{
  // Sent from Somerton; the rest of the order waits at Oakleigh.
  const svc = shopify({
    lineItems: { nodes: [{ id: line(20), unfulfilledQuantity: 0 }, { id: line(21), unfulfilledQuantity: 1 }] },
    fulfillmentOrders: { nodes: [fo('CLOSED', SOM, [20]), fo('OPEN', OAK, [21])] },
  })
  const [a, b] = await restockLines(svc, '555', [{ lineItemId: line(20), quantity: 1 }, { lineItemId: line(21), quantity: 1 }])
  ok(a.restockType === 'RETURN' && a.locationId === SOM, 'returned to where it was sent from', a)
  ok(b.restockType === 'CANCEL' && b.locationId === OAK, 'the one still waiting: cancelled at its own location', b)
}

console.log('Partly sent')
{
  const svc = shopify({ lineItems: { nodes: [{ id: line(30), unfulfilledQuantity: 1 }] }, fulfillmentOrders: { nodes: [fo('CLOSED', SOM, [30]), fo('OPEN', OAK, [30])] } })
  const [r] = await restockLines(svc, '555', [{ lineItemId: line(30), quantity: 2 }])
  ok(r.restockType === 'RETURN' && r.locationId === SOM, 'more than is waiting: a return, to where it was sent from', r)
}

console.log('No location on the order')
{
  const svc = shopify({ lineItems: { nodes: [{ id: line(40), unfulfilledQuantity: 1 }] }, fulfillmentOrders: { nodes: [fo('OPEN', null, [40])] } },
    [{ id: SOM, isActive: false }, { id: WAREHOUSE, isActive: true }])
  const [r] = await restockLines(svc, '555', [{ lineItemId: line(40), quantity: 1 }])
  ok(r.locationId === WAREHOUSE && svc.calls.join() === 'order,locations', 'the shop’s first active location', { r, calls: svc.calls })
  const none = shopify({ lineItems: { nodes: [] }, fulfillmentOrders: { nodes: [] } }, [])
  const [n] = await restockLines(none, '555', [{ lineItemId: line(41), quantity: 1 }])
  ok(!('locationId' in n) && n.restockType === 'RETURN', 'none at all: left to Shopify to say', n)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
