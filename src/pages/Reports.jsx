import { useState, useEffect, useMemo } from 'react'
import { supabase, fetchAll } from '../lib/supabase'
import { formatAmount } from '../lib/currencies'
import { fetchClientCredits, creditTotals, overpaidBy } from '../lib/clientCredits'

const GROUPS = [
  {
    id: 'artist',
    label: 'Artist Reports',
    desc: 'Consignment, sales, collection and returns for a given artist',
    entity: 'artist',
    reports: [
      { id: 'consignment', label: 'Consignment', period: false },
      { id: 'sales',       label: 'Sales',       period: true  },
      { id: 'collection',  label: 'Collection',  period: true  },
      { id: 'returns',     label: 'Returns',     period: true  },
    ],
  },
  {
    id: 'consignor',
    label: 'Consignor Reports',
    desc: 'Consignment, sales, collection and returns for a given consignor',
    entity: 'consignor',
    reports: [
      { id: 'consignment', label: 'Consignment', period: false },
      { id: 'sales',       label: 'Sales',       period: true  },
      { id: 'collection',  label: 'Collection',  period: true  },
      { id: 'returns',     label: 'Returns',     period: true  },
    ],
  },
  {
    id: 'client',
    label: 'Client Reports',
    desc: 'Purchases by client, statements of outstanding balances and client credit',
    entity: 'client',
    reports: [
      { id: 'sales',       label: 'Sales by client',      period: true  },
      { id: 'outstanding', label: 'Outstanding payments', period: false },
      { id: 'credit',      label: 'Client credit',        period: false },
    ],
  },
  {
    id: 'sales',
    label: 'Sales Reports',
    desc: 'Revenue and outstanding balances across all invoices',
    entity: null,
    reports: [
      { id: 'sales',      label: 'Sales',                period: true  },
      { id: 'receivable', label: 'Accounts receivable',  period: false },
    ],
  },
  {
    id: 'artwork',
    label: 'Artwork Reports',
    desc: 'Inventory movement — sold, collected, pending, received, on loan and in safekeeping',
    entity: null,
    reports: [
      { id: 'sold',       label: 'Artworks sold',            period: true  },
      { id: 'collection', label: 'Collection report',        period: true  },
      { id: 'pending',    label: 'Pending collection',       period: false, client: true, sort: 'pending' },
      { id: 'safekeeping', label: 'Safekeeping',             period: false, client: true, sort: 'safekeeping' },
      { id: 'received',   label: 'Acquired / consigned',     period: true  },
      { id: 'loaned',     label: 'Works on loan',            period: false, loanee: true },
    ],
  },
]

const DASH = '—'

// Sort options per report; the first entry is the default
const SORTS = {
  pending: [
    { id: 'date_desc',   label: 'Invoice date (newest)' },
    { id: 'date_asc',    label: 'Invoice date (oldest)' },
    { id: 'client',      label: 'Client (A–Z, grouped)' },
    { id: 'artist',      label: 'Artist (A–Z)' },
    { id: 'title',       label: 'Artwork (A–Z)' },
    { id: 'value_desc',  label: 'Value (highest)' },
  ],
  safekeeping: [
    { id: 'received_desc', label: 'Date received (newest)' },
    { id: 'received_asc',  label: 'Date received (oldest)' },
    { id: 'return_asc',    label: 'Expected return (soonest)' },
    { id: 'client',        label: 'Client (A–Z, grouped)' },
    { id: 'artist',        label: 'Artist (A–Z)' },
    { id: 'title',         label: 'Artwork (A–Z)' },
    { id: 'value_desc',    label: 'Declared value (highest)' },
  ],
}

const SAFEKEEPING_STATUS = {
  in_storage: 'In storage',
  overdue:    'Overdue',
  returned:   'Returned',
}

// Three receiving routes for artworks.
const OWNERSHIP_LABEL = {
  gallery:      'Gallery owned',
  artist_owned: 'Artist consignment',
  consignment:  'Client / estate consignment',
}

// The two consignment routes are reported strictly separately: works consigned
// directly by an artist belong to the artist reports, works consigned by a
// third party or estate belong to the consignor reports.
const CONSIGNMENT_OWNERSHIP = { artist: 'artist_owned', consignor: 'consignment' }

// Consigned works still held by the gallery and offered for sale
const STILL_HELD = ['Available', 'Reserved']

function workValue(w) {
  // price is a free-text field, so only trust the numeric columns
  return Number(w.consignment_price || w.retail_price || w.valuation || 0)
}

// Thumbnail cell. Prefer the artwork's own image over the snapshot stored on
// the invoice line, so reports reflect the current image.
function thumb(w) {
  return { img: w?.thumbnail_url || w?.image_url || null }
}
function itemThumb(it) {
  return { img: it.thumbnail_url || it.image_url || it.cover_url || null }
}
const THUMB_COL = ''

