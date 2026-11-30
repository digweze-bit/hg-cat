// Quick consignment note: pick (or add) a consignor, photograph the works,
// sign on screen, and get a signed PDF that is saved to Forms and can be
// downloaded or shared straight away.
import { useState, useEffect, useRef } from 'react'
import SignaturePad from 'signature_pad'
import { supabase } from '../lib/supabase'
import { useAuth } from './AuthProvider'
import { cacheInvalidate } from '../lib/cache'
import { auditLog } from '../lib/audit'
import { resizeImage, uploadArtworkPhoto, photoVariants } from '../lib/stock'
import { DEFAULT_CONSIGNMENT_TERMS } from '../lib/consignmentNote'
import { buildConsignmentNotePdf, fmtPrice } from '../lib/consignmentNotePdf'

// Secondary-market consignors only; artists consigning their own work are handled in Artworks
const CONSIGNOR_TYPES = ['Collector', 'Estate', 'Dealer', 'Institution', 'Other']
const CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR']
const today = () => new Date().toISOString().slice(0, 10)
const blankConsignor = { name: '', type: 'Collector', email: '', phone: '', address: '', sale_type: 'secondary', term_type: 'commission', commission_rate: 40, fixed_amount: '' }
const blankWork = () => ({ key: Math.random().toString(36).slice(2), file: null, preview: '', artist_name: '', title: '', year: '', medium: '', dimensions: '', dimension_unit: 'cm', price: '', currency: 'NGN', notes: '' })

const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b) })
const slug = s => String(s || 'consignor').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)

// A signature canvas sized to its box at the screen's pixel density, so the
// ink lines up with the finger on phones and tablets.
function SigBox({ padRef, label }) {
  const canvasRef = useRef(null)
  useEffect(() => {
    const canvas = canvasRef.current
    const ratio = Math.max(window.devicePixelRatio || 1, 1)
    canvas.width = canvas.offsetWidth * ratio
    canvas.height = canvas.offsetHeight * ratio
    canvas.getContext('2d').scale(ratio, ratio)
    const pad = new SignaturePad(canvas, { backgroundColor: 'rgba(255,255,255,0)', penColor: '#1a1714' })
    padRef.current = pad
    return () => { pad.off(); padRef.current = null }
  }, [padRef])
  return (
    <div style={{ flex: 1, minWidth: 220 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <label className="form-label" style={{ margin: 0 }}>{label}</label>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => padRef.current?.clear()}>Clear</button>
      </div>
      <div style={{ border: '1px dashed var(--line)', borderRadius: 4, background: '#fff' }}>
        <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: 140, touchAction: 'none' }} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Sign with a finger, stylus or mouse</div>
    </div>
  )
}

