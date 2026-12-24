import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase, fetchAll } from '../lib/supabase'
import { cacheInvalidate } from '../lib/cache'
import { auditLog } from '../lib/audit'
import { CURRENCIES, formatAmount, fetchLiveRates } from '../lib/currencies'
import { newVoucherCode, withBalance, printVouchers, downloadVoucherPDF, voucherCardSVG, CARD_FONTS, today, fmtDate } from '../lib/giftVouchers'
import { useAuth } from '../components/AuthProvider'
import { InvoiceModal } from './Sales'

const FILTERS = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'unsold', label: 'Unsold', match: v => v.state === 'unsold' },
  { id: 'active', label: 'Sold, to redeem', match: v => ['sold', 'part-used'].includes(v.state) },
  { id: 'redeemed', label: 'Redeemed', match: v => v.state === 'redeemed' },
  { id: 'closed', label: 'Expired or void', match: v => ['expired', 'cancelled', 'void'].includes(v.state) },
]
const STATES = {
  unsold:      ['Unsold', 'badge-gray'],
  sold:        ['Sold', 'badge-blue'],
  'part-used': ['Part used', 'badge-amber'],
  redeemed:    ['Redeemed', 'badge-green'],
  expired:     ['Expired', 'badge-red'],
  cancelled:   ['Invoice cancelled', 'badge-red'],
  void:        ['Void', 'badge-red'],
}
const METHODS = ['transfer', 'cash', 'card', 'cheque', 'crypto', 'other']
const SELECT = '*, clients(name), sale_invoice:invoices!gift_vouchers_sale_invoice_id_fkey(id,invoice_number,status,amount_paid,balance_due,due_date), payments(id,amount,paid_at,invoice_id,invoices(invoice_number,clients(name)))'

// Money actually received for a card, and what is still owed on its invoice
const taken = v => v.sale_invoice ? Number(v.sale_invoice.amount_paid) : Number(v.sold_amount || 0)
const owed = v => v.sale_invoice && v.sale_invoice.status !== 'cancelled' ? Math.max(0, Number(v.sale_invoice.balance_due)) : 0

const buyerName = v => v.clients?.name || v.sold_to_name || ''

function StateBadge({ state }) {
  const [label, cls] = STATES[state]
  return <span className={`badge ${cls}`}>{label}</span>
}

// Totals per currency, never added across currencies
function sumByCurrency(rows, value) {
  const t = {}
  rows.forEach(v => { t[v.currency] = (t[v.currency] || 0) + value(v) })
  const parts = Object.entries(t).map(([c, n]) => formatAmount(n, c))
  return parts.length ? parts.join(' + ') : formatAmount(0)
}

