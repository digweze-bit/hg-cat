import { supabase } from './supabase'

// Client credit: money received over an invoice's total, held for later
// purchases. See supabase/client_credits.sql for how it is recorded.

const round2 = n => Math.round(n * 100) / 100

// What is left is never stored: it is the amount less the payments that used it
function withBalance(c) {
  const uses = (c.payments || [])
    .filter(p => Number(p.amount) > 0)
    .sort((a, b) => String(a.paid_at || '').localeCompare(String(b.paid_at || '')))
  const used = round2(uses.reduce((s, p) => s + Number(p.amount), 0))
  return { ...c, uses, used, balance: round2(Number(c.amount) - used) }
}

// Never cached: a stale credit could be promised to a client twice
export async function fetchClientCredits(clientId) {
  const PAGE = 1000
  let all = []
  for (;;) {
    let q = supabase.from('client_credits')
      .select('*, clients(name, prefix, company, email, phone, phone_mobile), source:invoices!client_credits_source_invoice_id_fkey(invoice_number), payments(id, amount, currency, paid_at, invoice_id, invoices(invoice_number))')
      .order('received_on').order('id').range(all.length, all.length + PAGE - 1)
    if (clientId) q = q.eq('client_id', clientId)
    const { data, error } = await q
    if (error) throw error
    all = all.concat(data)
    if (data.length < PAGE) return all.map(withBalance)
  }
}

// Unused credit as [currency, amount] pairs, never added across currencies
export function creditTotals(credits) {
  const totals = {}
  credits.forEach(c => { if (c.balance > 0) totals[c.currency] = round2((totals[c.currency] || 0) + c.balance) })
  return Object.entries(totals).sort((a, b) => a[0].localeCompare(b[0]))
}

// How much an issued invoice has been paid over its total, 0 if it hasn't
export function overpaidBy(inv) {
  if (['draft', 'cancelled'].includes(inv.status)) return 0
  const over = round2(Number(inv.amount_paid || 0) - Number(inv.total || 0))
  return over >= 0.01 ? over : 0
}

// How a payment line reads on screen, invoices and statements
export function paymentMethodLabel(p) {
  if (!p.credit_id) return p.method
  return Number(p.amount) < 0 ? 'moved to client credit' : 'client credit'
}
