import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabasePublic'
import QRCode from 'qrcode'
import ArtworkInquiryEmbed from '../components/ArtworkInquiryEmbed'

/**
 * Loads the signed-in client on demand. Only called when the anon read came
 * back empty, i.e. staff previewing a work that RLS hides from the public —
 * so a public visitor never downloads or constructs an auth client.
 */
async function staffClientIfSignedIn() {
  try {
    if (!localStorage.getItem('hgcat-auth')) return null
  } catch (_) { return null }
  const { supabase: authed } = await import('../lib/supabase')
  const { data: { session } } = await authed.auth.getSession()
  return session ? authed : null
}

export default function ArtworkPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const isGalleryView = searchParams.get('view') === 'gallery'
  const [artwork, setArtwork] = useState(null)
  const [artist, setArtist]   = useState(null)
  const [loading, setLoading] = useState(true)
  const [qrDataUrl, setQrDataUrl] = useState(null)
  const [showFullRes, setShowFullRes] = useState(false)
  const [lightbox, setLightbox] = useState(false)
  const [siblings, setSiblings] = useState([])
  const [inquiryOpen, setInquiryOpen] = useState(false)
  const [shopListingId, setShopListingId] = useState(null)

  useEffect(() => {
    setLoading(true)
    setArtist(null)
    setShowFullRes(false)
    setLightbox(false)
    setSiblings([])
    setInquiryOpen(false)
    setShopListingId(null)
    window.scrollTo(0, 0)
    supabase.rpc('shop_listing_for_artwork', { p_artwork_id: id }).then(({ data }) => setShopListingId(data || null))

    async function load() {
      // Read as anon by default so this page never holds an auth session — a
      // second tab refreshing its own token is what gets the admin signed out.
      // Hidden works are invisible to anon, so when staff open one to preview
      // it we fall back to the signed-in client just for that case.
      let client = supabase
      let { data: w } = await client.from('artworks').select('*').eq('id', id).single()
      if (!w) {
        const staffClient = await staffClientIfSignedIn()
        if (staffClient) {
          client = staffClient
          ;({ data: w } = await client.from('artworks').select('*').eq('id', id).single())
        }
      }
      if (!w) { setLoading(false); return }
      setArtwork(w)
      if (w.artist_id) {
        const { data: a } = await client.from('artists').select('*').eq('id', w.artist_id).single()
        setArtist(a)
        // Fresh query every load — links get shared externally, so we can't
        // rely on router state carrying the artist's work list.
        const { data: sibs } = await client.from('artworks')
          .select('id, sort_order, title')
          .eq('artist_id', w.artist_id)
          .eq('visible', true)
          .order('sort_order', { ascending: true })
          .order('title', { ascending: true })
        setSiblings(sibs || [])
      }
      const url = `${window.location.origin}/artwork/${id}?view=gallery`
      const dataUrl = await QRCode.toDataURL(url, { width: 220, margin: 1, color: { dark: '#1a1714', light: '#ffffff' } })
      setQrDataUrl(dataUrl)
      setLoading(false)
    }
    load()
  }, [id])

  const siblingIndex = siblings.findIndex(s => s.id === id)
  const prevSibling = siblingIndex > 0 ? siblings[siblingIndex - 1] : null
  const nextSibling = siblingIndex >= 0 && siblingIndex < siblings.length - 1 ? siblings[siblingIndex + 1] : null

  function whatsappShare() {
    const url = `${window.location.origin}/artwork/${id}`
    const text = artwork
      ? `*${artwork.title}*\n${artist?.name || ''}\n${[artwork.year, artwork.medium, artwork.dimensions ? artwork.dimensions + ' ' + (artwork.dimension_unit === 'cm' ? 'cm' : 'in') : null].filter(Boolean).join(' · ')}\n\n${url}`
      : url
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank')
  }

  function printPage() { window.print() }

  if (loading) return (
    <div style={{ minHeight:'100vh', background:'#fff', display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div style={{ fontFamily:"'Inter',-apple-system,sans-serif", color:'#9a9490', fontSize:13 }}>Loading...</div>
    </div>
  )

  if (!artwork) return (
    <div style={{ minHeight:'100vh', background:'#fff', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:16 }}>
      <div style={{ fontFamily:"'Cormorant Garamond',Georgia,serif", fontSize:22, color:'#1a1714' }}>Artwork not found</div>
      <button onClick={() => navigate('/')} style={{ fontFamily:"'Inter',sans-serif", fontSize:13, color:'#9a9490', background:'none', border:'none', cursor:'pointer', textDecoration:'underline' }}>&larr; Back to catalogue</button>
    </div>
  )

  return (
    <>
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: white !important; }
          .artwork-page { max-width: 100% !important; padding: 0 !important; }
        }
        @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;1,300;1,400&family=Inter:wght@300;400;500;600&display=swap');

        .aw-grid { display:grid; grid-template-columns: 1fr; gap:28px; align-items:start; }
        .aw-img { max-height: 560px; width:100%; object-fit:contain; }
        .aw-title { font-size: 13px; }

        @media (min-width: 900px) {
          .aw-grid { grid-template-columns: 1fr 1fr; gap:56px; }
          .aw-img { max-height: 680px; }
        }
        @media (max-width: 899px) {
          .aw-grid { grid-template-columns: 1fr !important; gap:20px !important; }
          .aw-img { max-height: 50vh; }
          .artwork-page { padding: 16px 14px 40px !important; }
        }
        .aw-body { font-family:'Inter',-apple-system,sans-serif; }
      `}</style>

      <div className="aw-body" style={{ minHeight:'100vh', background:'#fff', overflowY:'auto' }}>

        {/* Top bar — logo only */}
        <div className="no-print" style={{ borderBottom:'1px solid #e8e3db', background:'#fff', padding:'14px 20px', display:'flex', alignItems:'center', justifyContent:'center' }}>
          <a href="/" style={{ display:'flex', flexDirection:'column', gap:0, textDecoration:'none', lineHeight:1.1, alignItems:'center' }}>
            <div style={{ display:'flex', alignItems:'baseline', gap:1 }}>
              <span style={{ fontWeight:700, fontSize:14, letterSpacing:'-.01em', color:'#1a1714' }}>HOURGLASS</span>
              <span style={{ fontWeight:700, fontSize:14, color:'#E05C2A' }}>/</span>
            </div>
            <span style={{ fontWeight:700, fontSize:8, letterSpacing:'.2em', color:'#E05C2A', marginLeft:1 }}>GALLERY</span>
          </a>
        </div>

        {/* Main content */}
        <div className="artwork-page" style={{ maxWidth:1100, margin:'0 auto', padding:'32px 20px 60px' }}>

          {/* Breadcrumb — back to the artist's page */}
          {artist && (
            <button className="no-print" onClick={() => navigate(`/artist/${artist.id}`)}
              style={{ display:'flex', alignItems:'center', gap:5, marginBottom:20, background:'none', border:'none', cursor:'pointer', padding:0, fontSize:11, color:'#9a9490', fontFamily:'inherit' }}>
              &larr; {artist.name}
            </button>
          )}

          <div className="aw-grid">

            {/* Image — always first */}
            <div>
              {artwork.image_url ? (
                <>
                  <img className="aw-img" onClick={() => setLightbox(true)} src={showFullRes && artwork.full_image_url ? artwork.full_image_url : artwork.image_url} alt={artwork.title}
                    style={{ width:'100%', display:'block', borderRadius:2, objectFit:'contain', background:'#f0ece6', cursor:'zoom-in' }} />
                  {artwork.full_image_url && !showFullRes && (
                    <button onClick={() => setShowFullRes(true)}
                      style={{ marginTop:8, fontSize:11, color:'#9a9490', background:'none', border:'1px solid #e8e3db', borderRadius:3, padding:'5px 10px', cursor:'pointer', fontFamily:'inherit' }}>
                      View higher resolution
                    </button>
                  )}
                </>
              ) : (
                <div style={{ width:'100%', aspectRatio:'3/4', background:'#ede9e2', borderRadius:2, display:'flex', alignItems:'center', justifyContent:'center' }}>
                  <span style={{ fontSize:12, color:'#b0aa9f' }}>No image on file</span>
                </div>
              )}
            </div>

            {/* Details */}
            <div style={{ paddingTop:8 }}>

              {artwork.hg_code && (
                <div style={{ fontSize:10, fontWeight:600, letterSpacing:'.1em', color:'#b8883a', marginBottom:8, textTransform:'uppercase' }}>
                  {artwork.hg_code}
                </div>
              )}

              {/* Title — harmonised, responsive */}
              <h1 className="aw-title" style={{ fontFamily:"'Inter',sans-serif", fontWeight:600, lineHeight:1.3, color:'#1a1714', margin:'0 0 4px' }}>
                {artwork.title}
              </h1>

              {artist && (
                <div style={{ fontSize:14, color:'#5a5550', marginBottom:18, fontWeight:400 }}>
                  {artist.name}
                  {(artist.born || artist.died) && (
                    <span style={{ fontSize:12, color:'#9a9490', marginLeft:6 }}>
                      ({artist.born}{artist.died ? `–${artist.died}` : ''}){artist.nationality ? `, ${artist.nationality}` : ''}
                    </span>
                  )}
                </div>
              )}

              {/* Detail fields */}
              <div style={{ borderTop:'1px solid #e8e3db', paddingTop:16, marginBottom:16, display:'flex', flexDirection:'column', gap:10 }}>
                {[
                  ['Year', artwork.year],
                  ['Medium', artwork.medium],
                  ['Dimensions', artwork.dimensions ? `${artwork.dimensions} ${artwork.dimension_unit === 'cm' ? 'cm' : 'in'}` : null],
                  ['Category', artwork.category],
                  ['Edition', artwork.edition_info],
                  ['Series', artwork.series],
                  ['Framed', artwork.is_framed ? `Yes${artwork.frame_cost ? ` (frame: ₦${Number(artwork.frame_cost).toLocaleString()})` : ''}` : null],

                ].filter(([,v]) => v).map(([label, value]) => (
                  <div key={label} style={{ display:'flex', gap:0 }}>
                    <div style={{ fontSize:10, fontWeight:600, letterSpacing:'.08em', textTransform:'uppercase', color:'#9a9490', width:100, flexShrink:0, paddingTop:1 }}>{label}</div>
                    <div style={{ fontSize:13, color:'#1a1714' }}>{value}</div>
                  </div>
                ))}
              </div>

              {/* Price — gallery/QR view only */}
              {isGalleryView && (artwork.price || artwork.retail_price) && (
                <div style={{ paddingTop:16, borderTop:'1px solid #e8e3db' }}>
                  <div style={{ fontFamily:"'Inter',sans-serif", fontSize:13, fontWeight:600, color:'#1a1714' }}>
                    {artwork.price || `₦${Number(artwork.retail_price).toLocaleString()}`}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* About — full width, below the two-column area */}
          {(artist?.bio || artwork.writeup) && (
            <div style={{ background:'#fff', border:'1px solid #e8e3db', borderRadius:3, padding:'24px 26px', marginTop:32 }}>
              {artwork.writeup && (
                <>
                  <div style={{ fontSize:10, fontWeight:600, letterSpacing:'.1em', textTransform:'uppercase', color:'#000', marginBottom:10 }}>About this work</div>
                  <div style={{ fontSize:13, color:'#000', lineHeight:1.75 }}>{artwork.writeup.split('\n\n').map((p,i) => <p key={i} style={{ marginBottom:'1em' }}>{p.trim()}</p>)}</div>
                </>
              )}
              {artist?.bio && (
                <>
                  {artwork.writeup && <div style={{ borderTop:'1px solid #e8e3db', margin:'20px 0', clear:'both' }} />}
                  <div style={{ fontSize:10, fontWeight:600, letterSpacing:'.1em', textTransform:'uppercase', color:'#000', marginBottom:10 }}>About the artist</div>
                  {artist.portrait_url && (
                    <img src={artist.portrait_url} alt={artist.name}
                      style={{ width:48, height:48, borderRadius:'50%', objectFit:'cover', float:'left', marginRight:14, marginBottom:4 }}/>
                  )}
                  <div style={{ fontSize:13, color:'#000', lineHeight:1.75 }}>{artist.bio.split('\n\n').map((p,i) => <p key={i} style={{ marginBottom:'1em' }}>{p.trim()}</p>)}</div>
                </>
              )}
            </div>
          )}

          {/* Availability — small, bottom of page */}
          <div style={{ marginTop:28, textAlign:'center' }}>
            <span style={{
              fontSize:9, padding:'3px 9px', borderRadius:2, fontWeight:600, letterSpacing:'.07em', textTransform:'uppercase',
              background: artwork.availability === 'Available' ? '#edf7f0' : artwork.availability === 'Sold' ? '#fef2f0' : '#fef9ec',
              color: artwork.availability === 'Available' ? '#27ae60' : artwork.availability === 'Sold' ? '#c0392b' : '#b8862a',
            }}>
              {artwork.availability}
            </span>
          </div>

          {/* Listed in the online shop — link to its buy page */}
          {shopListingId && (
            <div className="no-print" style={{ marginTop:16, display:'flex', justifyContent:'center' }}>
              <button onClick={() => navigate(`/shop/${shopListingId}`)}
                style={{ padding:'9px 22px', borderRadius:3, border:'1px solid #1a1714', background:'#1a1714', color:'#fff', fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:'inherit' }}>
                Buy online
              </button>
            </div>
          )}

          {/* Actions — Share / QR / Print / Inquire */}
          <div className="no-print" style={{ marginTop:16, display:'flex', gap:8, flexWrap:'wrap', justifyContent:'center' }}>
            <button onClick={whatsappShare}
              style={{ display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:3, border:'1px solid #25D366', background:'#fff', color:'#25D366', fontSize:11, fontWeight:600, cursor:'pointer', fontFamily:'inherit' }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="#25D366"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
              Share
            </button>
            {isGalleryView && qrDataUrl && (
              <a href={qrDataUrl} download={`QR-${artwork.hg_code||artwork.id}.png`}
                style={{ display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:3, border:'1px solid #e8e3db', background:'#fff', color:'#1a1714', fontSize:11, fontWeight:600, cursor:'pointer', fontFamily:'inherit', textDecoration:'none' }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="3" height="3"/><rect x="19" y="14" width="2" height="2"/><rect x="14" y="19" width="2" height="2"/><rect x="19" y="19" width="2" height="2"/></svg>
                QR
              </a>
            )}
            <button onClick={printPage}
              style={{ display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:3, border:'1px solid #e8e3db', background:'#fff', color:'#1a1714', fontSize:11, fontWeight:600, cursor:'pointer', fontFamily:'inherit' }}>
              Print
            </button>
            <button onClick={() => setInquiryOpen(v => !v)}
              style={{
                display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:3,
                border: inquiryOpen ? '1px solid #E05C2A' : '1px solid #e8e3db',
                background:'#fff', color: inquiryOpen ? '#E05C2A' : '#1a1714',
                fontSize:11, fontWeight:600, cursor:'pointer', fontFamily:'inherit',
              }}>
              Inquire
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                style={{ transform: inquiryOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition:'transform 220ms ease' }}>
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
          </div>

          {/* Inquiry form */}
          <div className="no-print" style={{ marginTop:16 }}>
            <ArtworkInquiryEmbed expanded={inquiryOpen} artworkId={artwork.id} artworkTitle={artwork.title} artistName={artist?.name} />
          </div>
          {/* Lightbox */}
          {lightbox && (
            <div className="no-print" onClick={() => setLightbox(false)}
              style={{ position:'fixed', inset:0, zIndex:9999, background:'rgba(0,0,0,.92)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'zoom-out', padding:16 }}>
              <img src={artwork.full_image_url || artwork.image_url} alt={artwork.title}
                style={{ maxWidth:'95vw', maxHeight:'95vh', objectFit:'contain', borderRadius:2 }} />
              <button onClick={() => setLightbox(false)}
                style={{ position:'absolute', top:16, right:20, background:'none', border:'none', color:'#fff', fontSize:28, cursor:'pointer', opacity:.7 }}>
                {'✕'}
              </button>
            </div>
          )}

          {/* Previous / Next — same artist */}
          {artist && siblings.length > 1 && (
            <div className="no-print" style={{ marginTop:32, paddingTop:20, borderTop:'1px solid #e8e3db', display:'flex', alignItems:'center', justifyContent:'space-between', gap:12 }}>
              <button
                onClick={() => prevSibling && navigate(`/artwork/${prevSibling.id}${isGalleryView ? '?view=gallery' : ''}`)}
                disabled={!prevSibling}
                style={{
                  display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:3,
                  border:'1px solid #e8e3db', background:'#fff',
                  color: prevSibling ? '#1a1714' : '#d8d3cb',
                  fontSize:11, fontWeight:600, cursor: prevSibling ? 'pointer' : 'default',
                  fontFamily:'inherit', opacity: prevSibling ? 1 : .5,
                }}>
                &larr; Previous
              </button>
              <span style={{ fontSize:11, color:'#9a9490' }}>{siblingIndex + 1} of {siblings.length} by {artist.name}</span>
              <button
                onClick={() => nextSibling && navigate(`/artwork/${nextSibling.id}${isGalleryView ? '?view=gallery' : ''}`)}
                disabled={!nextSibling}
                style={{
                  display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:3,
                  border:'1px solid #e8e3db', background:'#fff',
                  color: nextSibling ? '#1a1714' : '#d8d3cb',
                  fontSize:11, fontWeight:600, cursor: nextSibling ? 'pointer' : 'default',
                  fontFamily:'inherit', opacity: nextSibling ? 1 : .5,
                }}>
                Next &rarr;
              </button>
            </div>
          )}

          {/* Footer */}
          <div style={{ marginTop:32, paddingTop:20, borderTop:'1px solid #e8e3db', display:'flex', flexDirection:'column', gap:6, alignItems:'center', textAlign:'center' }}>
            <div style={{ fontSize:11, color:'#9a9490' }}>
              Hourglass Gallery · 298C Akin Olugbade Street, Victoria Island, Lagos
            </div>
            <a href="/" style={{ fontSize:11, color:'#9a9490', textDecoration:'none' }}>&larr; Back to catalogue</a>
          </div>
        </div>
      </div>
    </>
  )
}

