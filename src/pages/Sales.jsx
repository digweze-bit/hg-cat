import { useState, useEffect, useMemo } from 'react'
import TagInput, { CLIENT_TAG_SUGGESTIONS } from '../components/TagInput'
import ClientModal from '../components/ClientModal'
import { auditLog } from '../lib/audit'
import { useLocation } from 'react-router-dom'
import { supabase, fetchAll } from '../lib/supabase'
import { cacheInvalidate } from '../lib/cache'
import { CURRENCIES, formatAmount, fetchLiveRates, toNGN, getRateLabel } from '../lib/currencies'
import { fetchClientCredits, creditTotals, overpaidBy, paymentMethodLabel } from '../lib/clientCredits'
import { useAuth } from '../components/AuthProvider'
import html2canvas from 'html2canvas'
import jsPDF from 'jspdf'

const TABS = ['Invoices', 'Open Invoices', 'Pending Collection', 'Clients', 'Payments']
const STATUS_COLORS = { draft:'var(--muted)', sent:'var(--blue)', partial:'var(--amber)', paid:'var(--green)', cancelled:'var(--red)' }
// Issued and still owed on: nothing paid yet, or only part of it
const isOpenInvoice = i => !['draft', 'cancelled'].includes(i.status) && Number(i.balance_due) > 0
const METHODS = ['transfer','cash','card','cheque','crypto','other']

export default function Sales() {
  const { user } = useAuth()
  const [tab, setTab] = useState('Invoices')
  const [clients, setClients] = useState([])
  const [invoices, setInvoices] = useState([])
  const [artworks, setArtworks] = useState([])
  const [books, setBooks] = useState([])
  const [artists, setArtists] = useState([])
  const [rates, setRates] = useState({})
  const [credits, setCredits] = useState([])
  const [loading, setLoading] = useState(true)
  const [modal, setModal] = useState(null)
  const [detailKey, setDetailKey] = useState(0)
  const [activeInvoice, setActiveInvoice] = useState(null)
  const [pendingInvoiceId, setPendingInvoiceId] = useState(null)
  const [bankAccounts, setBankAccounts] = useState([])
  const [editingInvoice, setEditingInvoice] = useState(null) // invoice being viewed/edited
  const [editingClient, setEditingClient] = useState(null) // client being edited from detail panel

  async function load() {
    // Load core data and exchange rates in parallel \u2014 rates won't block the page
    const [[c, inv, bks], r, cr] = await Promise.all([
      Promise.all([
        fetchAll('clients', { select:'id,name,email,phone,phone_mobile,phone_work,phone_2,company,street,address,suburb,city,state,postcode,country,street_2,city_2,state_2,country_2,prefix', order: 'name' }),
        (async () => {
        const PAGE = 500; let all = [], offset = 0
        while (true) {
          const { data } = await supabase.from('invoices').select('*, clients(name), invoice_items(id,delivered,item_type,title,artist_name)').order('created_at', { ascending: false }).range(offset, offset + PAGE - 1)
          if (!data || data.length === 0) break
          all = all.concat(data)
          if (data.length < PAGE) break
          offset += PAGE
        }
        return all
      })(),
        supabase.from('books').select('id,title,author,price,stock_count,cover_url').eq('visible',true).order('title').then(r => r.data || []),
      ]),
      fetchLiveRates(),
      fetchClientCredits(),
    ])
    setCredits(cr)
    setClients(c); setInvoices(inv); setBooks(bks); setRates(r)
    // Artworks loaded lazily when invoice modal opens
    supabase.from('bank_accounts').select('*').order('is_default',{ascending:false}).order('account_name').then(({data,error})=>{ console.log('Bank accounts loaded:', data?.length, error); setBankAccounts(data||[]) })
    setLoading(false)
  }

  async function refreshClients() {
    const c = await fetchAll('clients', { select:'id,name,email,phone,phone_mobile,phone_work,phone_2,company,street,address,suburb,city,state,postcode,country,street_2,city_2,state_2,country_2,prefix', order: 'name', cache:false })
    setClients(c)
  }

  const location = useLocation()

  useEffect(() => { load() }, [])

  // Handle voice commands
  useEffect(() => {
    const openId = location.state?.openInvoiceId
    if (openId) {
      window.history.replaceState({}, '')
      setTab('Invoices')
      setPendingInvoiceId(openId)
      return
    }
    const vc = location.state?.voiceCommand
    if (!vc) return
    window.history.replaceState({}, '')
    if (vc.type === 'invoice' && vc.client) {
      setTab('Invoices')
      setTimeout(() => {
        setEditingInvoice(null)
        setModal('invoice')
      }, 300)
    }
    if (vc.type === 'new-client') {
      setEditingClient({ name: vc.name || '', phone: vc.phone || '', company: vc.company || '' })
    }
  }, [location.state])

  const artistMap = useMemo(() => Object.fromEntries(artists.map(a => [a.id, a])), [artists])

  // Artworks for the invoice picker, loaded lazily when an invoice modal opens.
  // Paged by id, not title: offset paging over a non-unique sort (hundreds of
  // "Untitled") lets rows slip between pages. Sorted by title client-side.
  function loadInvoicePickerData() {
    Promise.all([
      fetchAll('artworks', { select:'id,title,artist_id,medium,dimensions,year,image_url,thumbnail_url,price,retail_price,hg_code,availability,category,ownership,consignment_price,consignor_name,commission_rate', order:'id', cache:false }),
      fetchAll('artists', { order:'name' }),
    ]).then(([w, a]) => {
      setArtworks(w.sort((x, y) => (x.title || '').localeCompare(y.title || '')))
      setArtists(a)
    })
  }

  // Open pending invoice from dashboard click once invoices are loaded
  useEffect(() => {
    if (!pendingInvoiceId || invoices.length === 0) return
    const inv = invoices.find(i => i.id === pendingInvoiceId)
    if (inv) { setActiveInvoice(inv); setModal('invoice-detail'); setPendingInvoiceId(null) }
  }, [pendingInvoiceId, invoices])

  if (loading) return <div style={{ color:'var(--muted)' }}>Loading sales data{'\u2026'}</div>

  return (
    <div>
      <div className="page-header flex items-center justify-between">
        <div>
          <div className="page-subtitle">
            {invoices.filter(i=>i.status==='paid').length} paid {'\u00B7'}
            {' '}{invoices.filter(i=>['sent','partial'].includes(i.status)).length} outstanding {'\u00B7'}

            {' '}{clients.length} clients
            {invoices.filter(i=>i.status==='paid'&&i.invoice_items?.some(it=>it.item_type==='artwork'&&!it.delivered)).length > 0 && <span style={{color:'#b8862a',marginLeft:8}}>{'\u00B7'} {invoices.filter(i=>i.status==='paid'&&i.invoice_items?.some(it=>it.item_type==='artwork'&&!it.delivered)).length} pending collection</span>}
            {rates['USD'] && <span style={{ marginLeft:8, fontSize:11, color:'var(--muted)' }}>1 USD = {'\u20A6'}{rates['USD']?.toLocaleString()}</span>}
          </div>
        </div>
        <div style={{ display:'flex', gap:8 }}>
          <button className="btn btn-outline" onClick={() => setModal('client')}>+ Client</button>
          <button className="btn btn-primary" onClick={() => {
          // Open modal immediately \u2014 load artworks in background
          setModal('invoice')
          loadInvoicePickerData()
        }}>+ Invoice</button>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display:'flex', gap:0, borderBottom:'1px solid var(--line)', marginBottom:20 }}>
        {TABS.map(t => (
          <button key={t}
            onClick={() => setTab(t)}
            style={{ padding:'9px 20px', fontSize:13, cursor:'pointer', background:'none', border:'none',
                     borderBottom: tab===t ? '2px solid var(--ink)' : '2px solid transparent',
                     color: tab===t ? 'var(--ink)' : 'var(--muted)', fontFamily:'var(--font-sans)' }}>
            {t}
          </button>
        ))}
      </div>

      {tab === 'Invoices' && (
        <InvoiceList
          invoices={invoices}
          onOpen={inv => { setActiveInvoice(inv); setModal('invoice-detail') }}
          onRefresh={load}
        />
      )}
      {tab === 'Open Invoices' && (
        <InvoiceList
          openOnly
          credits={credits}
          invoices={invoices.filter(isOpenInvoice)}
          onOpen={inv => { setActiveInvoice(inv); setModal('invoice-detail') }}
          onRefresh={load}
        />
      )}
      {tab === 'Pending Collection' && (
        <PendingCollection invoices={invoices} onOpen={inv => { setActiveInvoice(inv); setModal('invoice-detail') }} onRefresh={load} />
      )}
      {tab === 'Clients' && (
        <ClientList
          credits={credits}
          clients={clients}
          invoices={invoices}
          onOpenInvoice={inv => { setActiveInvoice(inv); setModal('invoice-detail') }}
          onRefresh={load}
          onRefreshClients={refreshClients}
          onEditClient={c => setEditingClient(c)}
        />
      )}
      {tab === 'Payments' && (
        <PaymentList invoices={invoices} rates={rates} />
      )}

      {/* Modals */}
      {modal === 'client' && (
        <ClientModal onClose={() => setModal(null)} onSave={load} existingClients={clients} />
      )}
      {editingClient && (
        <ClientModal
          onClose={() => setEditingClient(null)}
          onSave={() => { load(); setEditingClient(null) }}
          existingClients={clients}
          editClient={editingClient}
        />
      )}
      {modal === 'invoice' && !editingInvoice && (
        <InvoiceModal
          clients={clients}
          artworks={artworks}
            books={books}
          artists={artists}
          artistMap={artistMap}
          rates={rates}
          userId={user?.id}
          bankAccounts={bankAccounts}
          onClose={() => setModal(null)}
          onSave={load}
        />
      )}
      {editingInvoice && (
        <InvoiceModal
          clients={clients} artworks={artworks} artists={artists} artistMap={artistMap}
          books={books} rates={rates} userId={user?.id}
          bankAccounts={bankAccounts}
          editInvoice={editingInvoice}
          onClose={() => setEditingInvoice(null)}
          onSave={() => { load(); setEditingInvoice(null) }}
        />
      )}
      {modal === 'invoice-detail' && activeInvoice && (
        <InvoiceDetail
          key={detailKey}
          credits={credits}
          invoice={invoices.find(i => i.id === activeInvoice.id) || activeInvoice}
          clients={clients}
          rates={rates}
          userId={user?.id}
          onClose={() => { setModal(null); setActiveInvoice(null) }}
          onSave={async () => { await load(); setDetailKey(k => k + 1) }}
          onEdit={(inv) => { setModal(null); setActiveInvoice(null); setEditingInvoice(inv); if (artworks.length === 0) loadInvoicePickerData() }}
        />
      )}
    </div>
  )
}