export default function Reports() {
  const [groupId, setGroupId]   = useState('artist')
  const [subId, setSubId]       = useState('consignment')
  const [entityId, setEntityId] = useState('')       // artist id, or consignor name
  const [artworks, setArtworks] = useState([])
  const [artists, setArtists]   = useState([])
  const [invoices, setInvoices] = useState([])
  const [consignors, setConsignors] = useState([])
  const [loanees, setLoanees]   = useState([])
  const [loaneeId, setLoaneeId] = useState('')
  const [clientId, setClientId] = useState('')
  const [sorts, setSorts]       = useState(() => Object.fromEntries(Object.entries(SORTS).map(([k, v]) => [k, v[0].id])))
  const [safekeeping, setSafekeeping] = useState([])
  const [payments, setPayments] = useState([])
  const [credits, setCredits]   = useState([])
  const [skStatus, setSkStatus] = useState('in_storage')
  const [consignScope, setConsignScope] = useState('available') // available | all
  const [loading, setLoading]   = useState(true)
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date(); d.setMonth(d.getMonth() - 3)
    return d.toISOString().split('T')[0]
  })
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().split('T')[0])

  useEffect(() => {
    async function load() {
      const [a, w, inv, cons, loan, sk, pay, cr] = await Promise.all([
        fetchAll('artists', { order: 'name' }),
        fetchAll('artworks', { order: 'created_at' }),
        supabase.from('invoices')
          .select('*, clients(name, prefix, company, email, phone, phone_mobile, street, address, city, state, country), invoice_items(id, artwork_id, title, artist_name, consignor_name, item_type, delivered, delivered_at, collected_by, line_total, sort_order, thumbnail_url, image_url, cover_url)')
          .order('created_at', { ascending: false })
          .limit(2000)
          .then(r => r.data || []),
        supabase.from('consignors').select('*').order('name').then(r => r.data || []),
        supabase.from('loanees').select('*').order('name').then(r => r.data || []),
        supabase.from('safekeeping_items').select('*, clients(name, email, phone, phone_mobile)').order('received_at', { ascending: false }).then(r => r.data || []),
        // Statements go to clients, so never serve payments from cache
        fetchAll('payments', { order: 'paid_at', cache: false }),
        fetchClientCredits(),
      ])
      // Overdue is derived, matching the Safekeeping page
      const today = new Date().toISOString().split('T')[0]
      const skRows = sk.map(x => ({
        ...x,
        status: x.status === 'in_storage' && x.expected_return && x.expected_return < today ? 'overdue' : x.status,
      }))
      setArtists(a); setArtworks(w); setInvoices(inv); setConsignors(cons); setLoanees(loan); setSafekeeping(skRows)
      setPayments(pay)
      setCredits(cr)
      setLoading(false)
    }
    load()
  }, [])

  const group  = GROUPS.find(g => g.id === groupId)
  const sub    = group.reports.find(r => r.id === subId) || group.reports[0]

  const artistMap  = useMemo(() => Object.fromEntries(artists.map(a => [a.id, a])), [artists])
  const artworkMap = useMemo(() => Object.fromEntries(artworks.map(w => [w.id, w])), [artworks])

  // Consignor names actually present on stock, merged with the consignors table
  const consignorNames = useMemo(() => {
    const set = new Set()
    artworks.forEach(w => {
      if (w.ownership === 'consignment' && w.consignor_name) set.add(w.consignor_name)
    })
    consignors.forEach(c => { if (c.name) set.add(c.name) })
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [artworks, consignors])

  // Flatten invoice lines once, resolving artist/consignor from the linked artwork
  // Gift card invoices count towards what is owed, not sales: the sale counts when the card is redeemed
  const items = useMemo(() => invoices.filter(inv => !inv.is_gift_card).flatMap(inv =>
    (inv.invoice_items || []).map(it => {
      const aw = artworkMap[it.artwork_id]
      return {
        ...it,
        invoice_number: inv.invoice_number,
        invoice_status: inv.status,
        client_id: inv.client_id || null,
        client_name: inv.clients?.name || DASH,
        client_email: inv.clients?.email || null,
        client_phone: inv.clients?.phone || null,
        issue_date: inv.issue_date,
        currency: inv.currency,
        artist_id: aw?.artist_id || null,
        artist_label: (aw && artistMap[aw.artist_id]?.name) || it.artist_name || DASH,
        // Only third-party/estate consignments carry a consignor
        consignor_label: it.consignor_name || aw?.consignor_name || null,
        thumbnail_url: aw?.thumbnail_url || aw?.image_url || it.thumbnail_url,
      }
    })), [invoices, artworkMap, artistMap])

  // Scope helpers — when no entity is picked, the report covers everything
  function matchesEntity(w) {
    if (!group.entity || !entityId) return true
    return group.entity === 'artist' ? w.artist_id === entityId : w.consignor_name === entityId
  }
  function itemMatchesEntity(it) {
    if (!group.entity || !entityId) return true
    return group.entity === 'artist' ? it.artist_id === entityId : it.consignor_label === entityId
  }

  // Clients offered in the client dropdown: only those with rows in the
  // current report, with a count of their works
  const reportClients = useMemo(() => {
    const map = {}
    const add = (id, name) => {
      if (!id) return
      if (!map[id]) map[id] = { id, name: name || DASH, count: 0 }
      map[id].count++
    }
    if (sub.id === 'pending') items.forEach(it => { if (isPending(it)) add(it.client_id, it.client_name) })
    if (sub.id === 'safekeeping') safekeeping.forEach(x => { if (skMatchesStatus(x, skStatus)) add(x.client_id, x.clients?.name) })
    return Object.values(map).sort((a, b) => a.name.localeCompare(b.name))
  }, [sub.id, items, safekeeping, skStatus])

  // Clients with issued invoices, for the Client Reports picker. The count
  // shows open invoices on the outstanding report and issued invoices otherwise.
  const invoiceClients = useMemo(() => {
    const map = {}
    invoices.forEach(inv => {
      if (!inv.client_id || !ISSUED.includes(inv.status)) return
      if (!map[inv.client_id]) map[inv.client_id] = { id: inv.client_id, name: inv.clients?.name || DASH, issued: 0, open: 0, credits: 0 }
      map[inv.client_id].issued++
      if (isOpenInvoice(inv)) map[inv.client_id].open++
    })
    credits.forEach(c => { if (map[c.client_id]) map[c.client_id].credits++ })
    return Object.values(map).sort((a, b) => a.name.localeCompare(b.name))
  }, [invoices, credits])

  const inPeriod    = d => d && d >= dateFrom && d <= dateTo
  const entityLabel = !entityId ? null
    : group.entity === 'artist' ? artistMap[entityId]?.name
    : group.entity === 'client' ? invoiceClients.find(c => c.id === entityId)?.name
    : entityId

  const report = useMemo(() => {
    if (loading) return null
    return buildReport({
      groupId, subId, group, sub, entityLabel,
      artworks, items, invoices, artistMap,
      matchesEntity, itemMatchesEntity, inPeriod, dateFrom, dateTo,
      loanees, loaneeId, clientId, sortId: sub.sort && sorts[sub.sort],
      safekeeping, skStatus, payments, credits, entityId, consignScope,
    })
  }, [loading, groupId, subId, entityId, artworks, items, invoices, artistMap, dateFrom, dateTo, loanees, loaneeId, clientId, sorts, safekeeping, skStatus, payments, credits, consignScope])

  if (loading) return <div style={{ color:'var(--muted)' }}>Loading reports{'…'}</div>

  function pickGroup(g) {
    setGroupId(g.id)
    setSubId(g.reports[0].id)
    setEntityId('')
    setClientId('')
  }

  return (
    <div>
      <div className="page-header flex items-center justify-between">
        <div>
          <div className="page-title">Reports</div>
          <div className="page-subtitle">Gallery financial and inventory reports</div>
        </div>
        <button className="btn btn-outline" onClick={() => printReport(report)}>
          Print this report
        </button>
      </div>

      {/* Group selector */}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))', gap:10, marginBottom:16 }}>
        {GROUPS.map(g => (
          <div key={g.id} onClick={() => pickGroup(g)}
            style={{ padding:'14px 16px', border:`1px solid ${groupId===g.id?'var(--ink)':'var(--line)'}`, borderRadius:3, cursor:'pointer', background: groupId===g.id?'var(--ink)':'var(--white)', transition:'all 150ms' }}>
            <div style={{ fontSize:13, fontWeight:500, color: groupId===g.id?'var(--white)':'var(--ink)', marginBottom:4 }}>{g.label}</div>
            <div style={{ fontSize:11, color: groupId===g.id?'rgba(255,255,255,.6)':'var(--muted)', lineHeight:1.45 }}>{g.desc}</div>
          </div>
        ))}
      </div>

      {/* Controls: sub-report dropdown, entity picker, date range */}
      <div style={{ display:'flex', gap:10, alignItems:'center', flexWrap:'wrap', marginBottom:20, background:'var(--parchment)', padding:'12px 16px', borderRadius:3 }}>
        <span style={{ fontSize:13, color:'var(--muted)' }}>Report:</span>
        <select className="form-select" style={{ width:200 }} value={sub.id} onChange={e => { setSubId(e.target.value); setClientId('') }}>
          {group.reports.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>

        {group.entity === 'artist' && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Artist:</span>
            <select className="form-select" style={{ width:220 }} value={entityId} onChange={e => setEntityId(e.target.value)}>
              <option value="">All artists</option>
              {artists.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </>
        )}

        {group.entity === 'consignor' && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Consignor:</span>
            <select className="form-select" style={{ width:220 }} value={entityId} onChange={e => setEntityId(e.target.value)}>
              <option value="">All consignors</option>
              {consignorNames.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </>
        )}

        {group.entity === 'client' && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Client:</span>
            <select className="form-select" style={{ width:260 }} value={entityId} onChange={e => setEntityId(e.target.value)}>
              <option value="">All clients</option>
              {invoiceClients
                .filter(c => c.id === entityId || (sub.id === 'outstanding' ? c.open > 0 : sub.id === 'credit' ? c.credits > 0 : true))
                .map(c => <option key={c.id} value={c.id}>
                  {c.name} ({sub.id === 'outstanding' ? `${c.open} open` : sub.id === 'credit' ? c.credits : c.issued})
                </option>)}
            </select>
          </>
        )}

        {sub.loanee && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Loanee:</span>
            <select className="form-select" style={{ width:220 }} value={loaneeId} onChange={e => setLoaneeId(e.target.value)}>
              <option value="">All loanees</option>
              {loanees.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </>
        )}

        {sub.client && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Client:</span>
            <select className="form-select" style={{ width:240 }} value={clientId} onChange={e => setClientId(e.target.value)}>
              <option value="">All clients</option>
              {reportClients.map(c => <option key={c.id} value={c.id}>{c.name} ({c.count})</option>)}
            </select>
          </>
        )}

        {sub.id === 'consignment' && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Works:</span>
            <select className="form-select" style={{ width:200 }} value={consignScope} onChange={e => setConsignScope(e.target.value)}>
              <option value="available">Available (incl. reserved)</option>
              <option value="all">All, including sold</option>
            </select>
          </>
        )}

        {sub.id === 'safekeeping' && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Status:</span>
            <select className="form-select" style={{ width:170 }} value={skStatus} onChange={e => { setSkStatus(e.target.value); setClientId('') }}>
              <option value="in_storage">In storage</option>
              <option value="overdue">Overdue only</option>
              <option value="returned">Returned</option>
              <option value="all">All</option>
            </select>
          </>
        )}

        {sub.sort && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Sort by:</span>
            <select className="form-select" style={{ width:210 }} value={sorts[sub.sort]} onChange={e => setSorts(s => ({ ...s, [sub.sort]: e.target.value }))}>
              {SORTS[sub.sort].map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </>
        )}

        {sub.period && (
          <>
            <span style={{ fontSize:13, color:'var(--muted)' }}>Period:</span>
            <input type="date" className="form-input" style={{ width:150 }} value={dateFrom} onChange={e=>setDateFrom(e.target.value)} />
            <span style={{ fontSize:13, color:'var(--muted)' }}>to</span>
            <input type="date" className="form-input" style={{ width:150 }} value={dateTo} onChange={e=>setDateTo(e.target.value)} />
          </>
        )}
      </div>

      <ReportView report={report} />
    </div>
  )
}

// ── REPORT BUILDER ──────────────────────────────────────────────────────────
// Every report resolves to the same shape so the screen and print renderers
// can share one code path:
//   { title, subtitle, note, stats: [{n,l,color}], sections: [{heading, columns, rows, footer}] }