export default function GiftVouchers() {
  const { user } = useAuth()
  const [vouchers, setVouchers] = useState([])
  const [clients, setClients] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [openId, setOpenId] = useState(null)

  async function load() {
    try {
      const rows = await fetchAll('gift_vouchers', { select: SELECT, order: 'id', cache: false })
      setVouchers(rows.map(withBalance).sort((a, b) => b.created_at.localeCompare(a.created_at) || a.code.localeCompare(b.code)))
      setError('')
    } catch (err) {
      setError('Could not load vouchers: ' + err.message)
    } finally { setLoading(false) }
  }

  useEffect(() => {
    load()
    fetchAll('clients', { select: 'id,name', order: 'name', cache: false }).then(setClients).catch(() => {})
  }, [])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    const bare = q.replace(/[^a-z0-9]/g, '')
    const { match } = FILTERS.find(f => f.id === filter)
    return vouchers.filter(v => match(v) && (!q ||
      (bare && v.code.toLowerCase().replace(/-/g, '').includes(bare)) ||
      buyerName(v).toLowerCase().includes(q) ||
      v.recipient_name?.toLowerCase().includes(q)))
  }, [vouchers, filter, search])

  const open = vouchers.find(v => v.id === openId)

  if (loading) return <div style={{ color:'var(--muted)' }}>Loading vouchers{'\u2026'}</div>

  const active = vouchers.filter(FILTERS[2].match)
  const sold = vouchers.filter(v => v.status === 'sold')
  const stats = [
    ['Unredeemed value', sumByCurrency(active, v => v.balance)],
    ['Received for cards', sumByCurrency(sold, taken)],
    ['Owed on card invoices', sumByCurrency(sold.filter(v => owed(v) > 0), owed)],
    ['Unsold vouchers', vouchers.filter(FILTERS[1].match).length],
  ]

  return (
    <div>
      <div className="page-header flex items-center justify-between" style={{ gap:12, flexWrap:'wrap' }}>
        <div>
          <h1 className="page-title">Gift vouchers</h1>
          <div className="page-subtitle">Take payment when you sell a card, or invoice the client and let them pay later.</div>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}>Generate vouchers</button>
      </div>

      {error && <div role="alert" style={{ color:'var(--red)', marginBottom:16 }}>{error}</div>}

      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))', gap:14, marginBottom:20 }}>
        {stats.map(([label, value]) => (
          <div key={label} className="card" style={{ padding:'16px 18px' }}>
            <div style={{ fontSize:12, color:'var(--muted)', marginBottom:4 }}>{label}</div>
            <div style={{ fontSize:20, fontVariantNumeric:'tabular-nums' }}>{value}</div>
          </div>
        ))}
      </div>

      <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', marginBottom:14 }}>
        <input className="form-input" style={{ maxWidth:280 }} aria-label="Search vouchers"
          placeholder="Code, buyer or recipient" value={search} onChange={e => setSearch(e.target.value)} />
        {FILTERS.map(f => (
          <button key={f.id} className={`btn btn-sm ${filter === f.id ? 'btn-primary' : 'btn-outline'}`}
            aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
        {shown.length > 1 && (
          <button className="btn btn-ghost btn-sm" style={{ marginLeft:'auto' }} onClick={() => printVouchers(shown)}>
            Print these {shown.length}
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <div className="card" style={{ padding:32, textAlign:'center', color:'var(--muted)' }}>
          {vouchers.length === 0 ? 'No vouchers yet. Generate one to get started.' : 'No vouchers match.'}
        </div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Code</th><th>Status</th><th style={{ textAlign:'right' }}>Value</th><th style={{ textAlign:'right' }}>Balance</th>
              <th>Buyer</th><th>Recipient</th><th>Expires</th>
            </tr></thead>
            <tbody>
              {shown.map(v => (
                <tr key={v.id} style={{ cursor:'pointer' }} onClick={() => setOpenId(v.id)}>
                  <td><button style={{ background:'none', border:'none', padding:0, font:'inherit', fontWeight:500, color:'inherit', cursor:'pointer', whiteSpace:'nowrap' }}>{v.code}</button></td>
                  <td><StateBadge state={v.state} />{owed(v) > 0 && <div style={{ fontSize:11, color:'var(--amber)', marginTop:3, whiteSpace:'nowrap' }}>Invoice unpaid</div>}</td>
                  <td style={{ textAlign:'right', whiteSpace:'nowrap' }}>{formatAmount(v.amount, v.currency)}</td>
                  <td style={{ textAlign:'right', whiteSpace:'nowrap' }}>{v.status === 'sold' ? formatAmount(v.balance, v.currency) : '\u2013'}</td>
                  <td>{buyerName(v) || '\u2013'}</td>
                  <td>{v.recipient_name || '\u2013'}</td>
                  <td style={{ whiteSpace:'nowrap' }}>{fmtDate(v.expires_on) || 'No expiry'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <GenerateModal userId={user?.id} onClose={() => setCreating(false)}
          onCreated={async rows => { await load(); setCreating(false); if (rows.length === 1) setOpenId(rows[0].id); else setFilter('unsold') }} />
      )}
      {open && <VoucherModal key={open.id} voucher={open} clients={clients} userId={user?.id} onClose={() => setOpenId(null)} onChange={load} />}
    </div>
  )
}

function GenerateModal({ userId, onClose, onCreated }) {
  const [form, setForm] = useState({ amount:'', currency:'NGN', quantity:1, expires_on:'', recipient_name:'' })
  const [saving, setSaving] = useState(false)
  const set = key => e => setForm(f => ({ ...f, [key]: e.target.value }))

  async function generate() {
    const amount = Number(form.amount), qty = Number(form.quantity)
    if (!(amount > 0)) return alert('Enter the voucher amount')
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) return alert('Generate between 1 and 100 vouchers at a time')
    if (form.expires_on && form.expires_on < today()) return alert('The expiry date is in the past')
    setSaving(true)
    try {
      const { data, error } = await supabase.from('gift_vouchers').insert(Array.from({ length: qty }, () => ({
        code: newVoucherCode(), amount, currency: form.currency,
        expires_on: form.expires_on || null, recipient_name: form.recipient_name.trim() || null,
        created_by: userId,
      }))).select('id,code')
      if (error) throw error
      data.forEach(v => auditLog('voucher.created', { entityType:'gift_voucher', entityId:v.id, entityLabel:v.code, metadata:{ amount, currency:form.currency } }))
      await onCreated(data)
    } catch (err) {
      alert('Could not generate vouchers: ' + err.message)
      setSaving(false)
    }
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-md" role="dialog" aria-label="Generate vouchers">
        <div className="modal-header">
          <div className="modal-title">Generate vouchers</div>
          <button className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose}>{'\u2715'}</button>
        </div>
        <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:14 }}>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Amount</span>
              <input className="form-input" type="number" min="0" step="any" autoFocus value={form.amount} onChange={set('amount')} /></label>
            <label className="form-group"><span className="form-label">Currency</span>
              <select className="form-select" value={form.currency} onChange={set('currency')}>
                {CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code}</option>)}
              </select></label>
          </div>
          <div className="form-row">
            <label className="form-group"><span className="form-label">How many</span>
              <input className="form-input" type="number" min="1" max="100" value={form.quantity} onChange={set('quantity')} /></label>
            <label className="form-group"><span className="form-label">Expires (optional)</span>
              <input className="form-input" type="date" min={today()} value={form.expires_on} onChange={set('expires_on')} /></label>
          </div>
          <label className="form-group"><span className="form-label">Recipient (optional)</span>
            <input className="form-input" value={form.recipient_name} onChange={set('recipient_name')} /></label>
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={saving} onClick={generate}>{saving ? 'Generating\u2026' : 'Generate'}</button>
        </div>
      </div>
    </div>
  )
}