// \u2500\u2500 INVOICE LIST \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// \u2500\u2500 PENDING COLLECTION TAB \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
function PendingCollection({ invoices, onOpen, onRefresh }) {
  const [items, setItems] = useState([])
  const [itemsLoaded, setItemsLoaded] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    async function load() {
      // Get all undelivered artwork items on paid invoices
      // Query joined invoices directly - avoids huge URL from .in() with 1000+ IDs

      const { data, error } = await supabase
        .from('invoice_items')
        .select('*, invoices!inner(invoice_number, issue_date, status, client_id, clients(name))')
        .eq('invoices.status', 'paid')
        .eq('item_type', 'artwork')
        .eq('delivered', false)
        .order('sort_order', { ascending: true })
      if (error) console.error('Pending collection query error:', error)
      setItems(data || [])
      setLoading(false)
    }
    load()
  }, [invoices])

  function daysSince(dateStr) {
    if (!dateStr) return '\u2014'
    const diff = Math.floor((Date.now() - new Date(dateStr)) / 86400000)
    return diff === 0 ? 'Today' : diff === 1 ? '1 day' : `${diff} days`
  }

  function urgencyColor(dateStr) {
    if (!dateStr) return 'var(--muted)'
    const diff = Math.floor((Date.now() - new Date(dateStr)) / 86400000)
    if (diff > 30) return '#c0392b'
    if (diff > 14) return '#b8862a'
    return 'var(--muted)'
  }

  if (loading) return <div style={{ color:'var(--muted)', padding:20 }}>Loading{'\u2026'}</div>

  return (
    <div>
      <div style={{ marginBottom:14, display:'flex', alignItems:'center', gap:12 }}>
        <div style={{ fontSize:13, color:'var(--muted)' }}>
          {items.length === 0 ? 'No artworks pending collection' : `${items.length} artwork${items.length !== 1 ? 's' : ''} awaiting collection`}
        </div>
        {items.length > 0 && <div style={{ fontSize:11, color:'var(--muted)' }}>{'\u00B7'} Click an item to open the invoice and mark as collected</div>}
      </div>
      {items.length === 0 ? (
        <div className="card" style={{ padding:48, textAlign:'center' }}>
          <div style={{ fontSize:32, marginBottom:12 }}>{'\u2713'}</div>
          <div style={{ fontWeight:500 }}>All artworks collected</div>
          <div style={{ fontSize:13, color:'var(--muted)', marginTop:4 }}>No paid invoices with uncollected works</div>
        </div>
      ) : (
        <div className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Artwork</th>
                  <th>Client</th>
                  <th>Invoice</th>
                  <th>Invoice date</th>
                  <th>Waiting</th>
                  <th>Amount</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {items.map(it => {
                  const inv = it.invoices
                  const waitColor = urgencyColor(inv?.issue_date)
                  return (
                    <tr key={it.id}>
                      <td>
                        <div style={{ fontWeight:500, fontSize:13 }}>{it.title}</div>
                        <div style={{ fontSize:11, color:'var(--muted)' }}>{it.artist_name}{it.year ? ` \u00B7 ${it.year}` : ''}</div>
                      </td>
                      <td style={{ fontSize:13 }}>{inv?.clients?.name || '\u2014'}</td>
                      <td style={{ fontSize:12, fontFamily:'monospace', color:'var(--muted)' }}>{inv?.invoice_number}</td>
                      <td style={{ fontSize:12, color:'var(--muted)' }}>{inv?.issue_date ? new Date(inv.issue_date).toLocaleDateString('en-GB') : '\u2014'}</td>
                      <td>
                        <span style={{ fontSize:12, fontWeight:600, color: waitColor }}>
                          {daysSince(inv?.issue_date)}
                        </span>
                      </td>
                      <td style={{ fontSize:13 }}>{formatAmount(it.line_total, 'NGN')}</td>
                      <td>
                        <button className="btn btn-ghost btn-sm" onClick={() => {
                          const fullInv = invoices.find(i => i.id === it.invoice_id)
                          if (fullInv) { requestAnimationFrame(() => onOpen(fullInv)) }
                        }}>Open invoice</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

// The line items on an invoice that the search text matched, listed under the
// client name. Empty when the search matched only the number or the client.
function matchedItems(inv, search, cap = 4) {
  if (!search) return []
  const q = search.toLowerCase()
  return (inv.invoice_items || []).filter(it =>
    it.title?.toLowerCase().includes(q) || it.artist_name?.toLowerCase().includes(q)
  ).slice(0, cap)
}

function InvoiceList({ invoices, onOpen, onRefresh, openOnly = false, credits = [] }) {
  const [search, setSearch]           = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [sortKey, setSortKey]         = useState('date_desc')

  const SORTS = [
    { key:'date_desc',    label:'Date \u2193' },
    { key:'date_asc',     label:'Date \u2191' },
    { key:'amount_desc',  label:'Amount \u2193' },
    { key:'amount_asc',   label:'Amount \u2191' },
    { key:'balance_desc', label:'Balance \u2193' },
    { key:'client_az',    label:'Client A\u2013Z' },
    { key:'status',       label:'Status' },
  ]

  const filtered = useMemo(() => {
    let list = invoices.filter(i => {
      if (statusFilter === 'open' && !['draft','sent','partial'].includes(i.status)) return false
      if (statusFilter && statusFilter !== 'open' && i.status !== statusFilter) return false
      if (search) {
        const q = search.toLowerCase()
        return i.invoice_number?.toLowerCase().includes(q) ||
          i.clients?.name?.toLowerCase().includes(q) ||
          i.invoice_items?.some(it => it.title?.toLowerCase().includes(q) ||
            it.artist_name?.toLowerCase().includes(q))
      }
      return true
    })

    switch (sortKey) {
      case 'date_desc':    list = [...list].sort((a,b) => (b.issue_date||'').localeCompare(a.issue_date||'')); break
      case 'date_asc':     list = [...list].sort((a,b) => (a.issue_date||'').localeCompare(b.issue_date||'')); break
      case 'amount_desc':  list = [...list].sort((a,b) => (b.total_ngn||b.total||0) - (a.total_ngn||a.total||0)); break
      case 'amount_asc':   list = [...list].sort((a,b) => (a.total_ngn||a.total||0) - (b.total_ngn||b.total||0)); break
      case 'balance_desc': list = [...list].sort((a,b) => (b.balance_due||0) - (a.balance_due||0)); break
      case 'client_az':    list = [...list].sort((a,b) => (a.clients?.name||'').localeCompare(b.clients?.name||'')); break
      case 'status':       list = [...list].sort((a,b) => (a.status||'').localeCompare(b.status||'')); break
    }
    return list
  }, [invoices, search, statusFilter, sortKey])

  // Summary stats for filtered set
  const stats = useMemo(() => ({
    // Gift card invoices count towards what is owed, not sales: the sale counts when the card is redeemed
    total:   filtered.reduce((s,i) => s + (i.is_gift_card ? 0 : i.total_ngn||i.total||0), 0),
    paid:    filtered.reduce((s,i) => s + (i.is_gift_card ? 0 : i.amount_paid||0), 0),
    balance: filtered.reduce((s,i) => s + (i.balance_due||0), 0),
    count:   filtered.length,
  }), [filtered])

  // What is owed, kept per currency so naira and dollars are never added together
  const owed = useMemo(() => Object.entries(filtered.reduce((m, i) => {
    const cur = i.currency || 'NGN'
    m[cur] = (m[cur] || 0) + Number(i.balance_due || 0)
    return m
  }, {})), [filtered])

  return (
    <div>
      <div style={{ display:'flex', gap:8, marginBottom:14, flexWrap:'wrap', alignItems:'center' }}>
        <input className="form-input" style={{ width:300 }} placeholder="Search invoice no, client, artist, artwork..." value={search} onChange={e=>setSearch(e.target.value)} />
        <select className="form-select" style={{ width:140 }} value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>
          <option value="">All status</option>
          {!openOnly && <option value="open">All open</option>}
          {(openOnly ? ['sent','partial'] : ['draft','sent','partial','paid','cancelled']).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select className="form-select" style={{ width:140 }} value={sortKey} onChange={e=>setSortKey(e.target.value)}>
          {SORTS.map(s => <option key={s.key} value={s.key}>{s.key === sortKey ? '\u2713 ' : ''}{s.label}</option>)}
        </select>
        <span style={{ fontSize:12, color:'var(--muted)', marginLeft:4 }}>{filtered.length} invoices{filtered.some(i => i.is_gift_card) && '. Gift card invoices are left out of the total and paid sums until the card is redeemed'}</span>
        {openOnly && owed.length > 0 && (
          <span style={{ marginLeft:'auto', fontSize:13, fontWeight:500 }}>
            Outstanding: {owed.map(([cur, amt]) => formatAmount(amt, cur)).join(' \u00B7 ')}
            {/* Credit belongs to clients, not invoices, so it can't follow a search */}
            {!search && !statusFilter && creditTotals(credits).length > 0 && (
              <span style={{ marginLeft:12, color:'var(--blue)' }}>
                Client credit held: {creditTotals(credits).map(([cur, amt]) => formatAmount(amt, cur)).join(' \u00B7 ')}
              </span>
            )}
          </span>
        )}
      </div>
      <div className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ cursor:'pointer' }} onClick={() => setSortKey(s => s==='date_desc'?'date_asc':'date_desc')}>
                  Date {sortKey==='date_desc'?'\u2193':sortKey==='date_asc'?'\u2191':''}
                </th>
                <th>Invoice</th>
                <th style={{ cursor:'pointer' }} onClick={() => setSortKey(s => s==='client_az'?'date_desc':'client_az')}>
                  Client {sortKey==='client_az'?'\u2191':''}
                </th>
                <th style={{ cursor:'pointer' }} onClick={() => setSortKey(s => s==='amount_desc'?'amount_asc':'amount_desc')}>
                  Total {sortKey==='amount_desc'?'\u2193':sortKey==='amount_asc'?'\u2191':''}
                </th>
                <th>Paid</th>
                <th style={{ cursor:'pointer' }} onClick={() => setSortKey(s => s==='balance_desc'?'date_desc':'balance_desc')}>
                  Balance {sortKey==='balance_desc'?'\u2193':''}
                </th>
                <th style={{ cursor:'pointer' }} onClick={() => setSortKey(s => s==='status'?'date_desc':'status')}>
                  Status {sortKey==='status'?'\u2191':''}
                </th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {openOnly && filtered.length === 0 && (
                <tr><td colSpan={8} style={{ textAlign:'center', color:'var(--muted)', padding:24 }}>No open invoices{search || statusFilter ? ' match' : ''}</td></tr>
              )}
              {filtered.map(inv => (
                <tr key={inv.id} style={{ cursor:'pointer' }} onClick={() => requestAnimationFrame(() => onOpen(inv))}>
                  <td style={{ fontSize:12, color:'var(--muted)', whiteSpace:'nowrap' }}>{inv.issue_date}</td>
                  <td style={{ fontFamily:'var(--font-serif)', fontWeight:500, whiteSpace:'nowrap' }}>
                    {inv.invoice_number}
                    {inv.status==='paid' && inv.invoice_items?.some(it=>it.item_type==='artwork'&&!it.delivered) &&
                      <span title="Pending collection" style={{ marginLeft:6, color:'var(--amber)' }}>{'\u25CF'}</span>}
                  </td>
                  <td>
                    {inv.clients?.name || '\u2014'}
                    {matchedItems(inv, search).map((it, n) => (
                      <div key={n} style={{ fontSize:11, color:'var(--muted)', marginTop:2 }}>
                        {[it.title, it.artist_name].filter(Boolean).join(' \u00B7 ')}
                      </div>
                    ))}
                  </td>
                  <td style={{ fontVariantNumeric:'tabular-nums' }}>{formatAmount(inv.total, inv.currency)}</td>
                  <td style={{ color:'var(--green)', fontVariantNumeric:'tabular-nums' }}>{formatAmount(inv.amount_paid || 0, inv.currency)}</td>
                  <td style={{ color: inv.balance_due > 0 ? 'var(--amber)' : 'var(--muted)', fontVariantNumeric:'tabular-nums' }}>
                    {inv.balance_due > 0 ? formatAmount(inv.balance_due, inv.currency) : '\u2014'}
                  </td>
                  <td><span className="badge" style={{ background: STATUS_COLORS[inv.status]+'22', color: STATUS_COLORS[inv.status] }}>{inv.status}</span></td>
                  <td><button className="btn btn-ghost btn-sm" onClick={e=>{e.stopPropagation();onOpen(inv)}}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// \u2500\u2500 CLIENT LIST \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
async function generateClientReport(client, invoices, logoB64, opts = {}, invoiceItems = [], credits = []) {
  const { dateFrom, dateTo, showAll, attachInvoices } = opts
  function e(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;') }
  function fmt(n, cur) { return (cur && cur !== 'NGN' ? cur + ' ' : '\u20A6') + Number(n||0).toLocaleString('en-NG', {maximumFractionDigits:2}) }

  // Filter invoices for this client
  let filtered = invoices.filter(i => i.client_id === client.id)
  if (dateFrom) filtered = filtered.filter(i => i.issue_date >= dateFrom)
  if (dateTo) filtered = filtered.filter(i => i.issue_date <= dateTo)
  if (!showAll) filtered = filtered.filter(i => Number(i.balance_due) > 0)

  // Sort oldest first
  filtered = [...filtered].sort((a,b) => (a.issue_date||'').localeCompare(b.issue_date||''))

  // Group by currency
  const byCurrency = {}
  filtered.forEach(inv => {
    const cur = inv.currency || 'NGN'
    if (!byCurrency[cur]) byCurrency[cur] = []
    byCurrency[cur].push(inv)
  })

  const logoHtml = logoB64
    ? `<img src='${logoB64}' style='height:28px;object-fit:contain;display:block;'>`
    : `<div style='font-size:16px;font-weight:300;letter-spacing:.04em;'>HOURGLASS GALLERY</div>`

  // Unused credit is shown as it stands today, whatever period is picked
  const creditBlock = creditTotals(credits.filter(c => c.client_id === client.id)).map(([cur, held]) => {
    const due = (byCurrency[cur] || []).filter(i => !['draft','cancelled'].includes(i.status))
      .reduce((s,i) => s + Math.max(0, Number(i.balance_due||0)), 0)
    const net = due - held
    return `<div style='margin-bottom:20px;padding:12px 14px;border:1px solid #e8e3db;border-radius:4px;font-size:12px'>
      <div style='display:flex;justify-content:space-between'><span>Credit on account (${cur})</span><strong style='color:#2d6a4f'>${fmt(held, cur)}</strong></div>
      ${due > 0 ? `<div style='display:flex;justify-content:space-between;margin-top:6px'><span>${net > 0 ? 'Still due if the credit is used' : 'Credit left if it is used on the balance above'}</span><strong>${fmt(Math.abs(net), cur)}</strong></div>` : ''}
    </div>`
  }).join('')

  const periodLine = dateFrom || dateTo
    ? `${dateFrom || ''} to ${dateTo || new Date().toISOString().slice(0,10)}`
    : 'All periods'

  const currencyBlocks = Object.entries(byCurrency).map(([cur, invs]) => {
    const total = invs.reduce((s,i) => s + Number(i.total||0), 0)
    const paid = invs.reduce((s,i) => s + Number(i.amount_paid||0), 0)
    const outstanding = invs.reduce((s,i) => s + Number(i.balance_due||0), 0)
    const rows = invs.map(inv => `
      <tr>
        <td>${e(inv.invoice_number)}</td>
        <td>${e(inv.issue_date||'')}</td>
        <td>${e(inv.status)}</td>
        <td style='text-align:right'>${fmt(inv.total, cur)}</td>
        <td style='text-align:right;color:#2d6a4f'>${fmt(inv.amount_paid, cur)}</td>
        <td style='text-align:right;${Number(inv.balance_due)>0?'color:#92600a;font-weight:600;':'color:#aaa;'}'>${Number(inv.balance_due)>0 ? fmt(inv.balance_due, cur) : 'NIL'}</td>
      </tr>`).join('')

    return `
      <div style='margin-bottom:32px'>
        <div style='font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#999;margin-bottom:8px'>${cur} Account</div>
        <div style='display:grid;grid-template-columns:1fr 1fr 1fr;gap:1px;background:#e8e3db;border:1px solid #e8e3db;border-radius:4px;overflow:hidden;margin-bottom:16px'>
          <div style='background:#fff;padding:12px 14px'><div style='font-size:9px;text-transform:uppercase;letter-spacing:.08em;color:#999;margin-bottom:4px'>Total invoiced</div><div style='font-size:16px;font-family:Georgia,serif'>${fmt(total,cur)}</div></div>
          <div style='background:#fff;padding:12px 14px'><div style='font-size:9px;text-transform:uppercase;letter-spacing:.08em;color:#999;margin-bottom:4px'>Amount paid</div><div style='font-size:16px;font-family:Georgia,serif;color:#2d6a4f'>${fmt(paid,cur)}</div></div>
          <div style='background:#fff;padding:12px 14px'><div style='font-size:9px;text-transform:uppercase;letter-spacing:.08em;color:#999;margin-bottom:4px'>Outstanding</div><div style='font-size:16px;font-family:Georgia,serif;color:#92600a'>${fmt(outstanding,cur)}</div></div>
        </div>
        <table style='width:100%;border-collapse:collapse;font-size:12px'>
          <thead><tr style='border-bottom:2px solid #1a1714'>
            <th style='text-align:left;padding:8px 6px;font-size:10px;text-transform:uppercase;letter-spacing:.06em'>Invoice</th>
            <th style='text-align:left;padding:8px 6px;font-size:10px;text-transform:uppercase;letter-spacing:.06em'>Date</th>
            <th style='text-align:left;padding:8px 6px;font-size:10px;text-transform:uppercase;letter-spacing:.06em'>Status</th>
            <th style='text-align:right;padding:8px 6px;font-size:10px;text-transform:uppercase;letter-spacing:.06em'>Total</th>
            <th style='text-align:right;padding:8px 6px;font-size:10px;text-transform:uppercase;letter-spacing:.06em'>Paid</th>
            <th style='text-align:right;padding:8px 6px;font-size:10px;text-transform:uppercase;letter-spacing:.06em'>Balance</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`
  }).join('')

  // Embed item images as data URLs for print window (cross-origin images need this)
  async function embedImg(url) {
    if (!url) return ''
    try {
      const resp = await fetch(url + (url.includes('?') ? '&' : '?') + '_t=' + Date.now(), { cache: 'no-store', mode: 'cors' })
      if (!resp.ok) return ''
      const blob = await resp.blob()
      return await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob) })
    } catch { return '' }
  }

  // Pre-embed all item images if attaching invoices
  if (attachInvoices && invoiceItems.length > 0) {
    await Promise.all(invoiceItems.map(async it => {
      const src = it.thumbnail_url || it.image_url || it.cover_url
      if (src) it._imgData = await embedImg(src)
    }))
  }

  // Invoice copies if requested
  let invoiceCopies = ''
  if (attachInvoices && filtered.length > 0) {
    invoiceCopies = filtered.map(inv => {
      const items = invoiceItems.filter(it => it.invoice_id === inv.id)
      const itemRows = items.map(it => {
        const imgData = it._imgData || ''
        return `<tr>
          <td style='padding:8px 6px;width:52px;vertical-align:middle'>${imgData ? `<img src="${imgData}" style="width:44px;height:44px;object-fit:cover;border-radius:2px;display:block">` : '<div style="width:44px;height:44px;background:#f0ece7;border-radius:2px"></div>'}</td>
          <td style='padding:8px 6px;vertical-align:middle'><strong>${e(it.title)}</strong>${it.artist_name ? '<br><span style="color:#6b6760;font-size:11px">'+e(it.artist_name)+'</span>' : ''}${it.year ? '<br><span style="color:#aaa;font-size:11px">'+e(it.year)+'</span>' : ''}${it.medium ? '<br><span style="color:#aaa;font-size:11px">'+e(it.medium)+'</span>' : ''}</td>
          <td style='text-align:right;padding:8px 6px;vertical-align:middle'>${fmt(it.line_total, inv.currency)}</td>
        </tr>`
      }).join('')
      return `
        <div style='page-break-before:always;padding-top:36px'>
          <div style='font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#999;margin-bottom:4px'>Invoice copy</div>
          <div style='display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:14px;border-bottom:2px solid #1a1714;margin-bottom:18px'>
            <div style='font-weight:600;font-size:14px'>${e(inv.invoice_number)}</div>
            <div style='text-align:right;font-size:11px;color:#6b6760'>${e(inv.issue_date||'')} &bull; ${e(inv.status)}</div>
          </div>
          <table style='width:100%;border-collapse:collapse;font-size:12px'>
            <thead><tr style='border-bottom:1px solid #e8e3db'>
              <th style='padding:6px;width:52px'></th>
              <th style='text-align:left;padding:6px'>Item</th>
              <th style='text-align:right;padding:6px'>Amount</th>
            </tr></thead>
            <tbody>${itemRows}</tbody>
            <tfoot>
              <tr><td colspan='2' style='border-top:2px solid #1a1714;padding-top:8px'></td></tr>
              <tr><td style='padding:4px 6px;font-weight:600'>Total</td><td style='text-align:right;padding:4px 6px;font-weight:600'>${fmt(inv.total, inv.currency)}</td></tr>
              <tr><td style='padding:4px 6px;color:#2d6a4f'>Paid</td><td style='text-align:right;padding:4px 6px;color:#2d6a4f'>${fmt(inv.amount_paid, inv.currency)}</td></tr>
              ${Number(inv.balance_due)>0?'<tr><td style="padding:4px 6px;color:#92600a;font-weight:600">Balance due</td><td style="text-align:right;padding:4px 6px;color:#92600a;font-weight:600">'+fmt(inv.balance_due, inv.currency)+'</td></tr>':''}
            </tfoot>
          </table>
        </div>`
    }).join('')
  }

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Account Statement — ${e(client.name)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0;}
body{font-family:-apple-system,Helvetica,sans-serif;color:#1a1714;padding:36px 44px;max-width:640px;margin:0 auto;font-size:13px;}
.header{display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:18px;border-bottom:2px solid #1a1714;margin-bottom:24px;}
@media print{@page{margin:15mm;size:A4 portrait;}body{padding:0;max-width:100%}}
</style></head><body>
<div class='header'>
  <div>${logoHtml}</div>
  <div style='text-align:right'>
    <div style='font-size:9px;text-transform:uppercase;letter-spacing:.08em;color:#999;margin-bottom:3px'>Account Statement</div>
    <div style='font-size:11px;color:#6b6760'>${periodLine}</div>
    ${!showAll?'<div style="font-size:10px;color:#92600a;margin-top:3px;font-weight:600">Outstanding balances only</div>':''}
  </div>
</div>
<div style='margin-bottom:24px'>
  <div style='font-weight:600;font-size:15px'>${e(client.name)}</div>
  ${client.company?'<div style="font-size:12px;color:#6b6760">'+e(client.company)+'</div>':''}
  ${client.email?'<div style="font-size:12px;color:#6b6760">'+e(client.email)+'</div>':''}
</div>
${filtered.length === 0
  ? '<div style="padding:32px;text-align:center;color:#999;border:1px dashed #ddd;border-radius:4px">No invoices found for the selected period and filters.</div>'
  : currencyBlocks}
${creditBlock}
${invoiceCopies}
<div style='margin-top:36px;padding-top:14px;border-top:1px solid #e8e3db;font-size:9px;color:#999;line-height:1.8'>
  <div>Hourglass Gallery</div>
  <div>298C Akin Olugbade Street, Victoria Island, Lagos</div>
  <div>info@hourglassgallery.com</div>
  <div style='margin-top:4px'>Generated: ${new Date().toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'})}</div>
</div>
</body></html>`

  const w = window.open('', '_blank', 'width=900,height=700')
  if (!w) { alert('Allow popups to generate reports'); return }
  w.document.open(); w.document.write(html); w.document.close()
  w.focus(); setTimeout(() => w.print(), 600)
}


function ClientList({ clients, invoices, credits = [], onRefresh, onRefreshClients, onEditClient, onOpenInvoice }) {
  const [selected, setSelected] = useState(null)  // client being viewed/edited
  const [showReport, setShowReport] = useState(false)
  const [reportOpts, setReportOpts] = useState({ dateFrom:'', dateTo:'', showAll:true, attachInvoices:false })

  const [modal, setModal] = useState(false)
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState('')
  const [invSearch, setInvSearch] = useState('')

  const clientInvoiceCount = useMemo(() => {
    const counts = {}
    invoices.forEach(inv => { counts[inv.client_id] = (counts[inv.client_id]||0)+1 })
    return counts
  }, [invoices])

  const allClientInvoices = useMemo(() => {
    if (!selected) return []
    return invoices.filter(i => i.client_id === selected.id)
  }, [selected, invoices])

  // Number, status, date, and the artists and works billed on it
  const clientInvoices = useMemo(() => {
    if (!invSearch) return allClientInvoices
    const q = invSearch.toLowerCase()
    return allClientInvoices.filter(i =>
      i.invoice_number?.toLowerCase().includes(q) ||
      i.status?.toLowerCase().includes(q) ||
      i.issue_date?.includes(q) ||
      i.invoice_items?.some(it => it.title?.toLowerCase().includes(q) ||
        it.artist_name?.toLowerCase().includes(q)))
  }, [allClientInvoices, invSearch])

  const [visits, setVisits] = useState([])
  const [interests, setInterests] = useState([])
  const [visitForm, setVisitForm] = useState({ visit_type:'in-person', notes:'', staff_name:'', visit_date: new Date().toISOString().split('T')[0] })
  const [interestForm, setInterestForm] = useState({ artist_name:'', medium:'', budget_range:'', notes:'', follow_up_date:'' })
  const [showVisitForm, setShowVisitForm] = useState(false)
  const [showInterestForm, setShowInterestForm] = useState(false)

  useEffect(() => { setInvSearch('') }, [selected?.id])

  useEffect(() => {
    if (!selected) { setVisits([]); setInterests([]); return }
    supabase.from('client_visits').select('*').eq('client_id', selected.id).order('visit_date', { ascending: false })
      .then(({ data }) => setVisits(data || []))
    supabase.from('client_interests').select('*').eq('client_id', selected.id).order('created_at', { ascending: false })
      .then(({ data }) => setInterests(data || []))
  }, [selected])

  async function addVisit() {
    if (!selected) return
    await supabase.from('client_visits').insert({ ...visitForm, client_id: selected.id })
    const { data } = await supabase.from('client_visits').select('*').eq('client_id', selected.id).order('visit_date', { ascending: false })
    setVisits(data || [])
    setVisitForm({ visit_type:'in-person', notes:'', staff_name:'', visit_date: new Date().toISOString().split('T')[0] })
    setShowVisitForm(false)
  }

  async function deleteVisit(id) {
    await supabase.from('client_visits').delete().eq('id', id)
    setVisits(prev => prev.filter(v => v.id !== id))
  }

  async function addInterest() {
    if (!selected || !interestForm.artist_name) return
    await supabase.from('client_interests').insert({ ...interestForm, client_id: selected.id })
    const { data } = await supabase.from('client_interests').select('*').eq('client_id', selected.id).order('created_at', { ascending: false })
    setInterests(data || [])
    setInterestForm({ artist_name:'', medium:'', budget_range:'', notes:'', follow_up_date:'' })
    setShowInterestForm(false)
  }

  async function updateInterestStatus(id, status) {
    await supabase.from('client_interests').update({ status, updated_at: new Date().toISOString() }).eq('id', id)
    setInterests(prev => prev.map(i => i.id === id ? { ...i, status } : i))
  }

  async function deleteInterest(id) {
    await supabase.from('client_interests').delete().eq('id', id)
    setInterests(prev => prev.filter(i => i.id !== id))
  }

  const filtered = useMemo(() =>
    clients.filter(c => !search || c.name?.toLowerCase().includes(search.toLowerCase()) ||
      c.company?.toLowerCase().includes(search.toLowerCase()) ||
      c.email?.toLowerCase().includes(search.toLowerCase()))
  , [clients, search])

  function openAdd() {
    setForm({ name:'', prefix:'', first_name:'', last_name:'', company:'', job_title:'', email:'', phone:'', phone_mobile:'', phone_work:'', phone_2:'', address:'', street:'', suburb:'', city:'', state:'', postcode:'', country:'', street_2:'', city_2:'', state_2:'', country_2:'', notes:'' })
    setModal('add')
  }

  function openEdit(c) {
    setForm({ ...c, phone_mobile: c.phone_mobile||c.phone||'', phone_work: c.phone_work||'', street: c.street||c.address||'', suburb: c.suburb||'', state: c.state||'', postcode: c.postcode||'', tags: c.tags||[] })
    setModal('edit')
  }

  async function save() {
    if (!form.name) return alert('Name required')
    setSaving(true)
    try {
      const payload = {
        name: form.name, email: form.email||null,
        phone: form.phone_mobile||form.phone||null,
        phone_mobile: form.phone_mobile||null, phone_work: form.phone_work||null,
        prefix: form.prefix||null, first_name: form.first_name||null, last_name: form.last_name||null,
        company: form.company||null, job_title: form.job_title||null,
        address: form.street||form.address||null, street: form.street||null,
        suburb: form.suburb||null, city: form.city||null,
        state: form.state||null, postcode: form.postcode||null,
        country: form.country||null, notes: form.notes||null,
        phone_2: form.phone_2||null, street_2: form.street_2||null, city_2: form.city_2||null,
        state_2: form.state_2||null, country_2: form.country_2||null,
        tags: form.tags||[],
        updated_at: new Date().toISOString(),
      }
      if (modal === 'edit' && selected) {
        const { error } = await supabase.from('clients').update(payload).eq('id', selected.id)
        if (error) throw error
        setSelected({ ...selected, ...payload })
      } else {
        if (editClient) {
      const { error } = await supabase.from('clients').update(payload).eq('id', editClient.id)
      if (error) throw error
    } else {
      const { error } = await supabase.from('clients').insert(payload)
      if (error) throw error
    }
        if (error) throw error
      }
      cacheInvalidate('clients')
      await (onRefreshClients ? onRefreshClients() : onRefresh())
      setModal(false)
    } catch(err) {
      alert('Failed: ' + err.message)
    } finally { setSaving(false) }
  }

  return (
    <div style={{ display:'grid', gridTemplateColumns: selected ? '320px 1fr' : '1fr', gap:20 }}>
      {/* Client list */}
      <div>
        <div style={{ display:'flex', gap:8, marginBottom:14 }}>
          <input className="form-input" placeholder="Search clients..." value={search} onChange={e=>setSearch(e.target.value)} style={{ flex:1 }}/>
          <button className="btn btn-primary" onClick={openAdd}>+ Add</button>
        </div>
        <div className="card" style={{ padding:0 }}>
          {filtered.map(c => (
            <div key={c.id}
              onClick={() => {
                if (selected?.id === c.id) { setSelected(null); return }
                setSelected(c)  // show immediately with basic data
                requestAnimationFrame(() => {
                  // Then fetch full record in background
                  supabase.from('clients').select('*').eq('id', c.id).single()
                    .then(({ data }) => { if (data) setSelected(data) })
                })
              }}
              style={{ padding:'12px 16px', borderBottom:'1px solid var(--line-soft)', cursor:'pointer',
                background: selected?.id === c.id ? 'var(--surface-1,#f5f3f0)' : 'transparent',
                display:'flex', justifyContent:'space-between', alignItems:'center' }}>
              <div>
                <div style={{ fontWeight:500, fontSize:13 }}>
                  {c.prefix ? <span style={{ color:'var(--muted)', fontSize:12 }}>{c.prefix} </span> : null}
                  {(c.name||'').split(/[\r\n]/)[0].slice(0,40)}{(c.name||'').length>40?'...':''}
                </div>
                <div style={{ fontSize:11, color:'var(--muted)', marginTop:2 }}>
                  {[c.company, c.city].filter(Boolean).join(' \u00B7 ') || c.email || '\u2014'}
                </div>
              </div>
              <span style={{ fontSize:11, color:'var(--muted)', flexShrink:0, marginLeft:8 }}>
                {clientInvoiceCount[c.id]||0} inv
              </span>
            </div>
          ))}
          {filtered.length === 0 && <div style={{ padding:32, textAlign:'center', color:'var(--muted)', fontSize:13 }}>No clients found</div>}
        </div>
      </div>

      {/* Client detail panel */}
      {selected && (
        <div>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:14 }}>
            <div>
              <div style={{ fontWeight:600, fontSize:16 }}>{selected.prefix ? `${selected.prefix} ` : ''}{selected.name}</div>
              {selected.company && <div style={{ fontSize:13, color:'var(--muted)' }}>{selected.company}{selected.job_title ? ` \u00B7 ${selected.job_title}` : ''}</div>}
            </div>
            <div style={{ display:'flex', gap:8 }}>

              <button className="btn btn-outline btn-sm" onClick={() => onEditClient(selected)}>Edit</button>
              <button className="btn btn-ghost btn-sm" style={{ color:'var(--red,#c0392b)' }}
                onClick={async () => {
                  if (!confirm(`Delete ${selected.name}? This cannot be undone.`)) return
                  const { error } = await supabase.from('clients').delete().eq('id', selected.id)
                  if (error) { alert('Cannot delete: ' + error.message); return }
                  setSelected(null)
                  await onRefresh()
                }}>Delete</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setSelected(null)}>{'\u2715'}</button>
            </div>
          </div>

          {/* Contact info */}
          <div className="card" style={{ padding:'16px 18px', marginBottom:14, display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
            {[
              ['Email', selected.email],
              ['Mobile', selected.phone_mobile||selected.phone],
              ['Work phone', selected.phone_work],
              ['Second phone', selected.phone_2],
              ['City', selected.city],
              ['State', selected.state],
              ['Country', selected.country],
              ['Address', selected.street||selected.address],
              ['Second address', [selected.street_2, selected.city_2, selected.state_2, selected.country_2].filter(Boolean).join(', ')],
              ['Notes', selected.notes],
            ].filter(([,v]) => v).map(([label, value]) => (
              <div key={label}>
                <div style={{ fontSize:10, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:2 }}>{label}</div>
                <div style={{ fontSize:13 }}>{value}</div>
              </div>
            ))}
          </div>

          {/* Account Report */}
          {showReport && (
            <div className="card" style={{ padding:'16px 18px', marginBottom:14 }}>
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:12 }}>Account Report</div>
              <div style={{ display:'flex', gap:10, flexWrap:'wrap', alignItems:'flex-end', marginBottom:12 }}>
                <div>
                  <label style={{ fontSize:10, textTransform:'uppercase', letterSpacing:'.07em', color:'var(--muted)', display:'block', marginBottom:3 }}>From</label>
                  <input type="date" className="form-input" style={{ width:150 }} value={reportOpts.dateFrom} onChange={e => setReportOpts(o=>({...o,dateFrom:e.target.value}))} />
                </div>
                <div>
                  <label style={{ fontSize:10, textTransform:'uppercase', letterSpacing:'.07em', color:'var(--muted)', display:'block', marginBottom:3 }}>To</label>
                  <input type="date" className="form-input" style={{ width:150 }} value={reportOpts.dateTo} onChange={e => setReportOpts(o=>({...o,dateTo:e.target.value}))} />
                </div>
                <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
                  <label style={{ fontSize:12, cursor:'pointer', display:'flex', alignItems:'center', gap:6 }}>
                    <input type="radio" checked={reportOpts.showAll} onChange={() => setReportOpts(o=>({...o,showAll:true}))} /> All invoices
                  </label>
                  <label style={{ fontSize:12, cursor:'pointer', display:'flex', alignItems:'center', gap:6 }}>
                    <input type="radio" checked={!reportOpts.showAll} onChange={() => setReportOpts(o=>({...o,showAll:false}))} /> Outstanding only
                  </label>
                </div>
              </div>
              <div style={{ marginBottom:10 }}>
                <label style={{ fontSize:12, cursor:'pointer', display:'flex', alignItems:'center', gap:6 }}>
                  <input type="checkbox" checked={reportOpts.attachInvoices||false} onChange={e=>setReportOpts(o=>({...o,attachInvoices:e.target.checked}))} />
                  Attach copies of invoices to report
                </label>
              </div>
              <div style={{ display:'flex', gap:8 }}>
                <button className="btn btn-primary btn-sm" onClick={async () => {
                  let logoB64 = null
                  try { const a = await import('../lib/assets'); logoB64 = a.LOGO_SMALL_B64 || a.LOGO_B64 } catch(_) {}
                  generateClientReport(selected, clientInvoices, logoB64, reportOpts, await supabase.from('invoice_items').select('*').in('invoice_id', clientInvoices.filter(i=>i.client_id===selected.id).map(i=>i.id)).then(r=>r.data||[]), credits)
                }}>Generate & Print</button>
                <button className="btn btn-outline btn-sm" onClick={async () => {
                  const url = `https://wa.me/${(selected.phone_mobile||selected.phone||'').replace(/\D/g,'')}`
                  window.open(url, '_blank')
                }}>WhatsApp</button>
              </div>
            </div>
          )}

          {/* Interests */}
          <div className="card" style={{ padding:'16px 18px', marginBottom:14 }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:10 }}>
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)' }}>Interests ({interests.length})</div>
              <button className="btn btn-outline btn-sm" onClick={() => setShowInterestForm(s => !s)}>+ Add</button>
            </div>
            {showInterestForm && (
              <div style={{ display:'flex', flexDirection:'column', gap:8, marginBottom:12, padding:'10px 12px', background:'var(--surface-1,#f8f7f5)', borderRadius:3 }}>
                <div className="form-row">
                  <div className="form-group" style={{ marginBottom:0 }}>
                    <label className="form-label">Artist</label>
                    <input className="form-input" value={interestForm.artist_name} onChange={e=>setInterestForm(f=>({...f,artist_name:e.target.value}))} placeholder="Artist name" />
                  </div>
                  <div className="form-group" style={{ marginBottom:0 }}>
                    <label className="form-label">Medium</label>
                    <input className="form-input" value={interestForm.medium} onChange={e=>setInterestForm(f=>({...f,medium:e.target.value}))} />
                  </div>
                </div>
                <div className="form-group" style={{ marginBottom:0 }}>
                  <label className="form-label">Budget range</label>
                  <input className="form-input" value={interestForm.budget_range} onChange={e=>setInterestForm(f=>({...f,budget_range:e.target.value}))} placeholder="e.g. ₦2m - ₦5m" />
                </div>
                <div className="form-group" style={{ marginBottom:0 }}>
                  <label className="form-label">Follow up by</label>
                  <input className="form-input" type="date" value={interestForm.follow_up_date} onChange={e=>setInterestForm(f=>({...f,follow_up_date:e.target.value}))} />
                </div>
                <div className="form-group" style={{ marginBottom:0 }}>
                  <label className="form-label">Notes</label>
                  <textarea className="form-textarea" rows={2} value={interestForm.notes} onChange={e=>setInterestForm(f=>({...f,notes:e.target.value}))} />
                </div>
                <div style={{ display:'flex', gap:8 }}>
                  <button className="btn btn-primary btn-sm" onClick={addInterest}>Save</button>
                  <button className="btn btn-outline btn-sm" onClick={() => setShowInterestForm(false)}>Cancel</button>
                </div>
              </div>
            )}
            {interests.length === 0 && !showInterestForm && <div style={{ fontSize:12, color:'var(--muted)' }}>No interests recorded</div>}
            {interests.map(i => (
              <div key={i.id} style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', padding:'8px 0', borderBottom:'1px solid var(--line-soft)' }}>
                <div>
                  <div style={{ fontSize:13, fontWeight:500 }}>{i.artist_name}{i.medium ? ` · ${i.medium}` : ''}</div>
                  {i.budget_range && <div style={{ fontSize:11, color:'var(--muted)' }}>Budget: {i.budget_range}</div>}
                  {i.notes && <div style={{ fontSize:12, color:'var(--muted)', marginTop:2 }}>{i.notes}</div>}
                  {i.follow_up_date && (
                    <div style={{ fontSize:11, marginTop:3, color: i.follow_up_date < new Date().toISOString().split('T')[0] ? 'var(--red,#c0392b)' : 'var(--amber,#b8862a)', fontWeight:500 }}>
                      Follow up: {i.follow_up_date}
                    </div>
                  )}
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                  <select className="form-select" style={{ fontSize:11, padding:'2px 6px', width:'auto' }} value={i.status} onChange={e => updateInterestStatus(i.id, e.target.value)}>
                    <option value="active">Active</option>
                    <option value="fulfilled">Fulfilled</option>
                    <option value="inactive">Inactive</option>
                  </select>
                  <button onClick={() => deleteInterest(i.id)} style={{ background:'none', border:'none', cursor:'pointer', color:'var(--red,#c0392b)', fontSize:11 }}>Delete</button>
                </div>
              </div>
            ))}
          </div>

          {/* Visits */}
          <div className="card" style={{ padding:'16px 18px', marginBottom:14 }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:10 }}>
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)' }}>Visits & activity ({visits.length})</div>
              <button className="btn btn-outline btn-sm" onClick={() => setShowVisitForm(s => !s)}>+ Log visit</button>
            </div>
            {showVisitForm && (
              <div style={{ display:'flex', flexDirection:'column', gap:8, marginBottom:12, padding:'10px 12px', background:'var(--surface-1,#f8f7f5)', borderRadius:3 }}>
                <div className="form-row">
                  <div className="form-group" style={{ marginBottom:0 }}>
                    <label className="form-label">Type</label>
                    <select className="form-select" value={visitForm.visit_type} onChange={e=>setVisitForm(f=>({...f,visit_type:e.target.value}))}>
                      <option value="in-person">In-person visit</option>
                      <option value="call">Phone call</option>
                      <option value="email">Email</option>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="event">Event / opening</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div className="form-group" style={{ marginBottom:0 }}>
                    <label className="form-label">Date</label>
                    <input className="form-input" type="date" value={visitForm.visit_date} onChange={e=>setVisitForm(f=>({...f,visit_date:e.target.value}))} />
                  </div>
                </div>
                <div className="form-group" style={{ marginBottom:0 }}>
                  <label className="form-label">Staff member</label>
                  <input className="form-input" value={visitForm.staff_name} onChange={e=>setVisitForm(f=>({...f,staff_name:e.target.value}))} />
                </div>
                <div className="form-group" style={{ marginBottom:0 }}>
                  <label className="form-label">Notes</label>
                  <textarea className="form-textarea" rows={2} value={visitForm.notes} onChange={e=>setVisitForm(f=>({...f,notes:e.target.value}))} placeholder="What was discussed, works shown, follow-up needed..." />
                </div>
                <div style={{ display:'flex', gap:8 }}>
                  <button className="btn btn-primary btn-sm" onClick={addVisit}>Save</button>
                  <button className="btn btn-outline btn-sm" onClick={() => setShowVisitForm(false)}>Cancel</button>
                </div>
              </div>
            )}
            {visits.length === 0 && !showVisitForm && <div style={{ fontSize:12, color:'var(--muted)' }}>No visits logged yet</div>}
            {visits.map(v => (
              <div key={v.id} style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', padding:'8px 0', borderBottom:'1px solid var(--line-soft)' }}>
                <div>
                  <div style={{ fontSize:13, fontWeight:500, textTransform:'capitalize' }}>{v.visit_type}{v.staff_name ? ` · ${v.staff_name}` : ''}</div>
                  <div style={{ fontSize:11, color:'var(--muted)' }}>{v.visit_date}</div>
                  {v.notes && <div style={{ fontSize:12, color:'var(--muted)', marginTop:2 }}>{v.notes}</div>}
                </div>
                <button onClick={() => deleteVisit(v.id)} style={{ background:'none', border:'none', cursor:'pointer', color:'var(--red,#c0392b)', fontSize:11 }}>Delete</button>
              </div>
            ))}
          </div>

          {/* Invoice history */}
          <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:8 }}>
            <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)' }}>
              Invoice history ({invSearch ? clientInvoices.length + ' of ' + allClientInvoices.length : allClientInvoices.length})
            </div>
            {allClientInvoices.length > 0 && (
              <input className="form-input" style={{ width:260, marginLeft:'auto' }}
                placeholder="Search this client's invoices..."
                value={invSearch} onChange={e=>setInvSearch(e.target.value)} />
            )}
          </div>
          <div className="card" style={{ padding:0 }}>
            {clientInvoices.length === 0
              ? <div style={{ padding:24, textAlign:'center', color:'var(--muted)', fontSize:13 }}>{invSearch ? 'No invoices match' : 'No invoices yet'}</div>
              : clientInvoices.map(inv => (
                <div key={inv.id} title="Open invoice"
                  onClick={() => onOpenInvoice && requestAnimationFrame(() => onOpenInvoice(inv))}
                  style={{ padding:'11px 16px', borderBottom:'1px solid var(--line-soft)', display:'flex', justifyContent:'space-between', alignItems:'center', cursor: onOpenInvoice ? 'pointer' : 'default' }}>
                  <div>
                    <div style={{ fontSize:13, fontWeight:500 }}>{inv.invoice_number}</div>
                    <div style={{ fontSize:11, color:'var(--muted)' }}>{inv.issue_date}</div>
                    {matchedItems(inv, invSearch).map((it, n) => (
                      <div key={n} style={{ fontSize:11, color:'var(--muted)', marginTop:2 }}>
                        {[it.title, it.artist_name].filter(Boolean).join(' \u00B7 ')}
                      </div>
                    ))}
                  </div>
                  <div style={{ textAlign:'right' }}>
                    <div style={{ fontSize:13 }}>{'\u20A6'}{Number(inv.total_ngn||inv.total||0).toLocaleString()}</div>
                    <span style={{ fontSize:10, padding:'1px 6px', borderRadius:2, fontWeight:600,
                      background: inv.status==='paid' ? '#edf7f0' : inv.status==='sent' ? '#fef9ec' : '#f0f0f0',
                      color: inv.status==='paid' ? '#27ae60' : inv.status==='sent' ? '#b8862a' : '#666'
                    }}>{inv.status}</span>
                  </div>
                </div>
              ))
            }
          </div>
        </div>
      )}
      {modal && (
        <div style={{ position:'fixed', inset:0, background:'rgba(26,23,20,.55)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:16, overflowY:'auto' }}>
          <div className="modal modal-md">
            <div className="modal-header"><div className="modal-title">{modal === 'edit' ? 'Edit client' : 'Add client'}</div><button className="btn btn-ghost btn-icon" onClick={() => setModal(false)}>{'\u2715'}</button></div>
            <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:12 }}>
              <div className="form-row">
                <div className="form-group" style={{maxWidth:90}}>
                  <label className="form-label">Prefix</label>
                  <select className="form-select" value={form.prefix||''} onChange={e=>setForm(f=>({...f,prefix:e.target.value}))}>
                    <option value="">{'\u2014'}</option>
                    {['Mr','Mrs','Ms','Miss','Dr','Prof','Chief','Alhaji','Alhaja','Sir'].map(p=><option key={p}>{p}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">First name</label>
                  <input className="form-input" value={form.first_name||''} onChange={e=>setForm(f=>({...f,first_name:e.target.value,name:[e.target.value,f.last_name].filter(Boolean).join(' ')}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Last name</label>
                  <input className="form-input" value={form.last_name||''} onChange={e=>setForm(f=>({...f,last_name:e.target.value,name:[f.first_name,e.target.value].filter(Boolean).join(' ')}))} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Full name * <span style={{fontWeight:400,color:'var(--muted)',textTransform:'none',letterSpacing:0}}>{'\u2014'} auto-fills from above</span></label>
                  <input className="form-input" value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Email</label>
                  <input className="form-input" type="email" value={form.email||''} onChange={e=>setForm(f=>({...f,email:e.target.value}))} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Company / Organisation</label>
                  <input className="form-input" value={form.company||''} onChange={e=>setForm(f=>({...f,company:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Job title</label>
                  <input className="form-input" value={form.job_title||''} onChange={e=>setForm(f=>({...f,job_title:e.target.value}))} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Mobile</label>
                  <input className="form-input" value={form.phone_mobile||''} onChange={e=>setForm(f=>({...f,phone_mobile:e.target.value,phone:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Work phone</label>
                  <input className="form-input" value={form.phone_work||''} onChange={e=>setForm(f=>({...f,phone_work:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Second phone</label>
                  <input className="form-input" value={form.phone_2||''} onChange={e=>setForm(f=>({...f,phone_2:e.target.value}))} />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">Street address</label>
                <input className="form-input" value={form.street||''} onChange={e=>setForm(f=>({...f,street:e.target.value,address:e.target.value}))} placeholder="House number, street name"/>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">City</label>
                  <input className="form-input" value={form.city||''} onChange={e=>setForm(f=>({...f,city:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">State / Province</label>
                  <input className="form-input" value={form.state||''} onChange={e=>setForm(f=>({...f,state:e.target.value}))} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Postcode</label>
                  <input className="form-input" value={form.postcode||''} onChange={e=>setForm(f=>({...f,postcode:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Country</label>
                  <input className="form-input" value={form.country||''} onChange={e=>setForm(f=>({...f,country:e.target.value}))} />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">Second address (optional)</label>
                <input className="form-input" value={form.street_2||''} onChange={e=>setForm(f=>({...f,street_2:e.target.value}))} placeholder="House number, street name"/>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">City</label>
                  <input className="form-input" value={form.city_2||''} onChange={e=>setForm(f=>({...f,city_2:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">State</label>
                  <input className="form-input" value={form.state_2||''} onChange={e=>setForm(f=>({...f,state_2:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Country</label>
                  <input className="form-input" value={form.country_2||''} onChange={e=>setForm(f=>({...f,country_2:e.target.value}))} />
                </div>
              </div>
              <div className="form-group"><label className="form-label">Notes</label><textarea className="form-textarea" rows={2} value={form.notes||''} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} /></div>
              <div className="form-group"><label className="form-label">Tags</label><TagInput tags={form.tags||[]} onChange={t=>setForm(f=>({...f,tags:t}))} suggestions={CLIENT_TAG_SUGGESTIONS} placeholder="e.g. modernist, sculpture..." /></div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={save} disabled={saving}>{saving?'Saving\u2026':'Save client'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// \u2500\u2500 PAYMENT LIST \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
function PaymentList({ invoices, rates }) {
  const payments = useMemo(() => {
    const all = []
    invoices.forEach(inv => {
      // payments come from the invoice detail load \u2014 for now show invoice-level summary
    })
    return all
  }, [invoices])

  // Gift card invoices are left out: the sale counts when the card is redeemed
  const paidInvoices = invoices.filter(i => ['paid','partial'].includes(i.status) && !i.is_gift_card)
  const totalNGN = paidInvoices.reduce((s,i) => s + Number(i.amount_paid||0) * (i.currency==='NGN'?1:(rates[i.currency]||1)), 0)

  return (
    <div>
      <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:14, marginBottom:24 }}>
        <div className="card" style={{ padding:'18px 20px' }}>
          <div style={{ fontFamily:'var(--font-serif)', fontSize:'1.8rem' }}>{'\u20A6'}{totalNGN.toLocaleString('en-NG',{maximumFractionDigits:0})}</div>
          <div style={{ fontSize:11, color:'var(--muted)', marginTop:5, textTransform:'uppercase', letterSpacing:'.06em' }}>Total received (NGN equiv.)</div>
        </div>
        <div className="card" style={{ padding:'18px 20px' }}>
          <div style={{ fontFamily:'var(--font-serif)', fontSize:'1.8rem' }}>{invoices.filter(i=>i.status==='paid').length}</div>
          <div style={{ fontSize:11, color:'var(--muted)', marginTop:5, textTransform:'uppercase', letterSpacing:'.06em' }}>Fully paid invoices</div>
        </div>
        <div className="card" style={{ padding:'18px 20px' }}>
          <div style={{ fontFamily:'var(--font-serif)', fontSize:'1.8rem' }}>{invoices.filter(i=>i.status==='partial').length}</div>
          <div style={{ fontSize:11, color:'var(--muted)', marginTop:5, textTransform:'uppercase', letterSpacing:'.06em' }}>Partial payments</div>
        </div>
      </div>
      <div style={{ fontSize:13, color:'var(--muted)' }}>Open individual invoices to add or view payment records.</div>
    </div>
  )
}

// \u2500\u2500 CLIENT MODAL \u2014 shared with the Clients page, see components/ClientModal
// \u2500\u2500 INVOICE MODAL (create new) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// Also used by the Gift vouchers page: onSave receives the invoice when one is created
export function InvoiceModal({ clients, artworks, artists = [], artistMap, books, rates, userId, bankAccounts = [], onClose, onSave, editInvoice=null, initialCurrency='NGN', lockCurrency=false }) {
  const isEdit = !!editInvoice
  const [bankAccts, setBankAccts] = useState([])
  useEffect(() => { supabase.from('bank_accounts').select('*').order('is_default',{ascending:false}).order('account_name').then(({data})=>setBankAccts(data||[])) }, [])
  useEffect(() => { if (bankAccts.length > 0 && !form.bank_account_id) { const def = bankAccts.find(b=>b.is_default); if (def) setForm(f=>({...f, bank_account_id: def.id})) } }, [bankAccts])
  const [form, setForm] = useState(editInvoice ? {
    client_id:      editInvoice.client_id || '',
    currency:       editInvoice.currency || 'NGN',
    discount_type:  editInvoice.discount_type || 'none',
    discount_value: editInvoice.discount_value || 0,
    vat_rate:       editInvoice.vat_rate || 0,
    issue_date:     editInvoice.issue_date || new Date().toISOString().split('T')[0],
    due_date:       editInvoice.due_date || '',
    notes:          editInvoice.notes || '',
    terms:          editInvoice.terms || '',
    bank_account_id: editInvoice?.bank_account_id || '',
    keep_currency:  editInvoice.keep_currency ?? (editInvoice.currency !== 'NGN'),
    fixed_rate:     editInvoice.exchange_rate || null,
  } : {
    client_id:'', currency:initialCurrency, discount_type:'none', discount_value:0,
    vat_rate:0, issue_date: new Date().toISOString().split('T')[0],
    due_date:'', notes:'', terms:'', bank_account_id: '', keep_currency:initialCurrency !== 'NGN', fixed_rate:null,
  })
  const [items, setItems] = useState([]) // { artwork_id, title, artist_name, year, medium, dimensions, unit_price, quantity:1, discount:0 }
  const [artworkSearch, setArtworkSearch] = useState('')
  const [filterArtist, setFilterArtist] = useState('')
  const [bookSearch, setBookSearch] = useState('')
  const [clientSearch, setClientSearch] = useState('')
  const [saving, setSaving] = useState(false)

  const rateLabel = getRateLabel(form.currency, rates)
  const exchangeRate = form.fixed_rate || rates[form.currency] || 1

  // Load existing items when editing
  useEffect(() => {
    if (!isEdit) return
    supabase.from('invoice_items').select('*').eq('invoice_id', editInvoice.id).order('sort_order')
      .then(({ data }) => {
        if (data) setItems(data.map(it => ({
          id: it.id,
          artwork_id: it.artwork_id,
          book_id: it.book_id,
          item_type: it.item_type || 'artwork',
          title: it.title,
          artist_name: it.artist_name,
          year: it.year,
          medium: it.medium,
          dimensions: it.dimensions,
          unit_price: it.unit_price,
          quantity: it.quantity || 1,
          discount: it.discount || 0,
          ownership: it.ownership || 'gallery',
          commission_rate: it.commission_rate,
        })))
      })
  }, [isEdit])

  function addArtwork(artwork) {
    if (items.find(i => i.artwork_id === artwork.id)) return
    const artist = artistMap[artwork.artist_id]
    const priceNum = parseFloat(artwork.price?.replace(/[^0-9.]/g,'')) || 0
    setItems(prev => [...prev, {
      artwork_id: artwork.id,
      title: artwork.title,
      artist_name: artist?.name || '',
      year: artwork.year || '',
      medium: artwork.medium || '',
      dimensions: artwork.dimensions || '',
      unit_price: priceNum,
      quantity: 1,
      discount: 0,
      ownership: artwork.ownership || 'gallery',
      commission_rate: artwork.commission_rate || 40,
      consignor_name: artwork.consignor_name || null,
    }])
    setArtworkSearch('')
  }

  function addBook(book) {
    if (items.find(i => i.book_id === book.id)) return
    setItems(prev => [...prev, {
      book_id: book.id,
      item_type: 'book',
      title: book.title,
      artist_name: book.author || '',
      year: '',
      medium: 'Book',
      dimensions: '',
      unit_price: Number(book.price) || 0,
      quantity: 1,
      discount: 0,
      ownership: 'gallery',
      commission_rate: null,
      consignor_name: null,
      image_url: book.cover_url || null,
    }])
    setBookSearch('')
  }

  function removeItem(idx) { setItems(prev => prev.filter((_,i)=>i!==idx)) }
  function updateItem(idx, key, val) { setItems(prev => prev.map((it,i) => i===idx ? {...it,[key]:val} : it)) }

  const subtotal = items.reduce((s,it) => s + (Number(it.unit_price)||0)*Number(it.quantity||1) - Number(it.discount||0), 0)
  const discountAmt = form.discount_type==='percent' ? subtotal*(Number(form.discount_value)||0)/100 : Number(form.discount_value)||0
  const afterDiscount = subtotal - discountAmt
  const vatAmt = afterDiscount * (Number(form.vat_rate)||0) / 100
  const total = afterDiscount + vatAmt
  const totalNGN = total * exchangeRate

  async function save() {
    if (!form.client_id) return alert('Please select a client')
    if (items.length === 0) return alert('Please add at least one artwork')
    setSaving(true)
    try {
      if (isEdit) {
        const { error: updErr } = await supabase.from('invoices').update({
          client_id: form.client_id, currency: form.currency,
          exchange_rate: form.keep_currency ? null : (form.fixed_rate || exchangeRate),
          keep_currency: form.keep_currency || false,
          discount_type: form.discount_type, discount_value: Number(form.discount_value)||0,
          vat_rate: Number(form.vat_rate)||0, vat_amount: vatAmt, subtotal, total,
          total_ngn: form.keep_currency ? null : totalNGN,
          balance_due: Math.max(0, total - Number(editInvoice.amount_paid||0)),
          issue_date: form.issue_date, due_date: form.due_date || null,
          notes: form.notes, terms: form.terms,
          bank_account_id: form.bank_account_id || null,
        }).eq('id', editInvoice.id)
        if (updErr) throw updErr
        await supabase.from('invoice_items').delete().eq('invoice_id', editInvoice.id)
        await supabase.from('invoice_items').insert(items.map((it,i) => ({
          invoice_id: editInvoice.id, artwork_id: it.artwork_id||null, book_id: it.book_id||null,
          item_type: it.item_type||'artwork', title: it.title, artist_name: it.artist_name,
          year: it.year, medium: it.medium, dimensions: it.dimensions,
          unit_price: Number(it.unit_price)||0, quantity: Number(it.quantity)||1,
          discount: Number(it.discount)||0,
          line_total: (Number(it.unit_price)||0)*(Number(it.quantity)||1)-(Number(it.discount)||0),
          sort_order: i, ownership: it.ownership||'gallery',
          commission_rate: it.ownership==='consignment'?(it.commission_rate||40):null,
          consignor_name: it.consignor_name||null,
        })))
        onSave(); onClose(); return
      }
      // EDIT existing invoice -- CREATE new invoice below
      // Get next invoice number
      const { data: numData } = await supabase.rpc('next_invoice_number')
      const invoiceNumber = numData

      const { data: inv, error: invErr } = await supabase.from('invoices').insert({
        invoice_number: invoiceNumber,
        client_id: form.client_id,
        currency: form.currency,
        exchange_rate: form.keep_currency ? null : (form.fixed_rate || exchangeRate),
        keep_currency: form.keep_currency || false,
        base_currency: 'NGN',
        subtotal,
        discount_type: form.discount_type,
        discount_value: Number(form.discount_value)||0,
        vat_rate: Number(form.vat_rate)||0,
        vat_amount: vatAmt,
        total,
        total_ngn: totalNGN,
        amount_paid: 0,
        balance_due: total,
        issue_date: form.issue_date,
        due_date: form.due_date || null,
        notes: form.notes,
        terms: form.terms,
        bank_account_id: form.bank_account_id || null,
        status: 'draft',
        created_by: userId,
      }).select().single()
      if (invErr) throw invErr
      auditLog('invoice.created', { entityType:'invoice', entityId:inv.id, entityLabel:invoiceNumber, metadata:{ client: clients.find(c=>c.id===form.client_id)?.name, total } })

      await supabase.from('invoice_items').insert(items.map((it,i) => ({
        invoice_id: inv.id,
        artwork_id: it.artwork_id || null,
        book_id: it.book_id || null,
        item_type: it.item_type || 'artwork',
        title: it.title,
        artist_name: it.artist_name,
        year: it.year,
        medium: it.medium,
        dimensions: it.dimensions,
        unit_price: Number(it.unit_price)||0,
        quantity: Number(it.quantity)||1,
        discount: Number(it.discount)||0,
        line_total: (Number(it.unit_price)||0)*(Number(it.quantity)||1) - (Number(it.discount)||0),
        sort_order: i,
        // Ownership snapshot \u2014 recorded permanently at time of invoice
        ownership: it.ownership || 'gallery',
        commission_rate: it.ownership === 'consignment' ? (it.commission_rate || 40) : null,
        consignor_name: it.consignor_name || null,
      })))

      onSave(inv); onClose()
    } catch (err) {
      alert('Failed: ' + err.message)
    } finally {
      setSaving(false)
    }
  }

  // Every match is kept; only the rendered list is capped (see ARTWORK_RENDER_CAP)
  const filteredArtworks = useMemo(() => {
    if (!artworkSearch && !filterArtist) return []
    const q = artworkSearch.toLowerCase()
    return artworks.filter(w => {
      if (w.availability !== 'Available' && w.availability !== 'Reserved') return false
      if (filterArtist && w.artist_id !== filterArtist) return false
      if (!q) return true
      const artistName = (artistMap[w.artist_id]?.name || '').toLowerCase()
      return w.title?.toLowerCase().includes(q) ||
        artistName.includes(q) ||
        w.hg_code?.toLowerCase().includes(q) ||
        w.medium?.toLowerCase().includes(q)
    })
  }, [artworks, artistMap, artworkSearch, filterArtist])
  const ARTWORK_RENDER_CAP = 500
  const shownArtworks = filteredArtworks.slice(0, ARTWORK_RENDER_CAP)

  return (
    <div className="modal-overlay">
      <div className="modal modal-xl" style={{ maxHeight:'94vh' }}>
        <div className="modal-header">
          <div className="modal-title">{isEdit ? `Edit ${editInvoice.invoice_number}` : 'New invoice'}</div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>{'\u2715'}</button>
        </div>
        <div className="modal-body" style={{ display:'grid', gridTemplateColumns:'1fr 340px', gap:24 }}>
          {/* Left: items */}
          <div>
            <div style={{ marginBottom:16 }}>
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:8 }}>Add items</div>
              {/* Book search */}
              <input
                className="form-input"
                placeholder="Search books by title or author..."
                value={bookSearch}
                onChange={e=>setBookSearch(e.target.value)}
                style={{ marginBottom:6 }}
              />
              {bookSearch && (books||[]).filter(b => b.title?.toLowerCase().includes(bookSearch.toLowerCase()) || b.author?.toLowerCase().includes(bookSearch.toLowerCase())).slice(0,6).map(b => (
                <div key={b.id} style={{ display:'flex', gap:10, alignItems:'center', padding:'8px 12px', cursor:'pointer', border:'1px solid var(--line)', borderRadius:3, marginBottom:4, background:'var(--white)' }}
                  onClick={()=>addBook(b)}>
                  {b.cover_url ? <img src={b.cover_url} alt="" style={{width:28,height:36,objectFit:'cover',borderRadius:2}}/> : <div style={{width:28,height:36,background:'var(--parchment-2)',borderRadius:2,display:'flex',alignItems:'center',justifyContent:'center',fontSize:14}}>{'\uD83D'}{'\uDCD6'}</div>}
                  <div>
                    <div style={{ fontSize:13, fontWeight:500 }}>{b.title}</div>
                    <div style={{ fontSize:11, color:'var(--muted)' }}>{b.author} {'\u00B7'} {'\u20A6'}{Number(b.price||0).toLocaleString()} {'\u00B7'} {b.stock_count} in stock</div>
                  </div>
                </div>
              ))}
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginTop:10, marginBottom:8 }}>Artworks</div>
              <select className="form-select" value={filterArtist} onChange={e => setFilterArtist(e.target.value)} style={{ marginBottom:6 }}>
                <option value="">All artists</option>
                {artists.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <input
                className="form-input"
                placeholder={filterArtist ? `Search works by ${artistMap[filterArtist]?.name || 'this artist'}...` : 'Search artworks by title or artist...'}
                value={artworkSearch}
                onChange={e=>setArtworkSearch(e.target.value)}
              />
              {(artworkSearch || filterArtist) && artworks.length === 0 && (
                <div style={{ fontSize:12, color:'var(--muted)', padding:'8px 2px' }}>Loading artworks...</div>
              )}
              {(artworkSearch || filterArtist) && artworks.length > 0 && (
                <div style={{ fontSize:11, color:'var(--muted)', padding:'6px 2px' }}>
                  {filteredArtworks.length === 0
                    ? 'No available or reserved artworks match'
                    : filteredArtworks.length > shownArtworks.length
                      ? `Showing first ${shownArtworks.length} of ${filteredArtworks.length} results \u2014 refine the search or filter by artist`
                      : `${filteredArtworks.length} result${filteredArtworks.length !== 1 ? 's' : ''}`}
                </div>
              )}
              {shownArtworks.length > 0 && (
                <div style={{ border:'1px solid var(--line)', borderRadius:3, background:'var(--white)', maxHeight:360, overflowY:'auto' }}>
                  {shownArtworks.map(w => {
                    const added = items.some(i => i.artwork_id === w.id)
                    const thumb = w.thumbnail_url || w.image_url
                    return (
                    <div key={w.id}
                      style={{ padding:'9px 12px', cursor: added ? 'default' : 'pointer', opacity: added ? 0.5 : 1, borderBottom:'1px solid var(--line-soft)', display:'flex', gap:10, alignItems:'center' }}
                      onClick={() => addArtwork(w)}
                    >
                      {thumb
                        ? <img src={thumb} alt="" loading="lazy" style={{ width:36, height:36, objectFit:'cover', borderRadius:2, flexShrink:0 }} />
                        : <div style={{ width:36, height:36, background:'var(--parchment-2)', borderRadius:2, flexShrink:0 }} />}
                      <div style={{ minWidth:0 }}>
                        <div style={{ fontSize:13, fontWeight:500 }}>{w.title}</div>
                        <div style={{ fontSize:11, color:'var(--muted)' }}>
                          {[artistMap[w.artist_id]?.name, w.year, w.medium].filter(Boolean).join(' \u00B7 ')}
                        </div>
                      </div>
                      <div style={{ marginLeft:'auto', textAlign:'right', flexShrink:0 }}>
                      {w.price && <div style={{ fontSize:12, color:'var(--green)' }}>{w.price}</div>}
                      <div style={{ fontSize:10, color: w.availability === 'Reserved' ? 'var(--amber)' : 'var(--muted)' }}>{added ? 'Added' : w.availability}</div>
                      {w.ownership === 'consignment' && <div style={{ fontSize:10, color:'var(--amber)' }}>Consignment {'\u00B7'} {w.commission_rate||40}% comm.</div>}
                    </div>
                    </div>
                  )})}
                </div>
              )}
            </div>

            {/* Line items */}
            {items.length > 0 && (
              <div>
                <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:8 }}>Line items</div>
                {items.map((it, idx) => (
                  <div key={idx} style={{ border:'1px solid var(--line)', borderRadius:3, padding:'12px 14px', marginBottom:8 }}>
                    <div style={{ display:'flex', justifyContent:'space-between', marginBottom:8 }}>
                      <div>
                        <div style={{ fontWeight:500, fontSize:13 }}>{it.title}</div>
                        <div style={{ fontSize:11, color:'var(--muted)' }}>{it.artist_name} {'\u00B7'} {it.year}</div>
                      </div>
                      <button className="btn btn-ghost btn-sm" style={{ color:'var(--red)' }} onClick={() => removeItem(idx)}>Remove</button>
                    </div>
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 80px 100px', gap:8 }}>
                      <div className="form-group">
                        <label className="form-label">Unit price ({form.currency})</label>
                        <input className="form-input" type="number" value={it.unit_price} onChange={e=>updateItem(idx,'unit_price',e.target.value)} />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Qty</label>
                        <input className="form-input" type="number" min={1} value={it.quantity} onChange={e=>updateItem(idx,'quantity',e.target.value)} />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Discount</label>
                        <input className="form-input" type="number" value={it.discount} onChange={e=>updateItem(idx,'discount',e.target.value)} />
                      </div>
                    </div>
                    <div style={{ textAlign:'right', fontSize:13, color:'var(--ink)' }}>
                      Line total: <strong>{formatAmount((Number(it.unit_price)||0)*(Number(it.quantity)||1)-(Number(it.discount)||0), form.currency)}</strong>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right: invoice settings + totals */}
          <div style={{ display:'flex', flexDirection:'column', gap:13 }}>
            <div className="form-group" style={{position:'relative'}}>
              <label className="form-label">Client *</label>
              {form.client_id && !clientSearch ? (
                <div style={{display:'flex', gap:8, alignItems:'center'}}>
                  <div style={{flex:1, padding:'8px 10px', border:'1px solid var(--line)', borderRadius:4, fontSize:13, background:'var(--white)'}}>
                    {clients.find(c=>c.id===form.client_id)?.name}
                  </div>
                  <button className="btn btn-ghost btn-sm" onClick={()=>{setForm(f=>({...f,client_id:''}));setClientSearch('')}}>{'\u2715'}</button>
                </div>
              ) : (
                <>
                  <input className="form-input" placeholder="Search clients..." value={clientSearch}
                    onChange={e=>setClientSearch(e.target.value)}
                    onFocus={()=>{ if(form.client_id) setClientSearch('') }}
                  />
                  {clientSearch && (
                    <div style={{position:'absolute', zIndex:50, top:'100%', left:0, right:0, background:'var(--white)', border:'1px solid var(--line)', borderTop:'none', borderRadius:'0 0 4px 4px', maxHeight:200, overflowY:'auto', boxShadow:'0 4px 12px rgba(0,0,0,.08)'}}>
                      {clients.filter(c=>c.name.toLowerCase().includes(clientSearch.toLowerCase())).length === 0 && (
                        <div style={{padding:'10px 12px', fontSize:13, color:'var(--muted)'}}>No clients found</div>
                      )}
                      {clients.filter(c=>c.name.toLowerCase().includes(clientSearch.toLowerCase())).map(c=>(
                        <div key={c.id} style={{padding:'9px 12px', cursor:'pointer', fontSize:13, borderBottom:'1px solid var(--line-soft)'}}
                          onMouseDown={()=>{ setForm(f=>({...f,client_id:c.id})); setClientSearch('') }}>
                          <div>{c.name}</div>
                          <div style={{fontSize:11, color:'var(--muted)'}}>
                            {[c.company, c.email, c.city].filter(Boolean).join(' \u00B7 ')}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="form-group">
              <label className="form-label">Invoice currency</label>
              <select className="form-select" value={form.currency} disabled={lockCurrency} onChange={e=>setForm(f=>({...f, currency:e.target.value, keep_currency: e.target.value !== 'NGN', fixed_rate:null }))}>
                {CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code} {'\u2014'} {c.name}</option>)}
              </select>
            </div>
            {form.currency !== 'NGN' && (
              <div className="form-group">
                <label className="form-label">NGN conversion</label>
                <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
                  <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:13, cursor:'pointer' }}>
                    <input type="radio" checked={!form.keep_currency} onChange={() => setForm(f=>({...f, keep_currency:false}))} />
                    Convert to NGN
                  </label>
                  {!form.keep_currency && (
                    <div style={{ marginLeft:20, display:'flex', gap:8, alignItems:'center' }}>
                      <div style={{ fontSize:12, color:'var(--muted)' }}>
                        {rates[form.currency] ? `Live: 1 ${form.currency} = \u20A6${Math.round(rates[form.currency]).toLocaleString()}` : 'No live rate'}
                      </div>
                      <span style={{ color:'var(--muted)', fontSize:12 }}>or fixed:</span>
                      <input className="form-input" type="number" style={{ width:100, padding:'4px 8px', fontSize:12 }}
                        placeholder="e.g. 1650" value={form.fixed_rate || ''}
                        onChange={e => setForm(f=>({...f, fixed_rate: e.target.value ? Number(e.target.value) : null}))} />
                      <span style={{ fontSize:12, color:'var(--muted)' }}>NGN</span>
                    </div>
                  )}
                  <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:13, cursor:'pointer' }}>
                    <input type="radio" checked={!!form.keep_currency} onChange={() => setForm(f=>({...f, keep_currency:true, fixed_rate:null}))} />
                    Keep in {form.currency} - create foreign currency receivable
                  </label>
                  {form.keep_currency && (
                    <div style={{ marginLeft:20, fontSize:11, color:'var(--amber,#b8862a)', padding:'6px 10px', background:'#fef9ec', borderRadius:3 }}>
                      Invoice and balance will remain in {form.currency}. Payments must be recorded in {form.currency}.
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Issue date</label>
                <input className="form-input" type="date" value={form.issue_date} onChange={e=>setForm(f=>({...f,issue_date:e.target.value}))} />
              </div>
              <div className="form-group">
                <label className="form-label">Due date</label>
                <input className="form-input" type="date" value={form.due_date} onChange={e=>setForm(f=>({...f,due_date:e.target.value}))} />
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Discount type</label>
                <select className="form-select" value={form.discount_type} onChange={e=>setForm(f=>({...f,discount_type:e.target.value}))}>
                  <option value="none">None</option>
                  <option value="percent">Percent %</option>
                  <option value="flat">Flat amount</option>
                </select>
              </div>
              {form.discount_type !== 'none' && (
                <div className="form-group">
                  <label className="form-label">Discount value</label>
                  <input className="form-input" type="number" value={form.discount_value} onChange={e=>setForm(f=>({...f,discount_value:e.target.value}))} />
                </div>
              )}
            </div>
            <div className="form-group">
              <label className="form-label">VAT / Tax rate (%)</label>
              <input className="form-input" type="number" value={form.vat_rate} onChange={e=>setForm(f=>({...f,vat_rate:e.target.value}))} placeholder="0 = no VAT · 7.5 = Nigerian VAT" />
            </div>
            <div className="form-group">
            <div className="form-group">
              <label className="form-label">Payment account</label>
              <select className="form-select" value={form.bank_account_id||''} onChange={e=>setForm(f=>({...f,bank_account_id:e.target.value}))}>
                <option value="">No bank details</option>
                {bankAccts.map(b => <option key={b.id} value={b.id}>{b.account_name} - {b.bank_name} ({b.currency})</option>)}
              </select>
            </div>
              <label className="form-label">Notes</label>
              <textarea className="form-textarea" rows={2} value={form.notes} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} />
            </div>

            {/* Totals */}
            <div style={{ background:'var(--parchment)', borderRadius:3, padding:'14px 16px', fontSize:13 }}>
              <div style={{ display:'flex', justifyContent:'space-between', marginBottom:5 }}>
                <span>Subtotal</span><span>{formatAmount(subtotal, form.currency)}</span>
              </div>
              {discountAmt > 0 && (
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:5, color:'var(--green)' }}>
                  <span>Discount</span><span>{'\u2212'}{formatAmount(discountAmt, form.currency)}</span>
                </div>
              )}
              {vatAmt > 0 && (
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:5, color:'var(--muted)' }}>
                  <span>VAT ({form.vat_rate}%)</span><span>{formatAmount(vatAmt, form.currency)}</span>
                </div>
              )}
              <div style={{ display:'flex', justifyContent:'space-between', fontWeight:600, fontSize:15, borderTop:'1px solid var(--line)', paddingTop:8, marginTop:8 }}>
                <span>Total</span><span>{formatAmount(total, form.currency)}</span>
              </div>
              {form.currency !== 'NGN' && (
                <div style={{ fontSize:11, color:'var(--muted)', marginTop:5, textAlign:'right' }}>
                  ≈ ₦{totalNGN.toLocaleString('en-NG',{maximumFractionDigits:0})} NGN
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? (isEdit?'Saving\u2026':'Creating\u2026') : (isEdit?'Save changes':'Create invoice')}</button>
        </div>
      </div>
    </div>
  )
}

// \u2500\u2500 INVOICE DETAIL (view, add payment, print) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
function InvoiceDetail({ invoice: inv, credits = [], clients, rates, userId, onClose, onSave, onEdit, bankAccounts = [] }) {
  const [payments, setPayments] = useState([])
  const [items, setItems] = useState([])
  const [itemsLoaded, setItemsLoaded] = useState(false)
  const [payForm, setPayForm] = useState({ amount:'', currency: inv.currency, method:'transfer', paid_at: new Date().toISOString().split('T')[0], reference:'', notes:'' })
  const [bankAccounts2, setBankAccounts2] = useState([])
  useEffect(() => { supabase.from('bank_accounts').select('*').order('is_default',{ascending:false}).order('account_name').then(({data})=>setBankAccounts2(data||[])) }, [])
  useEffect(() => { if (bankAccounts2.length > 0 && !selectedBankId) { const def = bankAccounts2.find(b=>b.is_default); if (def) setSelectedBankId(def.id) } }, [bankAccounts2])
  const defaultBank = bankAccounts2.find(b => b.is_default) || bankAccounts2[0]
  const [selectedBankId, setSelectedBankId] = useState(inv.bank_account_id || '')
  const selectedBank = bankAccounts2.find(b => b.id === selectedBankId) || (selectedBankId ? null : defaultBank)
  async function changeBankAccount(id) {
    setSelectedBankId(id)
    await supabase.from('invoices').update({ bank_account_id: id || null }).eq('id', inv.id)
  }
  const [editingPayment, setEditingPayment] = useState(null)
  const [collectingItem, setCollectingItem] = useState(null)
  const [addingPay, setAddingPay] = useState(false)
  const [saving, setSaving] = useState(false)
  const client = clients.find(c => c.id === inv.client_id)
  const exchangeRate = rates[inv.currency] || 1
  const overpaid = overpaidBy(inv)
  // Dollar credit can settle a naira invoice at today's rate, like a dollar
  // payment can. The database refuses any other mix of currencies.
  const usableCredits = inv.status === 'cancelled' || !(Number(inv.balance_due) > 0) ? []
    : credits.filter(c => c.client_id === inv.client_id && c.balance > 0
        && (c.currency === inv.currency || (inv.currency === 'NGN' && rates[c.currency])))

  useEffect(() => {
    async function load() {
      const [{ data: p }, { data: it }] = await Promise.all([
        supabase.from('payments').select('*').eq('invoice_id', inv.id).order('paid_at'),
        supabase.from('invoice_items').select('*, artworks(image_url, thumbnail_url)').eq('invoice_id', inv.id).order('sort_order'),
      ])
      setPayments(p || [])
      setItems((it || []).map(item => ({ ...item, image_url: item.image_url || item.artworks?.image_url || null, thumbnail_url: item.thumbnail_url || item.artworks?.thumbnail_url || null })))
      setItemsLoaded(true)
      setItemsLoaded(true)
    }
    load()
  }, [inv.id])

  // Asks before a payment takes the invoice past its total. Reads the invoice
  // fresh, as someone else may have just recorded the same payment. Converts
  // currencies the way update_invoice_on_payment() does in the database.
  // Returns how much is over (0 if none), or null if the user backed out.
  async function confirmOverpayment(payment, replaced) {
    const { data: now, error } = await supabase.from('invoices').select('total, amount_paid, currency, exchange_rate').eq('id', inv.id).single()
    if (error) throw error
    const counts = p => p.currency === now.currency ? Number(p.amount)
      : now.currency === 'NGN' ? Number(p.amount_ngn)
      : Number(p.amount_ngn) / (Number(now.exchange_rate) || 1)
    const change = counts(payment) - (replaced ? counts(replaced) : 0)
    const owed = Number(now.total) - Number(now.amount_paid || 0)
    const over = change - owed
    if (change <= 0 || over < 0.01) return 0
    const fmt = n => formatAmount(n, now.currency)
    return confirm(`This is more than the client owes on ${inv.invoice_number}.\n\n`
      + `Invoice total: ${fmt(now.total)}\nAlready paid: ${fmt(now.amount_paid || 0)}\n`
      + `${replaced ? 'Paid after this change' : 'Paid after this payment'}: ${fmt(Number(now.amount_paid || 0) + change)}\nOverpaid by: ${fmt(over)}\n\n`
      + `Check it has not already been recorded.\n\nOK saves it and holds the extra as credit for ${client?.name || 'the client'} to use on another invoice.`) ? over : null
  }

  // Moves whatever this invoice is overpaid by into the client's credit
  async function holdAsCredit() {
    const { data, error } = await supabase.rpc('hold_overpayment_as_credit', { p_invoice: inv.id })
    if (error) throw error
    auditLog('credit.created', { entityType:'client_credit', entityId:data.id, entityLabel:inv.invoice_number, metadata:{ client: client?.name, amount: data.amount, currency: data.currency } })
  }

  // The payment itself is already saved, so a failure here must not read as one
  async function holdAfterPayment() {
    try { await holdAsCredit() }
    catch (err) { alert('The payment was saved, but the extra could not be held as credit: ' + err.message) }
  }

  async function holdExisting() {
    if (!confirm(`Hold ${formatAmount(overpaid, inv.currency)} as credit for ${client?.name || 'this client'}?\n\nIt can then be used on their other invoices.`)) return
    setSaving(true)
    try { await holdAsCredit(); onSave() }
    catch (err) { alert('Could not hold the credit: ' + err.message) }
    finally { setSaving(false) }
  }

  async function applyCredit(credit, amount) {
    if (!(amount > 0)) return alert('Enter a valid amount')
    setSaving(true)
    try {
      const rate = rates[credit.currency] || 1
      const { error } = await supabase.from('payments').insert({
        invoice_id: inv.id,
        amount,
        currency: credit.currency,
        exchange_rate: rate,
        amount_ngn: amount * rate,
        method: 'credit',
        credit_id: credit.id,
        paid_at: new Date().toISOString().split('T')[0],
        reference: credit.source?.invoice_number ? `from ${credit.source.invoice_number}` : null,
        recorded_by: userId,
      })
      if (error) throw error
      auditLog('credit.applied', { entityType:'client_credit', entityId:credit.id, entityLabel:inv.invoice_number, metadata:{ client: client?.name, amount, currency: credit.currency } })
      onSave()
    } catch (err) {
      alert('Could not apply the credit: ' + err.message)
    } finally { setSaving(false) }
  }

  async function addPayment() {
    const amt = parseFloat(payForm.amount)
    if (!amt || amt <= 0) return alert('Enter a valid amount')
    setSaving(true)
    try {
      const payRate = rates[payForm.currency] || 1
      const over = await confirmOverpayment({ amount: amt, currency: payForm.currency, amount_ngn: amt * payRate })
      if (over === null) return
      const { error } = await supabase.from('payments').insert({
        invoice_id: inv.id,
        amount: amt,
        currency: payForm.currency,
        exchange_rate: payRate,
        amount_ngn: amt * payRate,
        method: payForm.method,
        paid_at: payForm.paid_at,
        reference: payForm.reference,
        notes: payForm.notes,
        recorded_by: userId,
      })
      if (error) throw error
      auditLog('payment.added', { entityType:'payment', entityLabel:inv.invoice_number, metadata:{ amount:amt, currency:payForm.currency, method:payForm.method } })
      if (over > 0) await holdAfterPayment()
      onSave()
      onClose()
    } catch (err) {
      alert('Payment failed: ' + err.message)
    } finally { setSaving(false) }
  }

  // Returns true once saved, so the edit row stays open otherwise
  async function updatePayment(paymentId, updates) {
    const amt = parseFloat(updates.amount)
    if (!amt || amt <= 0) return alert('Enter a valid amount')
    setSaving(true)
    try {
      const payRate = rates[updates.currency] || 1
      const over = await confirmOverpayment({ amount: amt, currency: updates.currency, amount_ngn: amt * payRate }, payments.find(p => p.id === paymentId))
      if (over === null) return
      const { error } = await supabase.from('payments').update({
        amount: amt,
        currency: updates.currency,
        exchange_rate: payRate,
        amount_ngn: amt * payRate,
        method: updates.method,
        paid_at: updates.paid_at,
        reference: updates.reference,
        notes: updates.notes,
      }).eq('id', paymentId)
      if (error) throw error
      if (over > 0) await holdAfterPayment()
      onSave()
      return true
    } catch (err) {
      alert('Failed to update payment: ' + err.message)
    } finally { setSaving(false) }
  }

  async function deletePayment(paymentId) {
    const p = payments.find(x => x.id === paymentId)
    if (!confirm(p?.credit_id
      ? Number(p.amount) < 0
        ? 'Undo this credit? The invoice will show as overpaid again and the client will no longer have the credit.'
        : 'Remove this credit from the invoice? It goes back to the client, and the invoice balance will be recalculated.'
      : 'Delete this payment record? The invoice balance will be recalculated.')) return
    setSaving(true)
    try {
      const { error } = await supabase.from('payments').delete().eq('id', paymentId)
      if (error) throw error
      auditLog('payment.deleted', { entityType:'payment', entityId:paymentId, entityLabel:inv.invoice_number })
      onSave()
    } catch (err) {
      alert('Failed to delete payment: ' + err.message)
    } finally { setSaving(false) }
  }

  async function updateStatus(status) {
    // Payments already set the status; this button must not undo that. Reads the
    // invoice fresh, as this window may have opened before it was paid.
    const { data: now, error: readError } = await supabase.from('invoices').select('total, amount_paid').eq('id', inv.id).single()
    if (readError) return alert('Failed to update status: ' + readError.message)
    if (['draft','sent','partial'].includes(status) && Number(now.total) > 0 && Number(now.amount_paid) >= Number(now.total)) {
      return alert(`${inv.invoice_number} is fully paid, so it can't be marked "${status}".\n\nIf the payment is wrong, edit or delete it and the status will update by itself.`)
    }
    const { error } = await supabase.from('invoices').update({ status, updated_at: new Date().toISOString() }).eq('id', inv.id)
    if (error) return alert('Failed to update status: ' + error.message)
    auditLog('invoice.status_changed', { entityType:'invoice', entityId:inv.id, entityLabel:inv.invoice_number, metadata:{ from: inv.status, to: status } })
    cacheInvalidate('invoices')
    onSave(); onClose()
  }

  async function saveNotes(notes) {
    await supabase.from('invoices').update({ notes, updated_at: new Date().toISOString() }).eq('id', inv.id)
    onSave()
  }

  async function printInvoice() {
    if (!itemsLoaded) { alert('Invoice is still loading — please wait a moment and try again'); return }
    const w = window.open('', '_blank', 'width=900,height=700')
    if (!w) { alert('Please allow popups for this site to print invoices'); return }
    w.document.write('<html><body style="font-family:sans-serif;padding:40px;color:#888">Preparing invoice…</body></html>')
    w.document.close()
    let logoB64 = null
    try { const assets = await import('../lib/assets'); logoB64 = assets.LOGO_SMALL_B64 || assets.LOGO_B64 } catch(_) {}
    const html = await buildInvoiceHTML(inv, client, items, payments, logoB64, selectedBank)
    w.document.open()
    w.document.write(html)
    w.document.close()
    w.focus()
    setTimeout(() => { w.print() }, 600)
  }

  // Build the PDF, upload it to the public form-pdfs bucket and return its link + a File for sharing
  async function createInvoicePDFLink() {
    const pdf = await renderInvoicePDF()
    const blob = pdf.output('blob')
    const filename = `${inv.invoice_number}.pdf`.replace(/[\\/:*?"<>|]/g, '')
    const path = `invoices/${inv.id}/${inv.invoice_number.replace(/[^\w.-]/g, '_')}-${Date.now()}.pdf`
    const { error } = await supabase.storage.from('form-pdfs').upload(path, blob, { contentType: 'application/pdf' })
    if (error) throw error
    const url = supabase.storage.from('form-pdfs').getPublicUrl(path).data.publicUrl
    return { url, filename, file: new File([blob], filename, { type: 'application/pdf' }) }
  }

  const [sendMenuOpen, setSendMenuOpen] = useState(false)
  const [sending, setSending] = useState('')
  const [emailDraft, setEmailDraft] = useState(null) // { to, url, file }

  function invoiceMessage(url) {
    const greeting = client?.name ? `Dear ${client.name},` : 'Hello,'
    return `${greeting}\n\nPlease find your invoice ${inv.invoice_number} from Hourglass Gallery here:\n${url}\n\nKind regards,\nHourglass Gallery`
  }

  async function sendByEmail() {
    setSendMenuOpen(false)
    if (!itemsLoaded) { alert('Invoice is still loading — please wait a moment and try again'); return }
    setSending('Creating PDF…')
    try {
      const { url, file } = await createInvoicePDFLink()
      setEmailDraft({ to: client?.email || '', url, file })
    } catch (err) {
      alert('Could not create the invoice PDF: ' + (err.message || err))
    } finally { setSending('') }
  }

  function openEmailDraft() {
    const { to, url, file } = emailDraft
    // mailto can't carry attachments: the link is in the body, and the PDF is downloaded so it can be attached too
    const a = document.createElement('a')
    a.href = URL.createObjectURL(file); a.download = file.name
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    const subject = `Invoice ${inv.invoice_number} — Hourglass Gallery`
    window.location.href = `mailto:${encodeURIComponent(to.trim())}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(invoiceMessage(url))}`
    setEmailDraft(null)
  }

  async function sendByWhatsApp() {
    setSendMenuOpen(false)
    if (!itemsLoaded) { alert('Invoice is still loading — please wait a moment and try again'); return }
    // Open the tab now (while still inside the click) so it isn't blocked as a popup
    const w = window.open('', '_blank')
    if (w) w.document.write('<html><body style="font-family:sans-serif;padding:40px;color:#888">Creating invoice PDF…</body></html>')
    setSending('Creating PDF…')
    try {
      const { url } = await createInvoicePDFLink()
      let phone = (client?.phone_mobile || client?.phone || '').replace(/\D/g, '')
      if (phone.startsWith('0')) phone = '234' + phone.slice(1)
      const waUrl = `https://wa.me/${phone}?text=${encodeURIComponent(invoiceMessage(url))}`
      if (w) w.location.href = waUrl
      else window.open(waUrl, '_blank')
    } catch (err) {
      if (w) w.close()
      alert('Could not create the invoice PDF: ' + (err.message || err))
    } finally { setSending('') }
  }

  async function renderInvoicePDF() {
    let logoB64 = null
    try { const assets = await import('../lib/assets'); logoB64 = assets.LOGO_SMALL_B64 || assets.LOGO_B64 } catch(_) {}
    const html = await buildInvoiceHTML(inv, client, items, payments, logoB64, selectedBank)
    // Render into hidden iframe, then capture with html2canvas
    const iframe = document.createElement('iframe')
    iframe.style.position = 'fixed'
    iframe.style.left = '-9999px'
    iframe.style.width = '650px'
    iframe.style.height = '900px'
    document.body.appendChild(iframe)
    iframe.contentDocument.open()
    iframe.contentDocument.write(html)
    iframe.contentDocument.close()
    await new Promise(res => setTimeout(res, 600))
    const target = iframe.contentDocument.body
    const canvas = await html2canvas(target, { scale: 2, useCORS: true, backgroundColor: '#ffffff' })
    const imgData = canvas.toDataURL('image/jpeg', 0.95)
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
    const pageWidth = pdf.internal.pageSize.getWidth()
    const pageHeight = pdf.internal.pageSize.getHeight()
    const imgWidth = pageWidth
    const imgHeight = (canvas.height * imgWidth) / canvas.width
    let heightLeft = imgHeight
    let position = 0
    pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight)
    heightLeft -= pageHeight
    while (heightLeft > 0) {
      position = heightLeft - imgHeight
      pdf.addPage()
      pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight)
      heightLeft -= pageHeight
    }
    document.body.removeChild(iframe)
    return pdf
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-xl" style={{ maxHeight:'94vh' }}>
        <div className="modal-header">
          <div>
            <div className="modal-title">{inv.invoice_number}</div>
            <div style={{ fontSize:12, color:'var(--muted)', marginTop:2 }}>
              {client?.name}
              {' \u00B7 '}<span style={{ color: STATUS_COLORS[inv.status], fontWeight:500 }}>{inv.status}</span>
            </div>
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button className="btn btn-outline btn-sm" onClick={() => { onClose(); setTimeout(() => onEdit && onEdit(inv), 50) }}>Edit</button>
            <button className="btn btn-outline btn-sm" onClick={() => requestAnimationFrame(printInvoice)}>Print / PDF</button>
            <div style={{ position:'relative' }}>
              <button className="btn btn-primary btn-sm" disabled={!!sending} onClick={() => setSendMenuOpen(o => !o)}>
                {sending || 'Send ▾'}
              </button>
              {sendMenuOpen && (
                <>
                  <div style={{ position:'fixed', inset:0, zIndex:10 }} onClick={() => setSendMenuOpen(false)} />
                  <div style={{ position:'absolute', right:0, top:'calc(100% + 4px)', zIndex:11, background:'var(--surface,#fff)', border:'1px solid var(--line)', borderRadius:3, boxShadow:'0 4px 14px rgba(0,0,0,.12)', minWidth:150, padding:4 }}>
                    <button className="btn btn-ghost btn-sm" style={{ width:'100%', justifyContent:'flex-start' }} onClick={sendByEmail}>Email</button>
                    <button className="btn btn-ghost btn-sm" style={{ width:'100%', justifyContent:'flex-start' }} onClick={sendByWhatsApp}>WhatsApp</button>
                  </div>
                </>
              )}
            </div>
            {true && (
              <button className="btn btn-ghost btn-sm" style={{ color:'var(--red,#c0392b)' }}
                onClick={async () => {
                  if (!confirm(inv.amount_paid > 0 ? 'This invoice has recorded payments. Permanently delete anyway? This cannot be undone.' : 'Permanently delete this invoice? This cannot be undone.')) return
                  const { error } = await supabase.from('invoices').delete().eq('id', inv.id)
                  if (error) return alert('Failed to delete invoice: ' + error.message)
                  auditLog('invoice.deleted', { entityType:'invoice', entityId:inv.id, entityLabel:inv.invoice_number })
                  cacheInvalidate('invoices')
                  onSave(); onClose()
                }}>Delete</button>
            )}
            <button className="btn btn-ghost btn-icon" onClick={onClose}>{'\u2715'}</button>
          </div>
        </div>
        <div className="modal-body" style={{ display:'grid', gridTemplateColumns:'1fr 300px', gap:24 }}>
          {/* Items */}
          <div>
            <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:10 }}>Line items</div>
            {items.map(it => (
              <div key={it.id} style={{ display:'flex', justifyContent:'space-between', gap:12, padding:'10px 0', borderBottom:'1px solid var(--line-soft)' }}>
                {(it.item_type === 'artwork' || !it.item_type || it.thumbnail_url || it.image_url || it.cover_url) && (
                  (it.thumbnail_url || it.image_url || it.cover_url)
                    ? <img src={it.thumbnail_url || it.image_url || it.cover_url} alt="" loading="lazy" decoding="async"
                        style={{ width:52, height:52, objectFit:'cover', borderRadius:2, border:'1px solid var(--line)', flexShrink:0 }} />
                    : <div style={{ width:52, height:52, background:'var(--parchment)', borderRadius:2, flexShrink:0 }} />
                )}
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontWeight:500 }}>{it.title}</div>
                  <div style={{ fontSize:12, color:'var(--muted)' }}>{it.artist_name} {'\u00B7'} {it.year} {'\u00B7'} {it.medium}</div>
                  {it.ownership === 'consignment' && it.commission_rate && (
                    <div style={{ fontSize:11, color:'var(--amber)', marginTop:2 }}>
                      Consignment {'\u2014'} gallery: {it.commission_rate}% ({'\u20A6'}{Math.round(it.line_total * it.commission_rate / 100).toLocaleString()}) · owner: {100 - it.commission_rate}% ({'\u20A6'}{Math.round(it.line_total * (100 - it.commission_rate) / 100).toLocaleString()})
                    </div>
                  )}
                  {(it.item_type === 'artwork' || !it.item_type) && (
                    <div style={{ marginTop:6 }}>
                      <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                        <input type="checkbox" style={{ width:18, height:18, cursor:'pointer' }}
                          checked={it.delivered || false}
                          onChange={async e => {
                            const checked = e.target.checked
                            const now = new Date().toISOString()
                            if (checked) { setCollectingItem(it.id); return }
                            await supabase.from('invoice_items').update({ delivered: false, delivered_at: null, collected_by: null }).eq('id', it.id)
                            setItems(prev => prev.map(i => i.id === it.id ? { ...i, delivered: false, delivered_at: null, collected_by: null } : i))
                            cacheInvalidate('invoices')
                          }}
                        />
                        <span onClick={() => it.delivered && setCollectingItem(it.id)}
                          style={{ color: it.delivered ? 'var(--green,#27ae60)' : '#b8862a', fontWeight:500, fontSize:12, cursor: it.delivered ? 'pointer' : 'default' }}>
                          {it.delivered
                            ? `Collected${it.delivered_at ? ' - ' + new Date(it.delivered_at).toLocaleDateString('en-GB') : ''}${it.collected_by ? ' by ' + it.collected_by : ''}`
                            : 'Pending collection'}
                        </span>
                        {it.delivered && <button onClick={() => setCollectingItem(it.id)} style={{ background:'none', border:'none', cursor:'pointer', color:'var(--muted)', fontSize:11, textDecoration:'underline' }}>edit</button>}
                      </div>
                      {collectingItem === it.id && (
                        <CollectionEditRow item={it}
                          onCancel={() => setCollectingItem(null)}
                          onSave={async (vals) => {
                            await supabase.from('invoice_items').update({ delivered: true, delivered_at: vals.date, collected_by: vals.agent }).eq('id', it.id)
                            setItems(prev => prev.map(i => i.id === it.id ? { ...i, delivered: true, delivered_at: vals.date, collected_by: vals.agent } : i))
                            cacheInvalidate('invoices')
                            setCollectingItem(null)
                          }} />
                      )}
                    </div>
                  )}
                </div>
                <div style={{ textAlign:'right' }}>
                  <div style={{ fontWeight:500 }}>{formatAmount(it.line_total, inv.currency)}</div>
                  <div style={{ fontSize:11, color:'var(--muted)' }}>{it.quantity} {'\u00D7'} {formatAmount(it.unit_price, inv.currency)}</div>
                </div>
              </div>
            ))}

            {/* Totals */}
            <div style={{ marginTop:14, padding:'12px 0', fontSize:13 }}>
              {inv.discount_value > 0 && (
                <div style={{ display:'flex', justifyContent:'space-between', color:'var(--green)', marginBottom:5 }}>
                  <span>Discount</span><span>{'\u2212'}{formatAmount(inv.discount_value, inv.currency)}</span>
                </div>
              )}
              {inv.vat_amount > 0 && (
                <div style={{ display:'flex', justifyContent:'space-between', color:'var(--muted)', marginBottom:5 }}>
                  <span>VAT ({inv.vat_rate}%)</span><span>{formatAmount(inv.vat_amount, inv.currency)}</span>
                </div>
              )}
              <div style={{ display:'flex', justifyContent:'space-between', fontWeight:600, fontSize:15, borderTop:'1px solid var(--line)', paddingTop:8 }}>
                <span>Total</span><span>{formatAmount(inv.total, inv.currency)}</span>
              </div>
              {inv.currency !== 'NGN' && (
                <div style={{ textAlign:'right', fontSize:11, color:'var(--muted)', marginTop:4 }}>
                  {'\u2248'} {'\u20A6'}{Number(inv.total_ngn).toLocaleString('en-NG',{maximumFractionDigits:0})} at invoice rate
                </div>
              )}
            </div>

            {/* Payment history */}
            <div style={{ marginTop:16 }}>
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:10 }}>Payment history</div>
              {/* Paid before the move from Tessera, which brought no payment records */}
              {Number(inv.earlier_paid) > 0 && (
                <div style={{ padding:'8px 0', borderBottom:'1px solid var(--line-soft)', fontSize:13 }}>
                  <span style={{ fontWeight:500 }}>{formatAmount(inv.earlier_paid, inv.currency)}</span>
                  <span style={{ color:'var(--muted)', marginLeft:8 }}>paid earlier, from Tessera. Already counted, so don't enter it again.</span>
                </div>
              )}
              {payments.length === 0
                ? !(Number(inv.earlier_paid) > 0) && <div style={{ fontSize:13, color:'var(--muted)' }}>No payments recorded</div>
                : payments.map(p => (
                  editingPayment === p.id ? (
                    <div key={p.id} style={{ padding:'10px 0', borderBottom:'1px solid var(--line-soft)', background:'var(--surface-1,#f8f7f5)' }}>
                      <PaymentEditRow payment={p} rates={rates}
                        onCancel={() => setEditingPayment(null)}
                        onSave={async (vals) => { if (await updatePayment(p.id, vals)) setEditingPayment(null) }} />
                    </div>
                  ) : (
                    <div key={p.id} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'8px 0', borderBottom:'1px solid var(--line-soft)', fontSize:13 }}>
                      <div>
                        <span style={{ fontWeight:500 }}>{formatAmount(p.amount, p.currency)}</span>
                        <span style={{ color:'var(--muted)', marginLeft:8 }}>{paymentMethodLabel(p)} {'\u00B7'} {p.paid_at}</span>
                        {p.reference && <span style={{ color:'var(--muted)', marginLeft:8, fontSize:11 }}>ref: {p.reference}</span>}
                      </div>
                      <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                        <div style={{ color:'var(--muted)', fontSize:11 }}>
                          {p.currency !== 'NGN' && Number(p.amount) > 0 && `\u2248 \u20A6${Number(p.amount_ngn).toLocaleString('en-NG',{maximumFractionDigits:0})}`}
                        </div>
                        {/* Voucher and credit payments are fixed; delete one to put its value back */}
                        {!p.voucher_id && !p.credit_id && <button onClick={() => setEditingPayment(p.id)} style={{ background:'none', border:'none', cursor:'pointer', color:'var(--muted)', fontSize:12 }}>Edit</button>}
                        <button onClick={() => deletePayment(p.id)} style={{ background:'none', border:'none', cursor:'pointer', color:'var(--red,#c0392b)', fontSize:12 }}>{p.credit_id ? 'Undo' : 'Delete'}</button>
                      </div>
                    </div>
                  )
                ))
              }
              <div style={{ marginTop:12, display:'flex', justifyContent:'space-between', fontWeight:500 }}>
                <span>Balance due</span>
                <span style={{ color: Number(inv.balance_due) > 0 ? 'var(--amber)' : 'var(--green)' }}>
                  {overpaid > 0 ? formatAmount(0, inv.currency) : formatAmount(inv.balance_due, inv.currency)}
                </span>
              </div>
              {overpaid > 0 && (
                <div style={{ marginTop:10, padding:'10px 12px', background:'var(--parchment)', borderRadius:3, display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, fontSize:13 }}>
                  <span>Overpaid by <strong>{formatAmount(overpaid, inv.currency)}</strong></span>
                  <button className="btn btn-outline btn-sm" onClick={holdExisting} disabled={saving}>Hold as client credit</button>
                </div>
              )}
            </div>
          </div>

          {/* Right: add payment + status */}
          <div style={{ display:'flex', flexDirection:'column', gap:14 }}>
            <div>
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:10 }}>Invoice status</div>
              <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
                {['draft','sent','partial','paid','cancelled'].map(s => (
                  <button key={s} className={`btn btn-sm ${inv.status === s ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => requestAnimationFrame(() => updateStatus(s))} style={{ textTransform:'capitalize' }}>{s}</button>
                ))}
              </div>
            </div>

            {usableCredits.length > 0 && (
              <div style={{ background:'var(--parchment)', padding:'12px 14px', borderRadius:3 }}>
                <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:8 }}>Client credit</div>
                {usableCredits.map(c => (
                  <CreditRow key={c.id} credit={c} invoice={inv} rate={rates[c.currency] || 1} saving={saving} onApply={amt => applyCredit(c, amt)} />
                ))}
              </div>
            )}

            <div style={{ borderTop:'1px solid var(--line)', paddingTop:14 }}>
              <div style={{ fontSize:11, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:10 }}>Record payment</div>
              <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
                <div className="form-group">
                  <label className="form-label">Amount</label>
                  <input className="form-input" type="number" value={payForm.amount} onChange={e=>setPayForm(f=>({...f,amount:e.target.value}))} placeholder="0.00" />
                </div>
                <div className="form-group">
                  <label className="form-label">Currency</label>
                  <select className="form-select" value={payForm.currency} onChange={e=>setPayForm(f=>({...f,currency:e.target.value}))}>
                    {CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code}</option>)}
                  </select>
                  {payForm.currency !== 'NGN' && rates[payForm.currency] && (
                    <div style={{ fontSize:11, color:'var(--muted)', marginTop:3 }}>
                      1 {payForm.currency} = ₦{rates[payForm.currency]?.toLocaleString()}
                    </div>
                  )}
                </div>
                <div className="form-group">
                  <label className="form-label">Method</label>
                  <select className="form-select" value={payForm.method} onChange={e=>setPayForm(f=>({...f,method:e.target.value}))}>
                    {METHODS.map(m => <option key={m} value={m} style={{ textTransform:'capitalize' }}>{m}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">Date</label>
                  <input className="form-input" type="date" value={payForm.paid_at} onChange={e=>setPayForm(f=>({...f,paid_at:e.target.value}))} />
                </div>
                <div className="form-group">
                  <label className="form-label">Reference / transaction ID</label>
                  <input className="form-input" value={payForm.reference} onChange={e=>setPayForm(f=>({...f,reference:e.target.value}))} />
                </div>
                <button className="btn btn-gold" onClick={addPayment} disabled={saving}>
                  {saving ? 'Recording\u2026' : 'Record payment'}
                </button>
              </div>
            </div>

            {/* Payment account */}
            <div style={{ background:'var(--parchment)', padding:'12px 14px', borderRadius:3, marginBottom:12 }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:8 }}>
                <div style={{ fontSize:10, textTransform:'uppercase', letterSpacing:'.07em', color:'var(--muted)' }}>Payment account</div>
                <select className="form-select" style={{ width:'auto', fontSize:11, padding:'2px 8px' }}
                  value={selectedBankId} onChange={e => changeBankAccount(e.target.value)}>
                  <option value="">No bank details</option>
                  {bankAccounts2.map(b => <option key={b.id} value={b.id}>{b.account_name} ({b.currency})</option>)}
                </select>
              </div>
              {selectedBank ? (
                <div>
                  <div style={{ fontSize:13, fontWeight:500 }}>{selectedBank.account_name}</div>
                  <div style={{ fontSize:12, color:'var(--muted)', marginTop:2 }}>{selectedBank.bank_name}</div>
                  <div style={{ fontSize:12, marginTop:2 }}>Account: {selectedBank.account_number}</div>
                  {selectedBank.sort_code && <div style={{ fontSize:12 }}>Sort code: {selectedBank.sort_code}</div>}
                  {selectedBank.routing_number && <div style={{ fontSize:12 }}>Routing: {selectedBank.routing_number}</div>}
                  {selectedBank.swift_bic && <div style={{ fontSize:12 }}>SWIFT/BIC: {selectedBank.swift_bic}</div>}
                </div>
              ) : (
                <div style={{ fontSize:12, color:'var(--muted)', fontStyle:'italic' }}>No bank details on this invoice</div>
              )}
            </div>

            {/* Editable notes */}
            <div style={{ background:'var(--parchment)', padding:'12px 14px', borderRadius:3, fontSize:12 }}>
              <div style={{ fontSize:10, textTransform:'uppercase', letterSpacing:'.07em', color:'var(--muted)', marginBottom:6 }}>Notes</div>
              <textarea className="form-textarea" rows={2} style={{ fontSize:12 }}
                defaultValue={inv.notes||''}
                onBlur={async e => {
                  if (e.target.value !== (inv.notes||'')) {
                    await supabase.from('invoices').update({ notes: e.target.value, updated_at: new Date().toISOString() }).eq('id', inv.id)
                    onSave()
                  }
                }}
                placeholder="Add notes to this invoice..." />
            </div>




          </div>
        </div>
      </div>
      {emailDraft && (
        <div className="modal-overlay" style={{ zIndex:1100 }}>
          <div className="modal" style={{ maxWidth:440 }}>
            <div className="modal-header">
              <div className="modal-title">Email invoice {inv.invoice_number}</div>
              <button className="btn btn-ghost btn-icon" onClick={() => setEmailDraft(null)}>{'✕'}</button>
            </div>
            <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:10 }}>
              <div className="form-group">
                <label className="form-label">To</label>
                <input className="form-input" type="email" autoFocus value={emailDraft.to}
                  onChange={e => setEmailDraft(d => ({ ...d, to: e.target.value }))}
                  placeholder="client@example.com" />
              </div>
              <div style={{ fontSize:12, color:'var(--muted)' }}>
                The PDF is ready. Your email app opens with a link to it in the message, and the PDF downloads so you can attach it as well.
              </div>
              <a href={emailDraft.url} target="_blank" rel="noopener noreferrer" style={{ fontSize:12 }}>Preview PDF</a>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setEmailDraft(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={openEmailDraft}>Open email</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// One of the client's credits, offered against an invoice they still owe on.
// Starts at the most that can be used: the credit left or the balance due.
function CreditRow({ credit, invoice, rate, saving, onApply }) {
  const sameCurrency = credit.currency === invoice.currency
  const owed = Number(invoice.balance_due) / (sameCurrency ? 1 : rate)
  const [amount, setAmount] = useState(String(Math.min(credit.balance, Math.floor(owed * 100 + 1e-6) / 100)))
  return (
    <div style={{ marginBottom:8 }}>
      <div style={{ fontSize:13, marginBottom:6 }}>
        <strong>{formatAmount(credit.balance, credit.currency)}</strong> available
        {credit.source?.invoice_number && <span style={{ color:'var(--muted)', fontSize:11 }}> from {credit.source.invoice_number}</span>}
      </div>
      <div style={{ display:'flex', gap:8 }}>
        <input className="form-input" type="number" aria-label={`Credit to use in ${credit.currency}`} style={{ flex:1, minWidth:0 }} value={amount} onChange={e => setAmount(e.target.value)} />
        <button className="btn btn-gold btn-sm" disabled={saving} onClick={() => onApply(parseFloat(amount))}>Apply credit</button>
      </div>
      {!sameCurrency && Number(amount) > 0 && (
        <div style={{ fontSize:11, color:'var(--muted)', marginTop:4 }}>
          Pays {formatAmount(Number(amount) * rate, invoice.currency)} at 1 {credit.currency} = {formatAmount(rate, 'NGN')}
        </div>
      )}
    </div>
  )
}

function CollectionEditRow({ item, onSave, onCancel }) {
  const [agent, setAgent] = useState(item.collected_by || '')
  const [date, setDate] = useState(item.delivered_at ? item.delivered_at.split('T')[0] : new Date().toISOString().split('T')[0])
  return (
    <div style={{ display:'flex', gap:8, alignItems:'flex-end', marginTop:6, padding:'8px 10px', background:'var(--surface-1,#f8f7f5)', borderRadius:3 }}>
      <div className="form-group" style={{ marginBottom:0 }}>
        <label className="form-label">Collected by</label>
        <input className="form-input" style={{ width:160 }} value={agent} onChange={e=>setAgent(e.target.value)} placeholder="Agent / staff name" />
      </div>
      <div className="form-group" style={{ marginBottom:0 }}>
        <label className="form-label">Date</label>
        <input className="form-input" type="date" style={{ width:150 }} value={date} onChange={e=>setDate(e.target.value)} />
      </div>
      <button className="btn btn-primary btn-sm" onClick={() => onSave({ agent, date: new Date(date).toISOString() })}>Save</button>
      <button className="btn btn-outline btn-sm" onClick={onCancel}>Cancel</button>
    </div>
  )
}

function PaymentEditRow({ payment, rates, onSave, onCancel }) {
  const [vals, setVals] = useState({
    amount: payment.amount,
    currency: payment.currency,
    method: payment.method,
    paid_at: payment.paid_at,
    reference: payment.reference || '',
    notes: payment.notes || '',
  })
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:8, padding:'4px 8px' }}>
      <div style={{ display:'flex', gap:8 }}>
        <input className="form-input" type="number" style={{ width:120 }} value={vals.amount} onChange={e=>setVals(v=>({...v,amount:e.target.value}))} placeholder="Amount" />
        <select className="form-select" style={{ width:90 }} value={vals.currency} onChange={e=>setVals(v=>({...v,currency:e.target.value}))}>
          {['NGN','USD','GBP','EUR'].map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <input className="form-input" style={{ width:120 }} value={vals.method} onChange={e=>setVals(v=>({...v,method:e.target.value}))} placeholder="Method" />
        <input className="form-input" type="date" style={{ width:140 }} value={vals.paid_at} onChange={e=>setVals(v=>({...v,paid_at:e.target.value}))} />
      </div>
      <div style={{ display:'flex', gap:8 }}>
        <input className="form-input" style={{ flex:1 }} value={vals.reference} onChange={e=>setVals(v=>({...v,reference:e.target.value}))} placeholder="Reference" />
        <button className="btn btn-primary btn-sm" onClick={() => onSave(vals)}>Save</button>
        <button className="btn btn-outline btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}

async function buildInvoiceHTML(inv, client, items, payments, logoB64, bankAccount) {
  const bal = Number(inv.balance_due||0)
  function e(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;') }
  // Fetch images as data URLs — required for html2canvas (Download PDF/WhatsApp path)
  // Use cache:no-store + timestamp to bypass any stale opaque service worker cache entries
  const itemsWithImages = await Promise.all(items.map(async it => {
    const imgSrc = it.thumbnail_url || it.image_url || it.cover_url
    if (!imgSrc) return it
    try {
      const url = imgSrc + (imgSrc.includes('?') ? '&' : '?') + '_t=' + Date.now()
      const resp = await fetch(url, { cache: 'no-store', mode: 'cors' })
      if (!resp.ok) throw new Error('HTTP ' + resp.status)
      const blob = await resp.blob()
      const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob) })
      return { ...it, _imgData: dataUrl }
    } catch(err) {
      console.warn('Could not embed image for', it.title, ':', err.message)
      return it
    }
  }))
  // Postal address only — no phone numbers on the invoice. Country alone (it defaults to Nigeria) isn't an address.
  const addressLines = []
  if (client) {
    const street = client.street || client.address
    const region = [client.city, [client.state, client.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ')
    if (street) addressLines.push(street)
    if (client.suburb) addressLines.push(client.suburb)
    if (region) addressLines.push(region)
    if (addressLines.length && client.country) addressLines.push(client.country)
  }
  const logoHtml = logoB64
    ? `<img src='${logoB64}' style='height:28px;object-fit:contain;display:block;'>`
    : `<div style="font-size:15px;font-weight:300;letter-spacing:.04em">HOURGLASS GALLERY</div>`
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${e(inv.invoice_number)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,Helvetica,sans-serif;color:#1a1714;padding:32px 36px;max-width:600px;margin:0 auto;font-size:12px}
.header{display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:18px;border-bottom:2px solid #1a1714;margin-bottom:24px}
.inv-no{font-size:11px;color:#6b6760;font-family:Georgia,serif}
.status-badge{margin-top:5px;font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
table{width:100%;border-collapse:collapse}
td{padding:13px 8px;border-bottom:1px solid #ece8e1;vertical-align:middle}
.td-img{width:52px;padding:8px 8px 8px 0;vertical-align:middle}
.td-title{padding:9px 11px;vertical-align:middle}
.td-amt{text-align:right;white-space:nowrap;padding:9px 0;vertical-align:middle;font-size:12px}
.art-img{width:44px;height:44px;object-fit:cover;border-radius:2px;display:block}
.art-placeholder{width:44px;height:44px;background:#f0ece7;border-radius:2px}
.total-row td{font-weight:600;font-size:13px;border-top:2px solid #1a1714;border-bottom:none;padding-top:11px}
.footer{margin-top:36px;padding-top:14px;border-top:1px solid #e8e3db;font-size:9px;color:#999;line-height:1.8}
@media print{@page{margin:0;size:A4 portrait}body{padding:20px 24px;max-width:100%}}
</style></head><body>
<div class="header">
  <div>${logoHtml}</div>
  <div style="text-align:right">
    <div class="inv-no">${e(inv.invoice_number)}</div>
    ${inv.issue_date?'<div style="font-size:9px;color:#aaa;margin-top:3px">Issued: '+e(inv.issue_date)+'</div>':''}
    ${inv.status==='paid'?'<div class="status-badge" style="color:#27ae60">Paid</div>':''}
    ${inv.status==='partial'?'<div class="status-badge" style="color:#b8862a">Partial payment</div>':''}
  </div>
</div>
${client?`<div style="margin-bottom:24px"><div style="font-size:8px;text-transform:uppercase;letter-spacing:.07em;color:#aaa;margin-bottom:5px">Invoice to</div><div style="font-weight:600;font-size:12px">${e(client.name)}</div>${client.company?`<div style="font-size:11px;color:#6b6760">${e(client.company)}</div>`:''}${client.email?`<div style="font-size:11px;color:#6b6760">${e(client.email)}</div>`:''}${addressLines.map(l=>`<div style="font-size:11px;color:#6b6760">${e(l)}</div>`).join('')}</div>`:''}
<table><tbody>
${itemsWithImages.map(it=>`<tr>
  <td class="td-img">${it._imgData?`<img src="${it._imgData}" class="art-img" alt="">`:'<div class="art-placeholder"></div>'}</td>
  <td class="td-title">
    <span style="font-weight:600;font-size:10px;color:#1a1714">${e(it.title)}</span>
    ${it.artist_name?'<br><span style="font-size:11px;color:#1a1714">'+e(it.artist_name)+'</span>':''}
    ${it.year?'<br><span style="font-size:11px;color:#1a1714">'+e(it.year)+'</span>':''}
    ${it.medium?'<br><span style="font-size:11px;color:#1a1714">'+e(it.medium)+'</span>':''}
    ${it.dimensions?'<br><span style="font-size:11px;color:#1a1714">'+e(it.dimensions)+' '+(it.dimension_unit==='cm'?'cm':'in')+'</span>':''}
  </td>
  <td class="td-amt">${formatAmount(it.line_total,inv.currency)}</td>
</tr>`).join('')}
${Number(inv.vat_amount)>0?`<tr><td></td><td style="text-align:right;color:#6b6760;font-size:11px">VAT (${inv.vat_rate}%)</td><td class="td-amt">${formatAmount(inv.vat_amount,inv.currency)}</td></tr>`:''}
<tr class="total-row"><td></td><td style="text-align:right">Total</td><td class="td-amt">${formatAmount(inv.total,inv.currency)}</td></tr>
${payments.length>0||Number(inv.earlier_paid)>0?`<tr><td></td><td style="text-align:right;color:#2d6a4f;font-size:11px">Amount paid</td><td class="td-amt" style="color:#2d6a4f">${formatAmount(inv.amount_paid,inv.currency)}</td></tr>`:''}
${bal>0?`<tr><td></td><td style="text-align:right;font-weight:600">Balance due</td><td class="td-amt" style="font-weight:600;color:#92600a">${formatAmount(bal,inv.currency)}</td></tr>`:''}
</tbody></table>
${inv.notes?`<div style="margin-top:18px;font-size:11px;color:#6b6760;padding:10px 12px;background:#f8f7f5;border-radius:3px;">${e(inv.notes)}</div>`:''}
${payments.length>0||Number(inv.earlier_paid)>0?`<div style="margin-top:24px"><div style="font-size:8px;text-transform:uppercase;letter-spacing:.07em;color:#aaa;margin-bottom:8px">Payment history</div>${Number(inv.earlier_paid)>0?`<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid #ece8e1;font-size:11px"><span style="color:#6b6760">Earlier payments</span><span>${formatAmount(inv.earlier_paid,inv.currency)}</span></div>`:''}${payments.map(p=>`<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid #ece8e1;font-size:11px"><span style="color:#6b6760">${p.paid_at?e(p.paid_at)+' &middot; ':''}${e(paymentMethodLabel(p))}${p.reference?' &middot; '+e(p.reference):''}</span><span>${formatAmount(p.amount,p.currency)}</span></div>`).join('')}</div>`:''}
${(() => {
  const bank = bankAccount || null
  if (!bank) return ''
  let h = '<div style="margin-top:24px;padding:14px 16px;background:#faf8f5;border:1px solid #e8e3db;border-radius:3px">'
  h += '<div style="font-size:8px;text-transform:uppercase;letter-spacing:.07em;color:#999;margin-bottom:6px">Payment Account</div>'
  h += '<div style="font-weight:600;font-size:12px">' + bank.account_name + '</div>'
  h += '<div style="font-size:11px;color:#666">' + bank.bank_name + '</div>'
  h += '<div style="font-size:11px">Account: ' + bank.account_number + '</div>'
  if (bank.sort_code) h += '<div style="font-size:11px">Sort code: ' + bank.sort_code + '</div>'
  if (bank.routing_number) h += '<div style="font-size:11px">Routing: ' + bank.routing_number + '</div>'
  if (bank.swift_bic) h += '<div style="font-size:11px">SWIFT/BIC: ' + bank.swift_bic + '</div>'
  h += '</div>'
  return h
})()}
${Number(inv.vat_amount)>0?'<div style="margin-top:12px;font-size:11px">VAT ID: 2622452552846</div>':''}
<div class="footer"><div>Hourglass Gallery</div><div>298C Akin Olugbade Street, Victoria Island, Lagos</div><div>info@hourglassgallery.com</div></div>
</body></html>`
}