function buildReport(ctx) {
  const { groupId, subId } = ctx
  if (groupId === 'artist' || groupId === 'consignor') {
    if (subId === 'consignment') return consignmentReport(ctx)
    if (subId === 'sales')       return entitySalesReport(ctx)
    if (subId === 'collection')  return entityCollectionReport(ctx)
    if (subId === 'returns')     return returnsReport(ctx)
  }
  if (groupId === 'client') {
    if (subId === 'sales')       return clientSalesReport(ctx)
    if (subId === 'outstanding') return outstandingReport(ctx)
    if (subId === 'credit')      return creditReport(ctx)
  }
  if (groupId === 'sales') {
    if (subId === 'sales')      return soldReport(ctx)
    if (subId === 'receivable') return receivableReport(ctx)
  }
  if (groupId === 'artwork') {
    if (subId === 'sold')       return soldReport(ctx)
    if (subId === 'collection') return collectionReport(ctx)
    if (subId === 'pending')    return pendingReport(ctx)
    if (subId === 'received')   return receivedReport(ctx)
    if (subId === 'loaned')     return loanedReport(ctx)
    if (subId === 'safekeeping') return safekeepingReport(ctx)
  }
  return { title: 'Report', sections: [] }
}

function scopeLine(ctx) {
  const all = { artist: 'All artists', consignor: 'All consignors', client: 'All clients' }
  return ctx.entityLabel || all[ctx.group.entity] || null
}
function periodLine(ctx) {
  return ctx.sub.period ? `Period: ${ctx.dateFrom} to ${ctx.dateTo}` : null
}
function subtitleFor(ctx) {
  return [scopeLine(ctx), periodLine(ctx)].filter(Boolean).join('  ·  ') || null
}

function consignmentReport(ctx) {
  const { artworks, artistMap, matchesEntity, group } = ctx
  const byArtist = group.entity === 'artist'
  // Artist reports cover works consigned by the artist; consignor reports cover
  // works consigned by third parties and estates. Never both.
  const ownership = CONSIGNMENT_OWNERSHIP[group.entity]
  const availableOnly = ctx.consignScope !== 'all'
  const works = artworks.filter(w => w.ownership === ownership && matchesEntity(w)
    && (!availableOnly || STILL_HELD.includes(w.availability || 'Available')))

  // Consignor-facing figures: only the price agreed with the owner, never the
  // gallery's retail price. commission_rate 0 means a fixed (net) price.
  const cur      = w => w.consignment_currency || 'NGN'
  const price    = w => Number(w.consignment_price || 0)
  const isFixed  = w => Number(w.commission_rate) === 0
  const rate     = w => Number(w.commission_rate ?? 40)
  const net      = w => isFixed(w) ? price(w) : Math.round(price(w) * (100 - rate(w)) / 100)

  const buckets = {}
  works.forEach(w => {
    const k = byArtist
      ? (artistMap[w.artist_id]?.name || 'Unknown artist')
      : (w.consignor_name || 'Unspecified consignor')
    if (!buckets[k]) buckets[k] = []
    buckets[k].push(w)
  })
  const owner = byArtist ? 'artist' : 'consignor'
  const statusColor = s => s === 'Sold' ? 'var(--red)' : s === 'Reserved' ? 'var(--amber)' : s === 'Available' ? 'var(--green)' : undefined

  return {
    title: byArtist ? 'Artist consignment' : 'Consignor consignment',
    subtitle: [subtitleFor(ctx), availableOnly ? 'Available and reserved works' : 'All works, including sold'].filter(Boolean).join('  ·  '),
    note: (byArtist
      ? 'Works consigned directly by the artist.'
      : 'Works consigned by third parties and estates. Consignments direct from artists are covered by the Artist Reports.')
      + ` Prices are as agreed with the ${owner}. On commission, the ${owner} receives the price less the stated commission; on a fixed price, the ${owner} receives the price shown.`,
    stats: [
      { n: works.length, l: availableOnly ? 'Works available' : 'Consigned works', color: 'var(--amber)' },
      { n: Object.keys(buckets).length, l: byArtist ? 'Artists' : 'Consignors' },
    ],
    sections: Object.entries(buckets)
      .sort((a, b) => b[1].length - a[1].length)
      .map(([name, ws]) => {
        return {
          heading: `${name} — ${ws.length} work${ws.length !== 1 ? 's' : ''}`,
          columns: [THUMB_COL, 'Title', ...(byArtist ? [] : ['Artist']), 'Year', 'Medium', 'Status', 'Price', 'Terms', `Net to ${owner}`],
          rows: ws.map(w => [
            thumb(w),
            { text: w.title, bold: true },
            ...(byArtist ? [] : [{ text: artistMap[w.artist_id]?.name || DASH, muted: true }]),
            { text: w.year || DASH, muted: true },
            { text: w.medium || DASH, muted: true },
            { text: w.availability || DASH, color: statusColor(w.availability) },
            { text: price(w) ? formatAmount(price(w), cur(w)) : DASH },
            { text: isFixed(w) ? 'Fixed price' : `Less ${rate(w)}% commission`, muted: true },
            { text: price(w) ? formatAmount(net(w), cur(w)) : DASH, bold: true },
          ]),
        }
      }),
    empty: availableOnly
      ? (byArtist ? 'No available works consigned by this artist' : 'No available consigned works')
      : (byArtist ? 'No works consigned by this artist' : 'No third-party or estate consignments on record'),
  }
}

function entitySalesReport(ctx) {
  const { items, itemMatchesEntity, inPeriod, group } = ctx
  const rows = items.filter(it => it.invoice_status === 'paid' && inPeriod(it.issue_date) && itemMatchesEntity(it))
  const total = rows.reduce((s, it) => s + Number(it.line_total || 0), 0)

  return {
    title: `${group.label.replace(' Reports','')} sales`,
    subtitle: subtitleFor(ctx),
    stats: [
      { n: rows.length, l: 'Works sold', color: 'var(--green)' },
      { n: formatAmount(total, 'NGN'), l: 'Total value' },
    ],
    sections: [{
      columns: ['#', THUMB_COL, 'Title', 'Artist', group.entity === 'consignor' ? 'Consignor' : 'Client', 'Invoice', 'Date', 'Sale price'],
      rows: rows.map((it, i) => [
        { text: String(i + 1), muted: true },
        itemThumb(it),
        { text: it.title, bold: true },
        { text: it.artist_label, muted: true },
        { text: (group.entity === 'consignor' ? it.consignor_label : it.client_name) || DASH },
        { text: it.invoice_number },
        { text: it.issue_date, muted: true },
        { text: formatAmount(it.line_total, it.currency), color: 'var(--green)', bold: true },
      ]),
    }],
    empty: 'No sales in this period',
  }
}

function entityCollectionReport(ctx) {
  const { items, itemMatchesEntity, inPeriod, group } = ctx
  const rows = items
    .filter(it => it.delivered && it.delivered_at && inPeriod(it.delivered_at.slice(0, 10)) && itemMatchesEntity(it))
    .sort((a, b) => (b.delivered_at || '').localeCompare(a.delivered_at || ''))

  return {
    title: `${group.label.replace(' Reports','')} collection`,
    subtitle: subtitleFor(ctx),
    stats: [{ n: rows.length, l: 'Collected in period', color: 'var(--amber)' }],
    sections: [{
      columns: [THUMB_COL, 'Artwork', 'Artist', 'Client', 'Invoice', 'Collected by', 'Collection date', 'Value'],
      rows: rows.map(it => [
        itemThumb(it),
        { text: it.title, bold: true },
        { text: it.artist_label, muted: true },
        { text: it.client_name },
        { text: it.invoice_number },
        { text: it.collected_by || DASH, muted: true },
        { text: new Date(it.delivered_at).toLocaleDateString('en-GB'), muted: true },
        { text: formatAmount(it.line_total, it.currency) },
      ]),
    }],
    empty: 'No collections recorded in this period',
  }
}

function returnsReport(ctx) {
  const { artworks, artistMap, matchesEntity, inPeriod, group } = ctx
  const all = artworks.filter(w => w.availability === 'Returned' && matchesEntity(w))
  // Works returned before returned_at was introduced have no date — surface them
  // separately rather than silently dropping them from a period-filtered view.
  const dated   = all.filter(w => w.returned_at && inPeriod(w.returned_at))
    .sort((a, b) => (b.returned_at || '').localeCompare(a.returned_at || ''))
  const undated = all.filter(w => !w.returned_at)

  const row = w => [
    thumb(w),
    { text: w.title, bold: true },
    { text: artistMap[w.artist_id]?.name || DASH, muted: true },
    { text: w.consignor_name || DASH, muted: true },
    { text: w.year || DASH, muted: true },
    { text: w.medium || DASH, muted: true },
    { text: w.returned_at || DASH, muted: true },
    { text: formatAmount(workValue(w), w.consignment_currency || 'NGN') },
  ]
  const columns = [THUMB_COL, 'Title', 'Artist', 'Consignor', 'Year', 'Medium', 'Returned', 'Value']

  return {
    title: `${group.label.replace(' Reports','')} returns`,
    subtitle: subtitleFor(ctx),
    note: undated.length
      ? `${undated.length} returned work${undated.length !== 1 ? 's have' : ' has'} no return date recorded, so ${undated.length !== 1 ? 'they fall' : 'it falls'} outside the period filter and ${undated.length !== 1 ? 'are' : 'is'} listed separately below. Set a return date on the artwork to bring ${undated.length !== 1 ? 'them' : 'it'} into the dated report.`
      : null,
    stats: [
      { n: dated.length, l: 'Returned in period', color: 'var(--amber)' },
      { n: all.length, l: 'Returned works (all time)' },
    ],
    sections: [
      { heading: undated.length ? 'Returned in period' : undefined, columns, rows: dated.map(row) },
      ...(undated.length ? [{ heading: 'No return date recorded', columns, rows: undated.map(row) }] : []),
    ],
    empty: 'No returned works on record',
  }
}