function VoucherModal({ voucher: v, clients, userId, onClose, onChange }) {
  const navigate = useNavigate()
  const [panel, setPanel] = useState(null) // 'sell' | 'redeem' | 'edit'
  const [busy, setBusy] = useState(false)

  async function run(action, work) {
    setBusy(true)
    try {
      const { error } = await work()
      if (error) throw error
      auditLog(action, { entityType:'gift_voucher', entityId:v.id, entityLabel:v.code })
      await onChange()
      return true
    } catch (err) {
      alert('Failed: ' + err.message)
      return false
    } finally { setBusy(false) }
  }
  const update = fields => supabase.from('gift_vouchers').update(fields).eq('id', v.id)

  const used = v.payments.length > 0
  const canRedeem = ['sold', 'part-used'].includes(v.state)

  async function undoSale() {
    if (!confirm(`Undo the sale of ${v.code}? The buyer and payment details will be cleared${v.sale_invoice ? `, and invoice ${v.sale_invoice.invoice_number} will be cancelled` : ''}.`)) return
    await run('voucher.sale_undone', () => supabase.rpc('undo_voucher_sale', { p_voucher: v.id }))
    cacheInvalidate('invoices')
  }
  async function sell({ invoice, ...fields }) {
    const ok = await run(invoice ? 'voucher.invoiced' : 'voucher.sold', async () => {
      if (!invoice) return update({ ...fields, status:'sold', sold_by:userId })
      const rate = v.currency === 'NGN' ? 1 : (await fetchLiveRates())[v.currency]
      return supabase.rpc('sell_voucher_on_invoice', {
        p_voucher: v.id, p_client: fields.sold_to_client_id, p_amount: fields.sold_amount, p_issue: fields.sold_on,
        p_due: invoice.due_date, p_rate: rate, p_recipient: fields.recipient_name,
      })
    })
    if (invoice) cacheInvalidate('invoices')
    if (ok) setPanel(null)
  }
  const [making, setMaking] = useState(false)
  async function download() {
    setMaking(true)
    try { await downloadVoucherPDF(v) }
    catch (err) { alert('Could not make the PDF: ' + err.message) }
    finally { setMaking(false) }
  }
  const openInvoice = id => navigate('/admin/sales', { state:{ openInvoiceId:id } })

  async function voidVoucher() {
    if (!confirm(`Void ${v.code}? It can no longer be sold or redeemed.`)) return
    await run('voucher.voided', () => update({ status:'void' }))
  }
  async function remove() {
    if (!confirm(`Permanently delete ${v.code}? This cannot be undone.`)) return
    if (await run('voucher.deleted', () => supabase.from('gift_vouchers').delete().eq('id', v.id))) onClose()
  }
  async function undoRedemption(p) {
    if (!confirm(`Take ${formatAmount(p.amount, v.currency)} off invoice ${p.invoices?.invoice_number} and put it back on the voucher?`)) return
    await run('voucher.redemption_undone', () => supabase.from('payments').delete().eq('id', p.id))
    cacheInvalidate('invoices')
  }

  const facts = [
    ['Value', formatAmount(v.amount, v.currency)],
    v.status === 'sold' && ['Balance', formatAmount(v.balance, v.currency)],
    ['Expires', fmtDate(v.expires_on) || 'No expiry'],
    v.recipient_name && ['Recipient', v.recipient_name],
    v.sold_on && ['Buyer', buyerName(v) || 'Not recorded'],
    v.sold_on && ['Sold', `${fmtDate(v.sold_on)} for ${formatAmount(v.sold_amount, v.currency)}${v.sold_method ? ', ' + v.sold_method : ''}${v.sold_reference ? ', ref ' + v.sold_reference : ''}`],
    v.sale_invoice && ['Invoice', <>
      <button style={{ background:'none', border:'none', padding:0, font:'inherit', textDecoration:'underline', color:'inherit', cursor:'pointer' }}
        onClick={() => openInvoice(v.sale_invoice.id)}>{v.sale_invoice.invoice_number}</button>
      {v.sale_invoice.status === 'cancelled' ? ', cancelled' : owed(v) > 0
        ? `, ${formatAmount(owed(v), v.currency)} unpaid${v.sale_invoice.due_date ? ', due ' + fmtDate(v.sale_invoice.due_date) : ''}` : ', paid'}
    </>],
    v.notes && ['Notes', v.notes],
  ].filter(Boolean)

  if (panel === 'redeem') return (
    <RedeemModal voucher={v} userId={userId} onClose={() => setPanel(null)}
      onDone={async () => { await onChange(); setPanel(null) }} />
  )

  return (
    <div className="modal-overlay">
      <div className="modal modal-md" role="dialog" aria-label={`Voucher ${v.code}`}>
        <div className="modal-header">
          <div style={{ display:'flex', alignItems:'center', gap:10 }}>
            <div className="modal-title">{v.code}</div><StateBadge state={v.state} />
          </div>
          <button className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose}>{'\u2715'}</button>
        </div>
        {panel === 'sell' ? (
          <SellForm voucher={v} clients={clients} busy={busy} onCancel={() => setPanel(null)}
            onSave={sell} />
        ) : panel === 'edit' ? (
          <EditForm voucher={v} busy={busy} onCancel={() => setPanel(null)}
            onSave={async fields => { if (await run('voucher.updated', () => update(fields))) setPanel(null) }} />
        ) : (
          <>
            <div className="modal-body">
              <link rel="stylesheet" href={CARD_FONTS} />
              {/* Same drawing that prints; voucherCardSVG escapes its values */}
              <div style={{ maxWidth:420, margin:'0 auto 20px', boxShadow:'var(--shadow)' }} dangerouslySetInnerHTML={{ __html: voucherCardSVG(v) }} />
              <dl style={{ display:'grid', gridTemplateColumns:'100px 1fr', gap:'8px 14px', fontSize:13 }}>
                {facts.map(([k, val]) => [
                  <dt key={k} style={{ color:'var(--muted)' }}>{k}</dt>,
                  <dd key={k + 'v'} style={{ whiteSpace:'pre-line', overflowWrap:'anywhere' }}>{val}</dd>,
                ])}
              </dl>
              {used && (
                <div style={{ marginTop:20 }}>
                  <div style={{ fontWeight:500, marginBottom:6 }}>Redeemed on</div>
                  {v.payments.map(p => (
                    <div key={p.id} style={{ display:'flex', gap:12, alignItems:'center', padding:'8px 0', borderTop:'1px solid var(--line-soft)', fontSize:13 }}>
                      <div style={{ flex:1, minWidth:0 }}>
                        <button style={{ background:'none', border:'none', padding:0, font:'inherit', textDecoration:'underline', color:'inherit', cursor:'pointer' }}
                          onClick={() => openInvoice(p.invoice_id)}>{p.invoices?.invoice_number}</button>
                        <div style={{ color:'var(--muted)', fontSize:12 }}>{[p.invoices?.clients?.name, fmtDate(p.paid_at)].filter(Boolean).join(', ')}</div>
                      </div>
                      <div>{formatAmount(p.amount, v.currency)}</div>
                      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => undoRedemption(p)}>Undo</button>
                    </div>
                  ))}
                </div>
              )}
              {v.state === 'cancelled' && <div style={{ marginTop:16, fontSize:13, color:'var(--red)' }}>The invoice for this card was cancelled, so it can{'\u2019'}t be redeemed.</div>}
              {v.state === 'expired' && <div style={{ marginTop:16, fontSize:13, color:'var(--red)' }}>This voucher has expired. To accept it anyway, edit it and extend the expiry date.</div>}
            </div>
            <div className="modal-footer" style={{ flexWrap:'wrap' }}>
              <div style={{ display:'flex', gap:4, marginRight:'auto', flexWrap:'wrap' }}>
                {v.status !== 'void' && <button className="btn btn-ghost btn-sm" onClick={() => setPanel('edit')}>Edit</button>}
                {v.status === 'sold' && !used && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={undoSale}>Undo sale</button>}
                {v.status !== 'void' && !used && !v.sale_invoice && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={voidVoucher}>Void</button>}
                {v.status === 'unsold' && <button className="btn btn-ghost btn-sm" style={{ color:'var(--red)' }} disabled={busy} onClick={remove}>Delete</button>}
              </div>
              {v.status !== 'void' && <button className="btn btn-outline" onClick={() => printVouchers([v])}>Print</button>}
              {v.status !== 'void' && <button className="btn btn-outline" disabled={making} onClick={download}>{making ? 'Preparing\u2026' : 'Download PDF'}</button>}
              {v.status === 'unsold' && <button className="btn btn-primary" onClick={() => setPanel('sell')}>Sell</button>}
              {canRedeem && <button className="btn btn-primary" onClick={() => setPanel('redeem')}>Redeem</button>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function SellForm({ voucher: v, clients, busy, onCancel, onSave }) {
  const [buyer, setBuyer] = useState('')
  const [clientId, setClientId] = useState(null)
  const [onInvoice, setOnInvoice] = useState(false)
  const [form, setForm] = useState({
    sold_amount: String(v.amount), sold_method:'transfer', sold_on: today(), sold_reference:'', due_date:'', recipient_name: v.recipient_name || '',
  })
  const set = key => e => setForm(f => ({ ...f, [key]: e.target.value }))
  const q = buyer.trim().toLowerCase()
  const matches = q && !clientId ? clients.filter(c => c.name?.toLowerCase().includes(q)).slice(0, 6) : []

  function save() {
    if (!q) return alert('Enter who bought the voucher')
    if (onInvoice && !clientId) return alert('Pick the client from the list so the invoice can be raised. Add new clients on the Clients page first.')
    if (onInvoice && !(Number(form.sold_amount) > 0)) return alert('Enter the amount to invoice')
    if (onInvoice && form.due_date && form.due_date < form.sold_on) return alert('The due date is before the invoice date')
    if (form.sold_amount === '' || !(Number(form.sold_amount) >= 0)) return alert('Enter the amount paid')
    if (!form.sold_on) return alert('Enter the sale date')
    onSave({
      invoice: onInvoice ? { due_date: form.due_date || null } : null,
      sold_to_client_id: clientId, sold_to_name: buyer.trim(),
      sold_amount: Number(form.sold_amount), sold_method: form.sold_method, sold_on: form.sold_on,
      sold_reference: form.sold_reference.trim() || null, recipient_name: form.recipient_name.trim() || null,
    })
  }

  return (
    <>
      <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:14 }}>
        <div>
          <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
            {[[false, 'Receive payment now'], [true, 'Invoice, pay later']].map(([value, label]) => (
              <button key={label} className={`btn btn-sm ${onInvoice === value ? 'btn-primary' : 'btn-outline'}`}
                aria-pressed={onInvoice === value} onClick={() => setOnInvoice(value)}>{label}</button>
            ))}
          </div>
          {onInvoice && <div style={{ fontSize:12, color:'var(--muted)', marginTop:8 }}>Raises an invoice for the card. The card can be used straight away, before the invoice is paid.</div>}
        </div>
        <div>
          <label className="form-group"><span className="form-label">{onInvoice ? 'Client' : 'Buyer'}</span>
            <input className="form-input" autoFocus placeholder={onInvoice ? 'Search clients' : 'Search clients or type a name'} value={buyer}
              onChange={e => { setBuyer(e.target.value); setClientId(null) }} /></label>
          {clientId && <div style={{ fontSize:12, color:'var(--green)', marginTop:4 }}>Linked to client record</div>}
          {matches.length > 0 && (
            <div style={{ border:'1px solid var(--line)', borderRadius:3, marginTop:4 }}>
              {matches.map(c => (
                <button key={c.id} onClick={() => { setBuyer(c.name); setClientId(c.id) }}
                  style={{ display:'block', width:'100%', textAlign:'left', background:'none', border:'none', borderBottom:'1px solid var(--line-soft)', padding:'8px 12px', font:'inherit', fontSize:13, cursor:'pointer' }}>{c.name}</button>
              ))}
            </div>
          )}
        </div>
        <div className="form-row">
          <label className="form-group"><span className="form-label">{onInvoice ? 'Amount to invoice' : 'Amount paid'} ({v.currency})</span>
            <input className="form-input" type="number" min="0" step="any" value={form.sold_amount} onChange={set('sold_amount')} /></label>
          {onInvoice ? <label className="form-group"><span className="form-label">Due date (optional)</span>
            <input className="form-input" type="date" min={form.sold_on} value={form.due_date} onChange={set('due_date')} /></label>
          : <label className="form-group"><span className="form-label">Method</span>
            <select className="form-select" value={form.sold_method} onChange={set('sold_method')}>
              {METHODS.map(m => <option key={m} value={m}>{m[0].toUpperCase() + m.slice(1)}</option>)}
            </select></label>}
        </div>
        <div className="form-row">
          <label className="form-group"><span className="form-label">{onInvoice ? 'Invoice date' : 'Date'}</span>
            <input className="form-input" type="date" value={form.sold_on} onChange={set('sold_on')} /></label>
          {!onInvoice && <label className="form-group"><span className="form-label">Payment reference (optional)</span>
            <input className="form-input" value={form.sold_reference} onChange={set('sold_reference')} /></label>}
        </div>
        <label className="form-group"><span className="form-label">Recipient (optional)</span>
          <input className="form-input" value={form.recipient_name} onChange={set('recipient_name')} /></label>
      </div>
      <div className="modal-footer">
        <button className="btn btn-outline" onClick={onCancel}>Back</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving\u2026' : onInvoice ? 'Create invoice' : 'Record sale'}</button>
      </div>
    </>
  )
}

function EditForm({ voucher: v, busy, onCancel, onSave }) {
  const [form, setForm] = useState({
    amount: String(v.amount), expires_on: v.expires_on || '', recipient_name: v.recipient_name || '', notes: v.notes || '',
  })
  const set = key => e => setForm(f => ({ ...f, [key]: e.target.value }))
  const unsold = v.status === 'unsold'

  function save() {
    if (unsold && !(Number(form.amount) > 0)) return alert('Enter the voucher amount')
    onSave({
      ...(unsold ? { amount: Number(form.amount) } : {}),
      expires_on: form.expires_on || null, recipient_name: form.recipient_name.trim() || null,
      notes: form.notes.trim() || null,
    })
  }

  return (
    <>
      <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:14 }}>
        <div className="form-row">
          <label className="form-group"><span className="form-label">Amount ({v.currency})</span>
            <input className="form-input" type="number" min="0" step="any" disabled={!unsold} value={form.amount} onChange={set('amount')} /></label>
          <label className="form-group"><span className="form-label">Expires (optional)</span>
            <input className="form-input" type="date" value={form.expires_on} onChange={set('expires_on')} /></label>
        </div>
        <label className="form-group"><span className="form-label">Recipient (optional)</span>
          <input className="form-input" value={form.recipient_name} onChange={set('recipient_name')} /></label>
        <label className="form-group"><span className="form-label">Internal notes (optional)</span>
          <textarea className="form-textarea" value={form.notes} onChange={set('notes')} /></label>
      </div>
      <div className="modal-footer">
        <button className="btn btn-outline" onClick={onCancel}>Back</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving\u2026' : 'Save'}</button>
      </div>
    </>
  )
}