export default function QuickConsignmentNote({ consignors, initialConsignorId = '', onClose, onSaved }) {
  const { user, profile } = useAuth()
  const [mode, setMode]           = useState(initialConsignorId ? 'existing' : (consignors.length ? 'existing' : 'new'))
  const [consignorId, setConsignorId] = useState(initialConsignorId)
  const [newC, setNewC]           = useState(blankConsignor)
  const [works, setWorks]         = useState([blankWork()])
  const [date, setDate]           = useState(today())
  const [terms, setTerms]         = useState(DEFAULT_CONSIGNMENT_TERMS.join('\n'))
  const [showTerms, setShowTerms] = useState(false)
  const [gallerySigMode, setGallerySigMode] = useState('stored') // stored | drawn
  const [artists, setArtists]     = useState([])    // [{ id, name }]
  const [addToCatalogue, setAddToCatalogue] = useState(true)
  const [saving, setSaving]       = useState('')
  const [done, setDone]           = useState(null)  // { url, file, reference, name }
  const consignorPad = useRef(null)
  const galleryPad   = useRef(null)

  useEffect(() => {
    supabase.from('artists').select('id,name').order('name').then(({ data }) => setArtists(data || []))
  }, [])
  useEffect(() => () => works.forEach(w => w.preview && URL.revokeObjectURL(w.preview)), []) // eslint-disable-line react-hooks/exhaustive-deps

  const existing = consignors.find(c => c.id === consignorId)
  const consignor = mode === 'new' ? newC : existing
  const setWork = (key, patch) => setWorks(ws => ws.map(w => w.key === key ? { ...w, ...patch } : w))

  function pickPhoto(key, file) {
    if (!file) return
    setWorks(ws => ws.map(w => {
      if (w.key !== key) return w
      if (w.preview) URL.revokeObjectURL(w.preview)
      return { ...w, file, preview: URL.createObjectURL(file) }
    }))
  }

  function problems() {
    const p = []
    if (!consignor?.name?.trim()) p.push(mode === 'new' ? 'Enter the consignor’s name' : 'Choose a consignor')
    if (!works.length) p.push('Add at least one work')
    works.forEach((w, i) => { if (!w.title.trim() && !w.file) p.push(`Work ${i + 1}: add a title or a photo`) })
    if (!consignorPad.current || consignorPad.current.isEmpty()) p.push('The consignor needs to sign')
    if (gallerySigMode === 'drawn' && (!galleryPad.current || galleryPad.current.isEmpty())) p.push('Add the gallery signature')
    return p
  }

  async function create() {
    const p = problems()
    if (p.length) return alert(p.join('\n'))
    // Read signatures before any await — the pads stay mounted, but be safe
    const consignorSig = consignorPad.current.toDataURL('image/png')
    const drawnGallerySig = gallerySigMode === 'drawn' ? galleryPad.current.toDataURL('image/png') : null
    try {
      // 1. Consignor — save a new one to the consignors list
      let c = consignor
      if (mode === 'new') {
        setSaving('Saving consignor…')
        const name = newC.name.trim()
        const dupe = consignors.find(x => x.name.trim().toLowerCase() === name.toLowerCase())
        if (dupe && confirm(`A consignor called "${dupe.name}" already exists. Use that record?\n\nOK = use the existing record, Cancel = add a new one`)) {
          c = dupe
        } else {
          const { data, error } = await supabase.from('consignors').insert({
            name, type: newC.type, email: newC.email || null, phone: newC.phone || null, address: newC.address || null,
            sale_type: newC.sale_type, term_type: newC.term_type,
            commission_rate: newC.term_type === 'commission' ? Number(newC.commission_rate) : null,
            fixed_amount: newC.term_type === 'fixed' ? newC.fixed_amount || null : null,
            created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          }).select().single()
          if (error) throw error
          c = data
          cacheInvalidate('consignors')
        }
      }

      // 2. Photos — upload for the record, and keep a small copy for the PDF
      setSaving('Uploading photos…')
      const folder = `consignment-notes/${today()}-${slug(c.name)}`
      const prepared = await Promise.all(works.map(async w => {
        if (!w.file) return { ...w, image_url: '', photo: '' }
        const [image_url, small] = await Promise.all([uploadArtworkPhoto(w.file, folder), resizeImage(w.file, 700)])
        return { ...w, image_url, photo: await blobToDataUrl(small) }
      }))

      // 3. Reference + gallery signature
      const { data: ref } = await supabase.rpc('next_form_ref')
      const reference = ref || `CN-${today().replace(/-/g, '')}-${Date.now().toString().slice(-4)}`
      let gallerySig = drawnGallerySig
      if (!gallerySig) { const a = await import('../lib/assets'); gallerySig = a.SIG_B64 }
      const signer = profile?.full_name || ''

      // 4. Catalogue — each work becomes a consigned artwork, hidden from the
      //    website until staff check the details and publish it from Artworks
      const created = []
      if (addToCatalogue) {
        setSaving('Adding works to catalogue…')
        const artistByName = Object.fromEntries(artists.map(a => [a.name.trim().toLowerCase(), a.id]))
        for (const w of prepared) {
          const { data: code, error: codeErr } = await supabase.rpc('next_hg_code')
          if (codeErr) throw codeErr
          const artistId = artistByName[w.artist_name.trim().toLowerCase()] || null
          const unmatched = w.artist_name.trim() && !artistId ? ` Artist "${w.artist_name.trim()}" is not in the artists list yet — link it.` : ''
          const { data: aw, error: awErr } = await supabase.from('artworks').insert({
            title: w.title.trim() || 'Untitled', artist_id: artistId,
            year: w.year || null, medium: w.medium || null,
            dimensions: w.dimensions || null, dimension_unit: w.dimension_unit,
            ownership: 'consignment',
            consignor_name: c.name,
            consignment_price: w.price ? Number(w.price) : null,
            consignment_currency: w.currency,
            commission_rate: c.term_type === 'fixed' ? 0 : Number(c.commission_rate ?? 40),
            consignment_date: date,
            availability: 'Available', visible: false, hg_code: code,
            notes: `Consigned via note ${reference}.${w.notes ? ` Condition: ${w.notes}.` : ''}${unmatched}`,
            ...(w.image_url ? photoVariants(w.image_url) : {}),
          }).select('id,title,hg_code').single()
          if (awErr) throw awErr
          created.push(aw)
          auditLog('artwork.created', { entityType: 'artwork', entityId: aw.id, entityLabel: aw.title, metadata: { via: `Consignment note ${reference}`, consignor: c.name } })
        }
        cacheInvalidate('artworks')
        prepared.forEach((w, i) => { w.hg_code = created[i]?.hg_code })
      }

      // 5. PDF
      setSaving('Creating PDF…')
      const pdfWorks = prepared.map(w => ({
        ...w, dimensions: w.dimensions ? `${w.dimensions} ${w.dimension_unit}` : '',
        commission_rate: c.term_type === 'fixed' ? 0 : c.commission_rate,
      }))
      const termLines = terms.split('\n')
      const blob = await buildConsignmentNotePdf({
        consignor: c, works: pdfWorks, terms: termLines, reference, date,
        consignorSig, gallerySig, gallerySigner: signer,
      })

      // 5. Save to Forms (signed in person) with the PDF
      setSaving('Saving note…')
      const { data: form, error: formErr } = await supabase.from('forms').insert({
        type: 'consignment_agreement', status: 'signed', reference,
        title: `Consignment Agreement — ${c.name}`,
        recipient_name: c.name, recipient_email: c.email || null, recipient_phone: c.phone || null,
        meta: {
          quick_note: true, consignor_id: c.id, consignment_date: date,
          sale_type: c.sale_type, term_type: c.term_type, commission_rate: c.commission_rate, fixed_amount: c.fixed_amount,
          terms: termLines.filter(t => t.trim()),
        },
        gallery_sig_type: gallerySigMode, gallery_sig_data: gallerySig,
        recipient_sig_type: 'drawn', recipient_sig_data: consignorSig,
        signed_at: new Date().toISOString(), signed_by_name: c.name,
        created_by: user?.id,
      }).select().single()
      if (formErr) throw formErr

      const { error: rowsErr } = await supabase.from('form_artworks').insert(prepared.map((w, i) => ({
        form_id: form.id, sort_order: i, artwork_id: created[i]?.id || null, hg_code: created[i]?.hg_code || null,
        title: w.title || 'Untitled', artist_name: w.artist_name || null, year: w.year || null,
        medium: w.medium || null, dimensions: w.dimensions ? `${w.dimensions} ${w.dimension_unit}` : null,
        image_url: w.image_url || null, price: w.price ? fmtPrice(w.price, w.currency) : null, notes: w.notes || null,
      })))
      if (rowsErr) throw rowsErr

      const fileName = `Consignment note ${reference} - ${c.name}.pdf`.replace(/[\\/:*?"<>|]/g, '')
      const path = `forms/${form.id}/${reference}.pdf`
      const { error: upErr } = await supabase.storage.from('form-pdfs').upload(path, blob, { contentType: 'application/pdf', upsert: true })
      if (upErr) throw upErr
      const url = supabase.storage.from('form-pdfs').getPublicUrl(path).data.publicUrl
      await supabase.from('forms').update({ pdf_url: url, updated_at: new Date().toISOString() }).eq('id', form.id)

      auditLog('form.consignment_note', { entityType: 'form', entityId: form.id, entityLabel: reference, metadata: { consignor: c.name, works: prepared.length } })
      setDone({ url, reference, name: c.name, phone: c.phone, catalogued: created, file: new File([blob], fileName, { type: 'application/pdf' }) })
      onSaved?.()
    } catch (err) {
      alert('Could not create the note: ' + (err.message || err))
    } finally {
      setSaving('')
    }
  }

  function download() {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(done.file); a.download = done.file.name
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }

  async function share() {
    const text = `Consignment note ${done.reference} — ${done.name}, Hourglass Gallery`
    try {
      if (navigator.canShare?.({ files: [done.file] })) return await navigator.share({ files: [done.file], title: text, text })
      if (navigator.share) return await navigator.share({ title: text, text, url: done.url })
    } catch (e) { if (e?.name === 'AbortError') return }
    await navigator.clipboard?.writeText(done.url)
    alert('Link copied to clipboard')
  }

  const waNumber = (done?.phone || '').replace(/[^\d]/g, '').replace(/^0/, '234')
  const waLink = done && `https://wa.me/${waNumber}?text=${encodeURIComponent(`Hello ${done.name}, here is your consignment note (${done.reference}) from Hourglass Gallery: ${done.url}`)}`

  // ── Done: save / share ──
  if (done) return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-header">
          <div className="modal-title">Consignment note created</div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>{'✕'}</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 6 }}>
            <strong style={{ color: 'var(--ink)' }}>{done.reference}</strong> for {done.name} is signed and saved under Forms.
            {done.catalogued.length > 0 && <> {done.catalogued.length === 1 ? 'The work was' : `${done.catalogued.length} works were`} added to Artworks ({done.catalogued.map(a => a.hg_code).join(', ')}), hidden from the website until you publish {done.catalogued.length === 1 ? 'it' : 'them'}.</>}
          </div>
          <button className="btn btn-primary" onClick={share}>Share{'…'}</button>
          <button className="btn btn-outline" onClick={download}>Download PDF</button>
          <a className="btn btn-outline" href={done.url} target="_blank" rel="noopener noreferrer" style={{ textAlign: 'center' }}>Open / print PDF</a>
          <a className="btn btn-outline" href={waLink} target="_blank" rel="noopener noreferrer" style={{ textAlign: 'center' }}>Send on WhatsApp</a>
          <button className="btn btn-ghost" onClick={() => { navigator.clipboard?.writeText(done.url); alert('Link copied') }}>Copy link</button>
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  )

  const section = { fontSize: 11, textTransform: 'uppercase', letterSpacing: '.08em', color: 'var(--muted)', margin: '4px 0 10px' }

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 760 }}>
        <div className="modal-header">
          <div className="modal-title">New consignment note</div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} disabled={!!saving}>{'✕'}</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

          {/* ── Consignor ── */}
          <div>
            <div style={section}>Consignor</div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
              <button type="button" className={`btn btn-sm ${mode === 'existing' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setMode('existing')} disabled={!consignors.length}>Existing consignor</button>
              <button type="button" className={`btn btn-sm ${mode === 'new' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setMode('new')}>+ New consignor</button>
            </div>

            {mode === 'existing' ? (
              <>
                <select className="form-select" value={consignorId} onChange={e => setConsignorId(e.target.value)}>
                  <option value="">{'—'} select consignor {'—'}</option>
                  {consignors.map(x => <option key={x.id} value={x.id}>{x.name}{x.type ? ` (${x.type})` : ''}</option>)}
                </select>
                {existing && (
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
                    {[existing.phone, existing.email, existing.address].filter(Boolean).join(' · ') || 'No contact details on file'}
                    {' · '}{existing.term_type === 'fixed' ? 'Fixed net' : `${existing.commission_rate ?? 40}% commission`}
                  </div>
                )}
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="form-row">
                  <div className="form-group" style={{ flex: 2 }}>
                    <label className="form-label">Name *</label>
                    <input className="form-input" value={newC.name} onChange={e => setNewC(f => ({ ...f, name: e.target.value }))} placeholder="Full name or estate name" />
                  </div>
                  <div className="form-group" style={{ flex: 1 }}>
                    <label className="form-label">Type</label>
                    <select className="form-select" value={newC.type} onChange={e => setNewC(f => ({ ...f, type: e.target.value }))}>
                      {CONSIGNOR_TYPES.map(t => <option key={t}>{t}</option>)}
                    </select>
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">Phone</label>
                    <input className="form-input" type="tel" value={newC.phone} onChange={e => setNewC(f => ({ ...f, phone: e.target.value }))} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Email</label>
                    <input className="form-input" type="email" value={newC.email} onChange={e => setNewC(f => ({ ...f, email: e.target.value }))} />
                  </div>
                </div>
                <div className="form-group">
                  <label className="form-label">Address</label>
                  <input className="form-input" value={newC.address} onChange={e => setNewC(f => ({ ...f, address: e.target.value }))} />
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">Sale type</label>
                    <select className="form-select" value={newC.sale_type} onChange={e => setNewC(f => ({ ...f, sale_type: e.target.value }))}>
                      <option value="primary">Primary sale</option>
                      <option value="secondary">Secondary sale</option>
                      <option value="both">Primary & Secondary</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Terms</label>
                    <select className="form-select" value={newC.term_type} onChange={e => setNewC(f => ({ ...f, term_type: e.target.value }))}>
                      <option value="commission">Commission %</option>
                      <option value="fixed">Fixed net to consignor</option>
                    </select>
                  </div>
                  {newC.term_type === 'commission' ? (
                    <div className="form-group">
                      <label className="form-label">Gallery commission %</label>
                      <input className="form-input" type="number" min={0} max={100} value={newC.commission_rate} onChange={e => setNewC(f => ({ ...f, commission_rate: e.target.value }))} />
                    </div>
                  ) : (
                    <div className="form-group">
                      <label className="form-label">Fixed net ({'₦'}, optional)</label>
                      <input className="form-input" type="number" value={newC.fixed_amount} onChange={e => setNewC(f => ({ ...f, fixed_amount: e.target.value }))} placeholder="or per work below" />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* ── Works ── */}
          <div>
            <div style={section}>Works ({works.length})</div>
            <datalist id="qcn-artists">{artists.map(a => <option key={a.id} value={a.name} />)}</datalist>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {works.map((w, i) => (
                <div key={w.key} style={{ border: '1px solid var(--line)', borderRadius: 4, padding: 12, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ width: 120, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ width: 120, height: 120, background: 'var(--parchment)', borderRadius: 3, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', fontSize: 11, color: 'var(--muted)' }}>
                      {w.preview ? <img src={w.preview} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : 'No photo'}
                    </div>
                    <label className="btn btn-outline btn-sm" style={{ textAlign: 'center', cursor: 'pointer' }}>
                      Take photo
                      <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { pickPhoto(w.key, e.target.files?.[0]); e.target.value = '' }} />
                    </label>
                    <label className="btn btn-ghost btn-sm" style={{ textAlign: 'center', cursor: 'pointer' }}>
                      Upload
                      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { pickPhoto(w.key, e.target.files?.[0]); e.target.value = '' }} />
                    </label>
                  </div>
                  <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Work {i + 1}</span>
                      {works.length > 1 && <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--danger,#c0392b)' }} onClick={() => setWorks(ws => ws.filter(x => x.key !== w.key))}>Remove</button>}
                    </div>
                    <div className="form-row">
                      <div className="form-group"><label className="form-label">Artist</label>
                        <input className="form-input" list="qcn-artists" value={w.artist_name} onChange={e => setWork(w.key, { artist_name: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Title</label>
                        <input className="form-input" value={w.title} onChange={e => setWork(w.key, { title: e.target.value })} placeholder="Untitled" /></div>
                    </div>
                    <div className="form-row">
                      <div className="form-group" style={{ maxWidth: 90 }}><label className="form-label">Year</label>
                        <input className="form-input" inputMode="numeric" value={w.year} onChange={e => setWork(w.key, { year: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Medium</label>
                        <input className="form-input" value={w.medium} onChange={e => setWork(w.key, { medium: e.target.value })} placeholder="Oil on canvas" /></div>
                    </div>
                    <div className="form-row">
                      <div className="form-group"><label className="form-label">Size</label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input className="form-input" value={w.dimensions} onChange={e => setWork(w.key, { dimensions: e.target.value })} placeholder="90 x 120" />
                          <select className="form-select" style={{ width: 70 }} value={w.dimension_unit} onChange={e => setWork(w.key, { dimension_unit: e.target.value })}>
                            <option value="cm">cm</option><option value="in">in</option>
                          </select>
                        </div></div>
                      <div className="form-group"><label className="form-label">Agreed price</label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <select className="form-select" style={{ width: 78 }} value={w.currency} onChange={e => setWork(w.key, { currency: e.target.value })}>
                            {CURRENCIES.map(c => <option key={c}>{c}</option>)}
                          </select>
                          <input className="form-input" type="number" inputMode="decimal" value={w.price} onChange={e => setWork(w.key, { price: e.target.value })} />
                        </div></div>
                    </div>
                    <div className="form-group"><label className="form-label">Condition / notes</label>
                      <input className="form-input" value={w.notes} onChange={e => setWork(w.key, { notes: e.target.value })} placeholder="e.g. framed, minor scuff bottom left" /></div>
                  </div>
                </div>
              ))}
              <button type="button" className="btn btn-outline btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setWorks(ws => [...ws, blankWork()])}>+ Add another work</button>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto', marginTop: 3 }} checked={addToCatalogue} onChange={e => setAddToCatalogue(e.target.checked)} />
                <span>Add these works to the catalogue as consigned
                  <span style={{ display: 'block', fontSize: 11, color: 'var(--muted)' }}>They get HG codes and show under this consignor; hidden from the website until you publish them in Artworks.</span></span>
              </label>
            </div>
          </div>

          {/* ── Date & terms ── */}
          <div>
            <div style={section}>Date & terms</div>
            <div className="form-row" style={{ alignItems: 'flex-end' }}>
              <div className="form-group" style={{ maxWidth: 200 }}>
                <label className="form-label">Date of consignment</label>
                <input className="form-input" type="date" value={date} onChange={e => setDate(e.target.value)} />
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowTerms(s => !s)}>{showTerms ? 'Hide terms' : 'Review / edit terms'}</button>
            </div>
            {showTerms && (
              <textarea className="form-textarea" rows={7} style={{ marginTop: 8 }} value={terms} onChange={e => setTerms(e.target.value)} />
            )}
          </div>

          {/* ── Signatures ── */}
          <div>
            <div style={section}>Signatures</div>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <SigBox padRef={consignorPad} label={`Consignor${consignor?.name ? ` — ${consignor.name}` : ''}`} />
              <div style={{ flex: 1, minWidth: 220 }}>
                <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                  <button type="button" className={`btn btn-sm ${gallerySigMode === 'stored' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setGallerySigMode('stored')}>Gallery signature</button>
                  <button type="button" className={`btn btn-sm ${gallerySigMode === 'drawn' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setGallerySigMode('drawn')}>Sign now</button>
                </div>
                {gallerySigMode === 'stored'
                  ? <div style={{ fontSize: 12, color: 'var(--muted)', padding: '12px 0' }}>The gallery’s stored signature will be used{profile?.full_name ? `, signed for by ${profile.full_name}` : ''}.</div>
                  : <SigBox padRef={galleryPad} label="For Hourglass Gallery" />}
              </div>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          {saving && <span style={{ fontSize: 12, color: 'var(--muted)', marginRight: 'auto', alignSelf: 'center' }}>{saving}</span>}
          <button className="btn btn-outline" onClick={onClose} disabled={!!saving}>Cancel</button>
          <button className="btn btn-primary" onClick={create} disabled={!!saving}>{saving ? 'Working…' : 'Create signed note'}</button>
        </div>
      </div>
    </div>
  )
}