function soldReport(ctx) {
  const { items, inPeriod } = ctx
  const rows = items.filter(it => it.invoice_status === 'paid' && inPeriod(it.issue_date))
  const total = rows.reduce((s, it) => s + Number(it.line_total || 0), 0)

  return {
    title: 'Artworks sold',
    subtitle: periodLine(ctx),
    stats: [
      { n: rows.length, l: 'Works sold', color: 'var(--green)' },
      { n: formatAmount(total, 'NGN'), l: 'Total revenue' },
      { n: rows.length ? formatAmount(total / rows.length, 'NGN') : DASH, l: 'Average sale price' },
    ],
    sections: [{
      columns: ['#', THUMB_COL, 'Title', 'Artist', 'Client', 'Invoice', 'Date', 'Sale price'],
      rows: rows.map((it, i) => [
        { text: String(i + 1), muted: true },
        itemThumb(it),
        { text: it.title, bold: true },
        { text: it.artist_label, muted: true },
        { text: it.client_name },
        { text: it.invoice_number },
        { text: it.issue_date, muted: true },
        { text: formatAmount(it.line_total, it.currency), color: 'var(--green)', bold: true },
      ]),
      footer: ['', '', '', '', '', '', 'Total', { text: formatAmount(total, 'NGN'), color: 'var(--green)', bold: true }],
    }],
    empty: 'No sales in this period',
  }
}

// Receivables less the credit clients hold, per currency. Kept as its own figure
// because one client's credit doesn't reduce what another client owes.
function netOfCredit(owed, credits) {
  const held = Object.fromEntries(creditTotals(credits))
  return [...new Set([...Object.keys(owed), ...Object.keys(held)])].sort().map(c => ({
    currency: c, owed: owed[c] || 0, held: held[c] || 0, net: (owed[c] || 0) - (held[c] || 0),
  }))
}

function receivableReport(ctx) {
  const { invoices, credits } = ctx
  const open = invoices.filter(inv => ['sent', 'partial'].includes(inv.status) && Number(inv.balance_due) > 0)
  const today = new Date().toISOString().split('T')[0]

  const byCurrency = {}
  open.forEach(inv => {
    const cur = inv.currency || 'NGN'
    if (!byCurrency[cur]) byCurrency[cur] = { currency: cur, total: 0, invoices: [] }
    byCurrency[cur].total += Number(inv.balance_due || 0)
    byCurrency[cur].invoices.push(inv)
  })
  const groups = Object.values(byCurrency).sort((a, b) => b.total - a.total)
  const net = netOfCredit(Object.fromEntries(groups.map(g => [g.currency, g.total])), credits).filter(n => n.held > 0)

  // What each credit holder owes in the same currency, so staff can see whose
  // balance the credit could clear
  const holders = byClientAndCurrency(
    credits.filter(c => c.balance > 0),
    c => ({ key: c.client_id, name: clientName(c.clients) }),
    c => c.currency,
  ).map(b => {
    const held = b.rows.reduce((s, c) => s + c.balance, 0)
    const owes = open.filter(i => i.client_id === b.client.key && (i.currency || 'NGN') === b.currency)
      .reduce((s, i) => s + Number(i.balance_due), 0)
    return { ...b, held, owes, net: owes - held }
  })

  return {
    title: 'Accounts receivable',
    stats: [
      { n: open.length, l: 'Open invoices', color: 'var(--amber)' },
      { n: open.filter(i => i.status === 'partial').length, l: 'Partially paid' },
      ...groups.map(g => ({ n: formatAmount(g.total, g.currency), l: `${g.currency} outstanding (${g.invoices.length})`, color: 'var(--amber)' })),
      ...net.flatMap(n => [
        { n: formatAmount(n.held, n.currency), l: `${n.currency} client credit held`, color: 'var(--blue)' },
        { n: netText(n.net, n.currency), l: `${n.currency} net of credit` },
      ]),
    ],
    note: 'Balances are shown in the original invoice currency.'
      + (holders.length ? ' Client credit is money already received for future purchases. It is owed to those clients until it is used, so the net figure is receivables less credit held.' : ''),
    sections: [...groups.map(g => ({
      heading: `${g.currency} — ${formatAmount(g.total, g.currency)} outstanding`,
      columns: ['Invoice', 'Client', 'Invoice total', 'Paid', 'Balance due', 'Status', 'Due date'],
      rows: g.invoices.map(inv => {
        const overdue = inv.due_date && inv.due_date < today
        return [
          { text: inv.invoice_number, bold: true },
          { text: inv.clients?.name || DASH },
          { text: formatAmount(inv.total, inv.currency) },
          { text: formatAmount(inv.amount_paid || 0, inv.currency), color: 'var(--green)' },
          { text: formatAmount(inv.balance_due, inv.currency) + (overdue ? '  OVERDUE' : ''), color: overdue ? 'var(--red)' : 'var(--amber)', bold: true },
          { text: inv.status },
          { text: inv.due_date || DASH, color: overdue ? 'var(--red)' : undefined, muted: !overdue },
        ]
      }),
      footer: ['', '', '', 'Subtotal', { text: formatAmount(g.total, g.currency), color: 'var(--amber)', bold: true }, '', ''],
    })), {
      heading: 'Client credit held',
      columns: ['Client', 'Currency', 'Credit held', 'Client owes', 'Net position'],
      rows: holders.map(h => [
        { text: h.client.name, bold: true },
        { text: h.currency },
        { text: formatAmount(h.held, h.currency), color: 'var(--blue)', bold: true },
        { text: h.owes > 0 ? formatAmount(h.owes, h.currency) : DASH, color: h.owes > 0 ? 'var(--amber)' : undefined },
        { text: netText(h.net, h.currency) },
      ]),
    }],
    empty: 'No outstanding balances',
  }
}

// ── CLIENT REPORTS ──────────────────────────────────────────────────────────

// Invoices that count as a purchase: issued to the client, whether paid or not
const ISSUED = ['sent', 'partial', 'paid']
const PAY_STATUS = { sent: 'Unpaid', partial: 'Part paid', paid: 'Paid' }

function isOpenInvoice(inv) {
  return ['sent', 'partial'].includes(inv.status) && Number(inv.balance_due) > 0
}

// A net balance in words, as a bare minus sign is easy to misread
function netText(net, currency) {
  if (Math.abs(net) < 0.01) return 'Nil'
  return formatAmount(Math.abs(net), currency) + (net < 0 ? ' in credit' : ' owed')
}

