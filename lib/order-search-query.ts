// How the "Link to an order" search reads what was typed (app/api/orders/search).
// Pure, so it can be tested without a database.

/** What the query looks like, and how each store is searched for it. */
export function queryShape(raw: string) {
  const q = String(raw || '').trim()
  const digits = q.replace(/\D/g, '')
  const term = q.replace(/[%,()*]/g, ' ').replace(/\s+/g, ' ').trim()
  // An order or sale number with letters (OAK1094, WEB-00030, R49966) is not a
  // phone number, nor WooCommerce order 1094: matching its digits against
  // those filled the list with orders whose phone happened to contain "1094".
  // Phones and bare numbers only match a query that is all digits (and spaces,
  // brackets, + and -).
  const numericOnly = /^#?\s*\d+$/.test(q)
  const phoneLike = /^[\d\s()+.-]+$/.test(q)
  return {
    q, digits, term,
    numericOnly, phoneLike,
    hasLetters: /[a-z]/i.test(q),
    /** "Jo Citizen" → first name "Jo", last name "Citizen". */
    nameParts: term.includes(' ') ? [term.split(' ')[0], term.split(' ').slice(1).join(' ')] as [string, string] : null,
  }
}