// Raise a new invoice (or pick one still owing) and pay it from the voucher
function RedeemModal({ voucher: v, userId, onClose, onDone }) {
  const [invoices, setInvoices] = useState(null)
  const [search, setSearch] = useState('')
  const [invoice, setInvoice] = useState(null)
  const [amount, setAmount] = useState('')
  const [rates, setRates] = useState(null)
  const [newInvoice, setNewInvoice] = useState(false)
  const [picker, setPicker] = useState({ clients:[], artworks:[], artists:[], books:[] })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetchLiveRates().then(setRates)
    fetchAll('invoices', {
      select:'id,invoice_number,total,balance_due,currency,status,created_at,clients(name)', order:'id', cache:false,
      filters:[['status', 'in', '(draft,sent,partial)'], ['currency', 'eq', v.currency], ['balance_due', 'gt', 0], ['is_gift_card', 'eq', false]],
    }).then(rows => setInvoices(rows.sort((a, b) => b.created_at.localeCompare(a.created_at))))
      .catch(err => { alert('Could not load invoices: ' + err.message); setInvoices([]) })
  }, [v.currency])

  function startNewInvoice() {
    setNewInvoice(true)
    Promise.all([
      fetchAll('clients', { select:'id,name,email,phone,company', order:'name', cache:false }),
      fetchAll('artworks', { select:'id,title,artist_id,medium,dimensions,year,image_url,thumbnail_url,price,retail_price,hg_code,availability,category,ownership,consignment_price,consignor_name,commission_rate', order:'id', cache:false }),
      fetchAll('artists', { order:'name' }),
      supabase.from('books').select('id,title,author,price,stock_count,cover_url').eq('visible', true).order('title').then(r => r.data || []),
    ]).then(([clients, artworks, artists, books]) => {
      artworks.sort((a, b) => (a.title || '').localeCompare(b.title || ''))
      setPicker({ clients, artworks, artists, books })
    }).catch(err => alert('Could not load clients and artworks: ' + err.message))
  }
  const artistMap = useMemo(() => Object.fromEntries(picker.artists.map(a => [a.id, a])), [picker.artists])

  function choose(inv) {
    setInvoice(inv)
    setAmount(String(Math.min(v.balance, Number(inv.balance_due))))
  }

  async function redeem() {
    const amt = Number(amount)
    if (!(amt > 0)) return alert('Enter the amount to redeem')
    if (amt > v.balance) return alert(`This voucher has ${formatAmount(v.balance, v.currency)} left`)
    if (amt > Number(invoice.balance_due)) return alert(`This invoice only has ${formatAmount(invoice.balance_due, v.currency)} outstanding`)
    setBusy(true)
    try {
      const rate = v.currency === 'NGN' ? 1 : rates?.[v.currency]
      if (!rate) throw new Error('Exchange rates are still loading. Try again in a moment.')
      const { error } = await supabase.from('payments').insert({
        invoice_id: invoice.id, voucher_id: v.id, method:'voucher', amount: amt, currency: v.currency,
        exchange_rate: rate, amount_ngn: amt * rate, paid_at: today(), reference: v.code, recorded_by: userId,
      })
      if (error) throw error
      cacheInvalidate('invoices'); cacheInvalidate('artworks')
      auditLog('voucher.redeemed', { entityType:'gift_voucher', entityId:v.id, entityLabel:v.code, metadata:{ amount:amt, currency:v.currency, invoice:invoice.invoice_number } })
      await onDone()
    } catch (err) {
      alert('Could not redeem: ' + err.message)
      setBusy(false)
    }
  }

  if (newInvoice) return (
    <InvoiceModal clients={picker.clients} artworks={picker.artworks} artists={picker.artists} artistMap={artistMap} books={picker.books}
      rates={rates || {}} userId={userId} initialCurrency={v.currency} lockCurrency
      onClose={() => setNewInvoice(false)}
      onSave={inv => { cacheInvalidate('invoices'); choose({ ...inv, clients: picker.clients.find(c => c.id === inv.client_id) }) }} />
  )

  const q = search.trim().toLowerCase()
  const shown = (invoices || []).filter(i => !q || i.invoice_number.toLowerCase().includes(q) || i.clients?.name?.toLowerCase().includes(q))
  const amt = Number(amount) || 0

  return (
    <div className="modal-overlay">
      <div className="modal modal-md" role="dialog" aria-label={`Redeem ${v.code}`}>
        <div className="modal-header">
          <div>
            <div className="modal-title">Redeem {v.code}</div>
            <div style={{ fontSize:12, color:'var(--muted)' }}>{formatAmount(v.balance, v.currency)} available</div>
          </div>
          <button className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose}>{'\u2715'}</button>
        </div>
        {invoice ? (
          <>
            <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:14 }}>
              <div style={{ fontSize:13 }}>
                <div style={{ fontWeight:500 }}>{invoice.invoice_number}</div>
                <div style={{ color:'var(--muted)' }}>{invoice.clients?.name}, {formatAmount(invoice.balance_due, v.currency)} outstanding</div>
              </div>
              <label className="form-group"><span className="form-label">Amount to redeem ({v.currency})</span>
                <input className="form-input" type="number" min="0" step="any" autoFocus value={amount} onChange={e => setAmount(e.target.value)} /></label>
              <div style={{ fontSize:13, color:'var(--muted)' }}>
                Afterwards: {formatAmount(Math.max(0, Number(invoice.balance_due) - amt), v.currency)} still to pay on the invoice, {formatAmount(Math.max(0, v.balance - amt), v.currency)} left on the voucher.
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setInvoice(null)}>Back</button>
              <button className="btn btn-primary" disabled={busy} onClick={redeem}>{busy ? 'Redeeming\u2026' : 'Redeem'}</button>
            </div>
          </>
        ) : (
          <div className="modal-body">
            <button className="btn btn-primary" onClick={startNewInvoice} disabled={!rates && v.currency !== 'NGN'}>Create invoice</button>
            <div style={{ fontWeight:500, margin:'20px 0 8px' }}>Or use an unpaid {v.currency} invoice</div>
            <input className="form-input" aria-label="Search invoices" placeholder="Invoice number or client" value={search} onChange={e => setSearch(e.target.value)} />
            <div style={{ maxHeight:300, overflowY:'auto', marginTop:8 }}>
              {invoices === null ? <div style={{ fontSize:13, color:'var(--muted)', padding:8 }}>Loading invoices{'\u2026'}</div>
                : shown.length === 0 ? <div style={{ fontSize:13, color:'var(--muted)', padding:8 }}>No unpaid invoices found.</div>
                : shown.map(i => (
                  <button key={i.id} onClick={() => choose(i)}
                    style={{ display:'flex', justifyContent:'space-between', gap:12, width:'100%', textAlign:'left', background:'none', border:'none', borderBottom:'1px solid var(--line-soft)', padding:'10px 8px', font:'inherit', fontSize:13, cursor:'pointer' }}>
                    <span><b style={{ fontWeight:500 }}>{i.invoice_number}</b> <span style={{ color:'var(--muted)' }}>{i.clients?.name}</span></span>
                    <span style={{ whiteSpace:'nowrap' }}>{formatAmount(i.balance_due, i.currency)}</span>
                  </button>
                ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