// Client-facing dates, e.g. 4 Mar 2026
function fmtDate(d) {
  if (!d) return DASH
  return new Date(String(d).slice(0, 10) + 'T00:00:00')
    .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

function clientName(c) {
  if (!c) return 'Unknown client'
  return [c.prefix, c.name].filter(Boolean).join(' ')
}

// Name, company, address and contact line for a statement heading
function clientBlock(c) {
  if (!c) return null
  const address = [c.street || c.address, c.city, c.state, c.country].filter(Boolean).join(', ')
  return [clientName(c), c.company, address, c.email, c.phone_mobile || c.phone].filter(Boolean).join('  ·  ')
}

// Splits rows into one bucket per client and currency, ordered by client name
// then currency, so every section carries a single-currency total.
function byClientAndCurrency(list, clientOf, currencyOf) {
  const buckets = {}
  list.forEach(x => {
    const k = `${clientOf(x).key}|${currencyOf(x)}`
    if (!buckets[k]) buckets[k] = { client: clientOf(x), currency: currencyOf(x), rows: [] }
    buckets[k].rows.push(x)
  })
  return Object.values(buckets).sort((a, b) =>
    a.client.name.localeCompare(b.client.name) || a.currency.localeCompare(b.currency))
}

function currencyTotals(list, cur, amount) {
  const totals = {}
  list.forEach(x => { totals[cur(x)] = (totals[cur(x)] || 0) + Number(amount(x) || 0) })
  return Object.entries(totals).sort((a, b) => a[0].localeCompare(b[0]))
}

function clientSalesReport(ctx) {
  const { items, inPeriod, entityId } = ctx
  const rows = items
    .filter(it => ISSUED.includes(it.invoice_status) && inPeriod(it.issue_date) && (!entityId || it.client_id === entityId))
    .sort((a, b) =>
      String(a.issue_date || '').localeCompare(String(b.issue_date || '')) ||
      String(a.invoice_number).localeCompare(String(b.invoice_number)) ||
      (a.sort_order || 0) - (b.sort_order || 0))

  const cur = it => it.currency || 'NGN'
  const totals = currencyTotals(rows, cur, it => it.line_total)
  const invoiceCount = new Set(rows.map(it => it.invoice_number)).size
  const clientOf = it => ({ key: it.client_id || it.client_name, name: it.client_name })

  const sections = byClientAndCurrency(rows, clientOf, cur).map(b => {
    const total = b.rows.reduce((s, it) => s + Number(it.line_total || 0), 0)
    return {
      heading: entityId
        ? `${b.currency} purchases — ${formatAmount(total, b.currency)}`
        : `${b.client.name} — ${b.currency} — ${b.rows.length} item${b.rows.length !== 1 ? 's' : ''}`,
      columns: [THUMB_COL, 'Item', 'Artist', 'Invoice', 'Date', 'Payment', 'Price'],
      rows: b.rows.map(it => [
        itemThumb(it),
        { text: it.title, bold: true },
        { text: it.artist_label, muted: true },
        { text: it.invoice_number },
        { text: fmtDate(it.issue_date), muted: true },
        { text: PAY_STATUS[it.invoice_status] || it.invoice_status, color: it.invoice_status === 'paid' ? 'var(--green)' : 'var(--amber)' },
        { text: formatAmount(it.line_total, it.currency), bold: true },
      ]),
      footer: ['', '', '', '', '', 'Total', { text: formatAmount(total, b.currency), bold: true }],
    }
  })

  return {
    title: 'Sales by client',
    subtitle: [entityId ? clientBlock(invoiceClient(ctx, entityId)) : 'All clients', periodLine(ctx)].filter(Boolean).join('  ·  '),
    note: 'Covers every invoice issued in the period, paid or not; draft and cancelled invoices are excluded. Prices are line prices before any invoice-level discount or VAT, in the currency of each invoice.',
    stats: [
      { n: rows.length, l: 'Items purchased', color: 'var(--green)' },
      { n: invoiceCount, l: 'Invoices' },
      ...(entityId ? [] : [{ n: new Set(rows.map(it => it.client_id || it.client_name)).size, l: 'Clients' }]),
      ...totals.map(([c, t]) => ({ n: formatAmount(t, c), l: `${c} total` })),
    ],
    sections,
    empty: entityId ? 'No purchases by this client in this period' : 'No sales in this period',
  }
}

function invoiceClient(ctx, clientId) {
  return ctx.invoices.find(inv => inv.client_id === clientId)?.clients || null
}

function outstandingReport(ctx) {
  const { invoices, payments, entityId, artworks, artistMap } = ctx
  const credits = ctx.credits.filter(c => c.balance > 0 && (!entityId || c.client_id === entityId))
  const today = new Date().toISOString().split('T')[0]
  const artworkArtist = Object.fromEntries(artworks.map(w => [w.id, artistMap[w.artist_id]?.name]))
  const open = invoices
    .filter(inv => isOpenInvoice(inv) && (!entityId || inv.client_id === entityId))
    .sort((a, b) => String(a.issue_date || '').localeCompare(String(b.issue_date || '')))

  const openIds = new Set(open.map(inv => inv.id))
  const paysByInvoice = {}
  payments.forEach(p => {
    if (!openIds.has(p.invoice_id)) return
    if (!paysByInvoice[p.invoice_id]) paysByInvoice[p.invoice_id] = []
    paysByInvoice[p.invoice_id].push(p)
  })
  Object.values(paysByInvoice).forEach(ps => ps.sort((a, b) => String(a.paid_at || '').localeCompare(String(b.paid_at || ''))))

  const cur = inv => inv.currency || 'NGN'
  const totals = currencyTotals(open, cur, inv => inv.balance_due)
  const overdue = open.filter(inv => inv.due_date && inv.due_date < today).length
  const lastPayment = Object.values(paysByInvoice).flat()
    .filter(p => !p.credit_id)
    .reduce((m, p) => (p.paid_at && p.paid_at > m ? p.paid_at : m), '')
  const clientOf = inv => ({ key: inv.client_id || inv.clients?.name, name: clientName(inv.clients) })

  // Each open invoice is followed by the payments received against it, so the
  // client can see at a glance what is owed and what has already been paid.
  const invoiceRows = inv => {
    const isOverdue = inv.due_date && inv.due_date < today
    const lines = (inv.invoice_items || [])
      .slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      .filter(it => it.title)
      // Title and artist, preferring the linked artwork's current artist
      .map(it => [it.title, artworkArtist[it.artwork_id] || it.artist_name].filter(Boolean).join(' — '))
    const details = [
      lines.length ? lines.join('; ') : null,
      inv.due_date ? `Due ${fmtDate(inv.due_date)}` : null,
    ].filter(Boolean).join('  ·  ')
    const pays = paysByInvoice[inv.id] || []
    // Invoices moved over from Tessera carry only a paid-to-date total, with no
    // payment records behind it. Show whatever amount_paid isn't covered by a
    // dated payment as one undated line, converting the way the payment
    // trigger does.
    const recorded = pays.reduce((s, p) => s + Number(
      p.currency === inv.currency ? p.amount
        : inv.currency === 'NGN' ? p.amount_ngn
        : p.amount_ngn / (Number(inv.exchange_rate) || 1)) || 0, 0)
    const undated = Math.round((Number(inv.amount_paid || 0) - recorded) * 100) / 100
    const undatedRow = undated > 0 ? [[
      '',
      { text: 'Not itemised', muted: true },
      { text: '↳ Earlier payments received — dates not itemised', muted: true },
      '',
      { text: formatAmount(undated, inv.currency), color: 'var(--green)', muted: true },
      '',
    ]] : []
    return [
      [
        { text: inv.invoice_number, bold: true },
        { text: fmtDate(inv.issue_date) },
        { text: details || DASH },
        { text: formatAmount(inv.total, inv.currency) },
        { text: formatAmount(inv.amount_paid || 0, inv.currency), color: Number(inv.amount_paid) > 0 ? 'var(--green)' : undefined, muted: !(Number(inv.amount_paid) > 0) },
        { text: formatAmount(inv.balance_due, inv.currency) + (isOverdue ? '  OVERDUE' : ''), color: isOverdue ? 'var(--red)' : 'var(--amber)', bold: true },
      ],
      ...undatedRow,
      ...(pays.length || undatedRow.length
        ? pays.map(p => [
            '',
            { text: fmtDate(p.paid_at), muted: true },
            { text: p.credit_id ? (Number(p.amount) < 0 ? '↳ Moved to client credit' : ['↳ Client credit applied', p.reference].filter(Boolean).join('  ·  ')) : ['↳ Payment received', p.method && p.method !== 'other' ? `by ${p.method}` : null, p.reference ? `ref ${p.reference}` : null].filter(Boolean).join('  ·  '), muted: true },
            '',
            { text: formatAmount(p.amount, p.currency || inv.currency), color: 'var(--green)', muted: true },
            '',
          ])
        : [['', '', { text: '↳ No payments received yet', muted: true }, '', '', '']]),
    ]
  }

  const sections = byClientAndCurrency(open, clientOf, cur).map(b => {
    const total = b.rows.reduce((s, inv) => s + Number(inv.balance_due || 0), 0)
    const n = b.rows.length
    const summary = `${formatAmount(total, b.currency)} outstanding on ${n} invoice${n !== 1 ? 's' : ''}`
    const contact = entityId ? '' : [b.rows[0].clients?.email, b.rows[0].clients?.phone_mobile || b.rows[0].clients?.phone].filter(Boolean).join(' · ')
    const held = credits.filter(c => c.client_id === b.rows[0].client_id && c.currency === b.currency).reduce((s, c) => s + c.balance, 0)
    return {
      heading: entityId
        ? `${b.currency} — ${summary}`
        : `${b.client.name} — ${b.currency} — ${summary}${contact ? `  (${contact})` : ''}`,
      columns: ['Invoice', 'Date', 'Details', 'Invoice total', 'Paid', 'Balance due'],
      rows: [
        ...b.rows.flatMap(invoiceRows),
        ...(held > 0 ? [
          ['', '', '', '', { text: 'Balance due' }, { text: formatAmount(total, b.currency) }],
          ['', '', '', '', { text: 'Less credit on account' }, { text: '−' + formatAmount(held, b.currency), color: 'var(--green)' }],
        ] : []),
      ],
      footer: ['', '', '', '', 'Total due', held > 0
        ? { text: total > held ? formatAmount(total - held, b.currency) : netText(total - held, b.currency), color: total > held ? 'var(--amber)' : 'var(--green)', bold: true }
        : { text: formatAmount(total, b.currency), color: 'var(--amber)', bold: true }],
    }
  })

  return {
    title: entityId ? 'Statement of outstanding balances' : 'Outstanding payments',
    subtitle: [entityId ? clientBlock(invoiceClient(ctx, entityId)) : 'All clients', `As at ${fmtDate(today)}`].filter(Boolean).join('  ·  '),
    note: 'Balances are shown in the currency of each invoice and are not converted. Each open invoice is followed by the payments received against it.',
    stats: [
      ...totals.map(([c, t]) => ({ n: formatAmount(t, c), l: `${c} outstanding`, color: 'var(--amber)' })),
      ...creditTotals(credits).map(([c, t]) => ({ n: formatAmount(t, c), l: `${c} ${entityId ? 'credit on account' : 'client credit held'}`, color: 'var(--blue)' })),
      { n: open.length, l: 'Open invoices' },
      { n: overdue, l: 'Overdue', color: overdue ? 'var(--red)' : undefined },
      ...(entityId ? [{ n: lastPayment ? fmtDate(lastPayment) : 'None', l: 'Last payment received' }] : [{ n: new Set(open.map(inv => inv.client_id)).size, l: 'Clients' }]),
    ],
    sections,
    empty: entityId ? 'This client has no outstanding balances' : 'No outstanding balances',
  }
}

// Credit held for clients: what each one has, where it came from and what it was
// used on. Across all clients only unused credit is listed; picking one client
// gives their full history, as a statement.
function creditReport(ctx) {
  const { invoices, entityId } = ctx
  const today = new Date().toISOString().split('T')[0]
  const credits = ctx.credits.filter(c => entityId ? c.client_id === entityId : c.balance > 0)
  const totals = creditTotals(credits)

  const sections = byClientAndCurrency(
    credits,
    c => ({ key: c.client_id, name: clientName(c.clients) }),
    c => c.currency,
  ).map(b => {
    const left = b.rows.reduce((s, c) => s + c.balance, 0)
    const contact = entityId ? '' : [b.rows[0].clients?.email, b.rows[0].clients?.phone_mobile || b.rows[0].clients?.phone].filter(Boolean).join(' · ')
    return {
      heading: `${entityId ? '' : b.client.name + ' — '}${b.currency} — ${formatAmount(left, b.currency)} available${contact ? `  (${contact})` : ''}`,
      columns: ['Date', 'Details', 'Credit', 'Used', 'Available'],
      rows: b.rows.flatMap(c => [
        [
          { text: fmtDate(c.received_on) },
          { text: `Overpayment on ${c.source?.invoice_number || DASH}`, bold: true },
          { text: formatAmount(c.amount, c.currency) },
          { text: c.used > 0 ? formatAmount(c.used, c.currency) : DASH },
          { text: c.balance > 0 ? formatAmount(c.balance, c.currency) : 'Fully used', color: c.balance > 0 ? 'var(--green)' : undefined, bold: c.balance > 0, muted: c.balance <= 0 },
        ],
        ...c.uses.map(p => [
          { text: fmtDate(p.paid_at), muted: true },
          { text: `↳ Used on ${p.invoices?.invoice_number || DASH}`, muted: true },
          '',
          { text: formatAmount(p.amount, p.currency), muted: true },
          '',
        ]),
      ]),
      footer: ['', '', '', 'Total available', { text: formatAmount(left, b.currency), color: 'var(--green)', bold: true }],
    }
  })

  // Overpayments nobody has dealt with yet. Internal, so never on a client's statement.
  const overpaid = entityId ? [] : invoices.filter(inv => overpaidBy(inv) > 0)
  if (overpaid.length) sections.push({
    heading: 'To review — invoices paid over their total, not held as credit',
    columns: ['Invoice', 'Client', 'Invoice total', 'Paid', 'Overpaid by'],
    rows: overpaid.map(inv => [
      { text: inv.invoice_number, bold: true },
      { text: clientName(inv.clients) },
      { text: formatAmount(inv.total, inv.currency) },
      { text: formatAmount(inv.amount_paid, inv.currency) },
      { text: formatAmount(overpaidBy(inv), inv.currency), color: 'var(--amber)', bold: true },
    ]),
  })

  return {
    title: entityId ? 'Statement of credit' : 'Client credit',
    subtitle: [entityId ? clientBlock(invoiceClient(ctx, entityId)) : 'All clients', `As at ${fmtDate(today)}`].join('  ·  '),
    note: 'Credit is money received over an invoice total and held for future purchases, in the currency it was received.'
      + (overpaid.length ? ' Invoices to review are not counted in the totals. Open one in Sales to hold the extra as credit, or correct the payment if it was entered wrongly.' : ''),
    stats: [
      ...(totals.length ? totals.map(([c, t]) => ({ n: formatAmount(t, c), l: `${c} credit available`, color: 'var(--green)' })) : [{ n: 'None', l: 'Credit available' }]),
      ...(entityId ? [] : [{ n: new Set(credits.map(c => c.client_id)).size, l: 'Clients in credit' }]),
      ...(overpaid.length ? [{ n: overpaid.length, l: 'Overpaid invoices to review', color: 'var(--amber)' }] : []),
    ],
    sections,
    empty: entityId ? 'This client has no credit' : 'No client credit held',
  }
}

function collectionReport(ctx) {
  const { items, inPeriod } = ctx
  const rows = items
    .filter(it => it.delivered && it.delivered_at && inPeriod(it.delivered_at.slice(0, 10)))
    .sort((a, b) => (b.delivered_at || '').localeCompare(a.delivered_at || ''))

  return {
    title: 'Collection report',
    subtitle: periodLine(ctx),
    stats: [{ n: rows.length, l: 'Collected in period', color: 'var(--amber)' }],
    sections: [{
      columns: [THUMB_COL, 'Artwork', 'Artist', 'Client', 'Invoice', 'Collected by', 'Collection date', 'Value'],
      rows: rows.map(it => [
        itemThumb(it),
        { text: it.title, bold: true },
        { text: it.artist_label, muted: true },
        { text: it.client_name },
        { text: it.invoice_number },
        { text: it.collected_by || DASH, muted: true },
        { text: new Date(it.delivered_at).toLocaleDateString('en-GB'), muted: true },
        { text: formatAmount(it.line_total, it.currency) },
      ]),
    }],
    empty: 'No collections recorded in this period',
  }
}

function isPending(it) {
  return it.invoice_status === 'paid' && (it.item_type === 'artwork' || !it.item_type) && !it.delivered
}

function pendingReport(ctx) {
  const { items, clientId, sortId: pendingSort } = ctx
  const rows = items.filter(it => isPending(it) && (!clientId || it.client_id === clientId))

  const byText = k => (a, b) => String(a[k] || '').localeCompare(String(b[k] || ''))
  const byDateDesc = (a, b) => String(b.issue_date || '').localeCompare(String(a.issue_date || ''))
  const cmp = {
    date_desc:  byDateDesc,
    date_asc:   (a, b) => byDateDesc(b, a),
    client:     (a, b) => byText('client_name')(a, b) || byDateDesc(a, b),
    artist:     (a, b) => byText('artist_label')(a, b) || byText('title')(a, b),
    title:      byText('title'),
    value_desc: (a, b) => Number(b.line_total || 0) - Number(a.line_total || 0),
  }[pendingSort] || byDateDesc
  rows.sort(cmp)

  const client = clientId ? rows[0] : null
  const grouped = !clientId && pendingSort === 'client'
  const showClientCol = !clientId && !grouped
  const columns = [THUMB_COL, 'Artwork', 'Artist', ...(showClientCol ? ['Client'] : []), 'Invoice', 'Invoice date', 'Value']
  const row = it => [
    itemThumb(it),
    { text: it.title, bold: true },
    { text: it.artist_label, muted: true },
    ...(showClientCol ? [{ text: it.client_name }] : []),
    { text: it.invoice_number },
    { text: it.issue_date, muted: true },
    { text: formatAmount(it.line_total, it.currency) },
  ]

  // Grouping by client gives one block per client, which prints as a
  // ready-made collection list for each.
  let sections = [{ columns, rows: rows.map(row) }]
  if (grouped) {
    const buckets = {}
    rows.forEach(it => {
      const k = it.client_id || it.client_name
      if (!buckets[k]) buckets[k] = []
      buckets[k].push(it)
    })
    sections = Object.values(buckets).map(its => {
      const c = its[0]
      const contact = [c.client_email, c.client_phone].filter(Boolean).join(' · ')
      return {
        heading: `${c.client_name} — ${its.length} work${its.length !== 1 ? 's' : ''}${contact ? `  (${contact})` : ''}`,
        columns, rows: its.map(row),
      }
    })
  }

  const clientCount = new Set(rows.map(it => it.client_id || it.client_name)).size

  return {
    title: 'Pending collection',
    subtitle: client
      ? [client.client_name, client.client_email, client.client_phone].filter(Boolean).join('  ·  ')
      : 'All clients',
    stats: [
      { n: rows.length, l: 'Awaiting collection', color: 'var(--amber)' },
      ...(clientId ? [] : [{ n: clientCount, l: 'Clients' }]),
    ],
    sections,
    empty: clientId ? 'Nothing awaiting collection for this client' : 'All artworks collected',
  }
}

function receivedReport(ctx) {
  const { artworks, artistMap, dateFrom, dateTo } = ctx
  const works = artworks.filter(w =>
    w.created_at >= dateFrom + 'T00:00:00' && w.created_at <= dateTo + 'T23:59:59')

  return {
    title: 'Works acquired or consigned',
    subtitle: periodLine(ctx),
    stats: [
      { n: works.length, l: 'Works received' },
      { n: works.filter(w => w.ownership === 'gallery').length, l: 'Gallery owned' },
      { n: works.filter(w => w.ownership === 'artist_owned').length, l: 'Artist consignment' },
      { n: works.filter(w => w.ownership === 'consignment').length, l: 'Client consignment' },
    ],
    sections: [{
      columns: ['#', THUMB_COL, 'Title', 'Artist', 'Medium', 'Received as', 'Consignor', 'Date added'],
      rows: works.map((w, i) => [
        { text: String(i + 1), muted: true },
        thumb(w),
        { text: w.title, bold: true },
        { text: artistMap[w.artist_id]?.name || DASH, muted: true },
        { text: w.medium || DASH, muted: true },
        { text: OWNERSHIP_LABEL[w.ownership] || OWNERSHIP_LABEL.gallery },
        { text: w.consignor_name || DASH },
        { text: w.created_at?.slice(0, 10) || DASH, muted: true },
      ]),
    }],
    empty: 'No works received in this period',
  }
}

function loanedReport(ctx) {
  const { artworks, artistMap, loanees, loaneeId } = ctx
  const loaneeMap = Object.fromEntries((loanees || []).map(l => [l.id, l]))
  const today = new Date().toISOString().split('T')[0]

  let works = artworks.filter(w =>
    w.loanee_id || w.loaned_to || w.availability === 'Reserved' ||
    (w.location && w.location.toLowerCase().includes('loan')))
  if (loaneeId) works = works.filter(w => w.loanee_id === loaneeId)

  const nameOf = w => loaneeMap[w.loanee_id]?.name || w.loaned_to || 'Unrecorded loanee'
  const buckets = {}
  works.forEach(w => {
    const k = nameOf(w)
    if (!buckets[k]) buckets[k] = []
    buckets[k].push(w)
  })

  const overdue = works.filter(w => w.loan_due_date && w.loan_due_date < today).length
  const unrecorded = works.filter(w => !w.loanee_id && !w.loaned_to).length

  return {
    title: 'Works on loan',
    subtitle: loaneeId ? (loaneeMap[loaneeId]?.name || null) : 'All loanees',
    note: unrecorded
      ? `${unrecorded} ${unrecorded !== 1 ? 'works are' : 'work is'} marked Reserved with no loanee recorded, grouped under "Unrecorded loanee". Set the loan entry on those artworks to attribute them.`
      : null,
    stats: [
      { n: works.length, l: 'Works on loan', color: 'var(--amber)' },
      { n: Object.keys(buckets).length, l: 'Loanees' },
      { n: overdue, l: 'Overdue', color: overdue ? 'var(--red)' : undefined },
    ],
    sections: Object.entries(buckets)
      .sort((a, b) => b[1].length - a[1].length)
      .map(([name, ws]) => {
        const l = loanees?.find(x => x.name === name)
        const contact = [l?.type, l?.email, l?.phone].filter(Boolean).join(' · ')
        const rates = [...new Set(ws.map(w => Number(w.loan_commission_rate) || 0))]
        const typeNote = rates.length === 1
          ? (rates[0] > 0 ? `Commission — ${rates[0]}%` : 'Fixed price')
          : 'Mixed pricing'
        return {
          heading: `${name} — ${ws.length} work${ws.length !== 1 ? 's' : ''}${contact ? `  (${contact})` : ''}  ·  ${typeNote}`,
          columns: [THUMB_COL, 'Title', 'Artist', 'Medium', 'Loaned', 'Due back', 'Loan price', 'Type'],
          rows: ws.map(w => {
            const isOverdue = w.loan_due_date && w.loan_due_date < today
            const rate = Number(w.loan_commission_rate) || 0
            return [
              thumb(w),
              { text: w.title, bold: true },
              { text: artistMap[w.artist_id]?.name || DASH, muted: true },
              { text: w.medium || DASH, muted: true },
              { text: w.loan_date || DASH, muted: true },
              { text: (w.loan_due_date || DASH) + (isOverdue ? '  OVERDUE' : ''), color: isOverdue ? 'var(--red)' : undefined, bold: isOverdue, muted: !isOverdue },
              { text: w.loan_price ? formatAmount(w.loan_price, 'NGN') : DASH },
              { text: w.loan_price ? (rate > 0 ? `${rate}% commission` : 'Fixed') : DASH, muted: rate === 0 },
            ]
          }),
        }
      }),
    empty: loaneeId ? 'No works currently on loan to this loanee' : 'No works currently on loan',
  }
}

// "In storage" includes overdue items, which are still in storage
function skMatchesStatus(x, status) {
  if (status === 'all') return true
  if (status === 'in_storage') return x.status === 'in_storage' || x.status === 'overdue'
  return x.status === status
}

function safekeepingReport(ctx) {
  const { safekeeping, clientId, sortId, skStatus } = ctx
  const rows = safekeeping.filter(x => skMatchesStatus(x, skStatus) && (!clientId || x.client_id === clientId))

  const nameOf = x => x.clients?.name || ''
  const byText = f => (a, b) => String(f(a) || '').localeCompare(String(f(b) || ''))
  const byReceivedDesc = (a, b) => String(b.received_at || '').localeCompare(String(a.received_at || ''))
  const cmp = {
    received_desc: byReceivedDesc,
    received_asc:  (a, b) => byReceivedDesc(b, a),
    // Items with no expected return date go last
    return_asc:    (a, b) => String(a.expected_return || '9999').localeCompare(String(b.expected_return || '9999')),
    client:        (a, b) => byText(nameOf)(a, b) || byReceivedDesc(a, b),
    artist:        (a, b) => byText(x => x.artist_name)(a, b) || byText(x => x.title)(a, b),
    title:         byText(x => x.title),
    value_desc:    (a, b) => Number(b.declared_value || 0) - Number(a.declared_value || 0),
  }[sortId] || byReceivedDesc
  rows.sort(cmp)

  const grouped = !clientId && sortId === 'client'
  const showClientCol = !clientId && !grouped
  const showReturned = skStatus === 'returned' || skStatus === 'all'
  const columns = [
    THUMB_COL, 'Artwork', 'Artist', ...(showClientCol ? ['Client'] : []), 'Purpose', 'Received',
    showReturned ? 'Expected / returned' : 'Expected return', 'Location', 'Status', 'Declared value',
  ]
  const row = x => {
    const overdue = x.status === 'overdue'
    return [
      { img: x.image_url || null },
      { text: x.title + (x.medium ? ` (${x.medium})` : ''), bold: true },
      { text: x.artist_name || DASH, muted: true },
      ...(showClientCol ? [{ text: nameOf(x) || DASH }] : []),
      { text: x.purpose || DASH, muted: true },
      { text: x.received_at || DASH, muted: true },
      x.status === 'returned'
        ? { text: `Returned ${x.returned_at || ''}${x.returned_to ? ` to ${x.returned_to}` : ''}`, muted: true }
        : { text: (x.expected_return || DASH) + (overdue ? '  OVERDUE' : ''), color: overdue ? 'var(--red)' : undefined, bold: overdue, muted: !overdue },
      { text: x.location || DASH, muted: true },
      { text: SAFEKEEPING_STATUS[x.status] || x.status || DASH, color: overdue ? 'var(--red)' : x.status === 'returned' ? 'var(--green)' : 'var(--amber)' },
      { text: x.declared_value ? formatAmount(x.declared_value, 'NGN') : DASH },
    ]
  }

  // Grouping by client gives one block per client, which prints as a
  // ready-made list for each.
  let sections = [{ columns, rows: rows.map(row) }]
  if (grouped) {
    const buckets = {}
    rows.forEach(x => {
      const k = x.client_id || nameOf(x)
      if (!buckets[k]) buckets[k] = []
      buckets[k].push(x)
    })
    sections = Object.values(buckets).map(xs => {
      const c = xs[0].clients || {}
      const contact = [c.email, c.phone || c.phone_mobile].filter(Boolean).join(' · ')
      return {
        heading: `${c.name || 'Unknown client'} — ${xs.length} item${xs.length !== 1 ? 's' : ''}${contact ? `  (${contact})` : ''}`,
        columns, rows: xs.map(row),
      }
    })
  }

  const c = clientId ? rows[0]?.clients : null
  const statusLabel = { in_storage: 'In storage', overdue: 'Overdue', returned: 'Returned', all: 'All statuses' }[skStatus]
  const totalValue = rows.reduce((s, x) => s + Number(x.declared_value || 0), 0)
  const overdue = rows.filter(x => x.status === 'overdue').length

  return {
    title: 'Safekeeping',
    subtitle: [
      c ? [c.name, c.email, c.phone || c.phone_mobile].filter(Boolean).join('  ·  ') : 'All clients',
      statusLabel,
    ].join('  ·  '),
    note: 'Client-owned works held by the gallery for safekeeping. These are not gallery stock. Declared values are as stated by the client.',
    stats: [
      { n: rows.length, l: skStatus === 'returned' ? 'Items returned' : 'Items', color: 'var(--amber)' },
      ...(clientId ? [] : [{ n: new Set(rows.map(x => x.client_id)).size, l: 'Clients' }]),
      ...(skStatus !== 'returned' ? [{ n: overdue, l: 'Overdue', color: overdue ? 'var(--red)' : undefined }] : []),
      { n: formatAmount(totalValue, 'NGN'), l: 'Declared value' },
    ],
    sections,
    empty: clientId ? 'No safekeeping items for this client' : 'No items in safekeeping',
  }
}

// ── SCREEN RENDERER ─────────────────────────────────────────────────────────

const isImgCell = c => typeof c === 'object' && c !== null && 'img' in c

function cellStyle(c) {
  if (typeof c === 'string') return {}
  if (isImgCell(c)) return { width: 56, padding: '6px 10px' }
  return {
    fontWeight: c.bold ? 600 : 400,
    color: c.color || (c.muted ? 'var(--muted)' : undefined),
    fontSize: c.muted ? 12 : 13,
  }
}
function cellText(c) { return typeof c === 'string' ? c : c.text }

function CellContent({ c }) {
  if (!isImgCell(c)) return <>{cellText(c)}</>
  const box = { width:44, height:44, borderRadius:2, background:'var(--parchment)', display:'block', objectFit:'cover' }
  return c.img
    ? <img src={c.img} alt="" loading="lazy" style={box} onError={e => { e.target.style.visibility = 'hidden' }} />
    : <div style={box} />
}

function ReportView({ report }) {
  if (!report) return null
  const totalRows = report.sections.reduce((s, sec) => s + sec.rows.length, 0)

  return (
    <div>
      {report.stats?.length > 0 && (
        <div style={{ display:'flex', gap:12, marginBottom:20, flexWrap:'wrap' }}>
          {report.stats.map((s, i) => (
            <div key={i} className="card" style={{ padding:'16px 18px', minWidth:150 }}>
              <div style={{ fontFamily:'var(--font-serif)', fontSize:'1.8rem', color: s.color || 'var(--ink)' }}>{s.n}</div>
              <div style={{ fontSize:11, color:'var(--muted)', marginTop:4, textTransform:'uppercase', letterSpacing:'.06em' }}>{s.l}</div>
            </div>
          ))}
        </div>
      )}

      {totalRows === 0
        ? <div className="card" style={{ padding:32, textAlign:'center', color:'var(--muted)' }}>{report.empty || 'Nothing to show'}</div>
        : report.sections.filter(sec => sec.rows.length > 0).map((sec, si) => (
            <div key={si} className="card" style={{ marginBottom:14 }}>
              <div className="table-wrap">
                <table>
                  <thead>
                    {sec.heading && (
                      <tr><th colSpan={sec.columns.length} style={{ background:'var(--parchment)', fontFamily:'var(--font-serif)', fontSize:14, padding:'10px 14px' }}>{sec.heading}</th></tr>
                    )}
                    <tr>{sec.columns.map((c, ci) => <th key={ci}>{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {sec.rows.map((row, ri) => (
                      <tr key={ri}>{row.map((c, ci) => <td key={ci} style={cellStyle(c)}><CellContent c={c} /></td>)}</tr>
                    ))}
                  </tbody>
                  {sec.footer && (
                    <tfoot>
                      <tr>{sec.footer.map((c, ci) => (
                        <td key={ci} style={{ ...cellStyle(c), fontWeight:600, borderTop:'2px solid var(--line)', textAlign: /^(Total|Subtotal)/.test(cellText(c)) ? 'right' : 'left' }}>{cellText(c)}</td>
                      ))}</tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          ))
      }

      {report.note && (
        <div style={{ fontSize:12, color:'var(--muted)', padding:'10px 14px', background:'var(--parchment)', borderRadius:3, marginTop:12 }}>
          {report.note}
        </div>
      )}
    </div>
  )
}

// ── PRINT ───────────────────────────────────────────────────────────────────

function printReport(report) {
  if (!report) return
  const today = new Date().toLocaleDateString('en-GB', { day:'numeric', month:'long', year:'numeric' })

  const style = `
    *{box-sizing:border-box;margin:0;padding:0;}
    body{font-family:-apple-system,sans-serif;color:#1a1714;padding:32px 40px;font-size:12px;}
    .header{margin-bottom:20px;padding-bottom:12px;border-bottom:2px solid #1a1714;}
    .logo{font-family:Georgia,serif;font-size:18px;margin-bottom:2px;}
    .report-title{font-size:15px;font-weight:600;margin:6px 0 2px;}
    .meta{font-size:10px;color:#aaa;margin-top:4px;}
    .stat-row{display:flex;gap:24px;margin:16px 0;padding:12px 16px;background:#f9f8f6;border-radius:3px;}
    .stat{text-align:center;}
    .stat-n{font-family:Georgia,serif;font-size:20px;color:#1a1714;}
    .stat-l{font-size:9px;text-transform:uppercase;letter-spacing:.07em;color:#888;margin-top:3px;}
    h3{margin:18px 0 6px;font-size:12px;font-weight:600;}
    table{width:100%;border-collapse:collapse;margin-top:8px;page-break-inside:auto;}
    th{padding:7px 10px;text-align:left;font-size:9px;text-transform:uppercase;letter-spacing:.08em;color:#888;border-bottom:2px solid #1a1714;background:#f0ece4;-webkit-print-color-adjust:exact;print-color-adjust:exact;}
    td{padding:7px 10px;border-bottom:1px solid #ece8e1;font-size:11px;vertical-align:middle;}
    .thumb{width:38px;height:38px;object-fit:cover;border-radius:2px;background:#f0ece4;display:block;-webkit-print-color-adjust:exact;print-color-adjust:exact;}
    tfoot td{font-weight:600;border-top:2px solid #1a1714;border-bottom:none;background:#f9f8f6;}
    tr{page-break-inside:avoid;}
    .note{margin-top:16px;padding:8px 12px;background:#f9f8f6;font-size:10px;color:#777;border-radius:3px;}
    .footer{margin-top:24px;padding-top:12px;border-top:1px solid #ddd9d1;font-size:10px;color:#aaa;text-align:center;}
    @media print{body{padding:16px 20px;}}
  `

  const printCell = c => {
    if (isImgCell(c)) {
      return c.img ? `<img class="thumb" src="${e(c.img)}" alt="" />` : '<div class="thumb"></div>'
    }
    const t = e(cellText(c))
    if (typeof c === 'string') return t
    const col = c.color === 'var(--green)' ? '#2d6a4f'
      : c.color === 'var(--red)' ? '#8b1a1a'
      : c.color === 'var(--amber)' ? '#92600a'
      : c.color === 'var(--blue)' ? '#1a3a5c'
      : c.muted ? '#888' : ''
    const css = [col && `color:${col}`, c.bold && 'font-weight:600'].filter(Boolean).join(';')
    return css ? `<span style="${css}">${t}</span>` : t
  }

  const totalRows = report.sections.reduce((s, sec) => s + sec.rows.length, 0)

  const body = totalRows === 0
    ? `<p style="padding:24px 0;color:#888;text-align:center">${e(report.empty || 'Nothing to show')}</p>`
    : report.sections.filter(sec => sec.rows.length > 0).map(sec => `
        ${sec.heading ? `<h3>${e(sec.heading)}</h3>` : ''}
        <table>
          <thead><tr>${sec.columns.map(c => `<th>${e(c)}</th>`).join('')}</tr></thead>
          <tbody>${sec.rows.map(row => `<tr>${row.map(c => `<td>${printCell(c)}</td>`).join('')}</tr>`).join('')}</tbody>
          ${sec.footer ? `<tfoot><tr>${sec.footer.map(c => `<td>${printCell(c)}</td>`).join('')}</tr></tfoot>` : ''}
        </table>`).join('')

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${e(report.title)} — Hourglass Gallery</title><style>${style}</style></head><body>
<div class="header">
  <div class="logo">Hourglass Gallery</div>
  <div class="report-title">${e(report.title)}</div>
  ${report.subtitle ? `<div class="meta">${e(report.subtitle)}</div>` : ''}
  <div class="meta">Generated ${today}</div>
</div>
${report.stats?.length ? `<div class="stat-row">${report.stats.map(s => `<div class="stat"><div class="stat-n">${e(s.n)}</div><div class="stat-l">${e(s.l)}</div></div>`).join('')}</div>` : ''}
${body}
${report.note ? `<div class="note">${e(report.note)}</div>` : ''}
<div class="footer">Hourglass Gallery · 298C Akin Olugbade Street, Victoria Island, Lagos</div>
</body></html>`

  const w = window.open('', '_blank', 'width=1100,height=750')
  w.document.write(html)
  w.document.close()

  // Thumbnails load over the network, so hold the print dialog until they
  // settle — otherwise the sheet prints with empty image boxes.
  const deadline = Date.now() + 8000
  const ready = () => {
    const imgs = Array.from(w.document.images || [])
    return imgs.every(i => i.complete) || Date.now() > deadline
  }
  const waitThenPrint = () => ready() ? w.print() : setTimeout(waitThenPrint, 200)
  setTimeout(waitThenPrint, 300)
}

function e(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
}
