import QRCode from 'qrcode'
import { supabase } from './supabase'

// Shared by Artworks and Stock take so a work's location is picked from one
// list rather than typed. (Plain "Storage" was split into Storage 1 / 2 on
// 2026-11-18.)
export const LOCATIONS = ['Main Gallery', 'Miniature Room', 'Storage 1', 'Storage 2', 'Safecourt']
// Old labels still offered when choosing what to count or tag, so works
// carrying them can be found and sorted. Empty while none remain.
export const LEGACY_LOCATIONS = []

// Why a work is not on the premises.
export const OFF_SITE_REASONS = ['On loan', 'Framer', 'With client (approval)', 'Exhibition / art fair', 'Artist studio', 'Consignor collected', 'Other']

export const RESULT = {
  pending:    { label: 'Not checked',  badge: 'badge-gray' },
  seen:       { label: 'Seen',         badge: 'badge-green' },
  elsewhere:  { label: 'Seen elsewhere', badge: 'badge-amber' },
  off_site:   { label: 'Off site',     badge: 'badge-blue' },
  not_found:  { label: 'Not found',    badge: 'badge-red' },
  unrecorded: { label: 'Found, not on list', badge: 'badge-amber' },
}

export const COUNT_STATUS = {
  counting:  { label: 'Counting',  badge: 'badge-blue' },
  review:    { label: 'Resolving differences', badge: 'badge-amber' },
  closed:    { label: 'Closed',    badge: 'badge-green' },
  cancelled: { label: 'Cancelled', badge: 'badge-gray' },
}

// A checked item that needs someone to look at it before the count closes.
// Off site is only a problem when HG Cat doesn't already show the work as out
// on loan (Reserved).
export function isProblem(item) {
  if (['elsewhere', 'not_found', 'unrecorded'].includes(item.result)) return true
  if (item.result === 'off_site') return !(item.expected_availability === 'Reserved' && item.off_site_reason === 'On loan')
  return false
}

export const ARTWORK_FIELDS = 'id,title,hg_code,artist_id,year,medium,dimensions,dimension_unit,image_url,thumbnail_url,location,availability,loaned_to,tag_printed_at'

// Supabase caps a select at 1000 rows; a whole-gallery count is ~2,400.
export async function selectAll(build) {
  const PAGE = 1000
  let all = [], from = 0
  for (;;) {
    const { data, error } = await build().range(from, from + PAGE - 1)
    if (error) throw error
    all = all.concat(data || [])
    if (!data || data.length < PAGE) return all
    from += PAGE
  }
}

export function sizeText(w) {
  if (!w?.dimensions) return ''
  return `${w.dimensions} ${w.dimension_unit === 'cm' ? 'cm' : 'in'}`
}

export function resizeImage(file, maxPx) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const scale = Math.min(1, maxPx / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not read photo')), 'image/jpeg', 0.85)
    }
    img.onerror = () => reject(new Error('Could not read photo'))
    img.src = URL.createObjectURL(file)
  })
}

// Uploads a stock-take photo at display size plus a thumbnail and full size,
// so it can later become the artwork's catalogue image unchanged.
export function uploadStockPhoto(file, countId) {
  return uploadArtworkPhoto(file, `stock-take/${countId}`)
}

// Same three sizes as the catalogue, under any folder of the artwork-images bucket.
export async function uploadArtworkPhoto(file, folder) {
  const base = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  const [display, thumb, full] = await Promise.all([resizeImage(file, 600), resizeImage(file, 150), resizeImage(file, 1600)])
  const bucket = supabase.storage.from('artwork-images')
  const res = await Promise.all([
    bucket.upload(`${base}_display.jpg`, display, { contentType: 'image/jpeg' }),
    bucket.upload(`${base}_thumb.jpg`, thumb, { contentType: 'image/jpeg' }),
    bucket.upload(`${base}_full.jpg`, full, { contentType: 'image/jpeg' }),
  ])
  const failed = res.find(r => r.error)
  if (failed) throw failed.error
  return bucket.getPublicUrl(`${base}_display.jpg`).data.publicUrl
}

export const photoVariants = url => ({
  image_url: url,
  thumbnail_url: url.replace(/_display\.jpg$/, '_thumb.jpg'),
  full_image_url: url.replace(/_display\.jpg$/, '_full.jpg'),
})

// The URL a stock tag's QR code opens. Short, so the code stays small and
// easy to scan; /t/:id forwards to the scan page.
export const tagUrl = id => `${window.location.origin}/t/${id}`

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// The gallery's sticker sheet: A4 cut into 4 columns × 14 rows, edge to edge,
// so each sticker is 52.5 × 21.2 mm (about 2 × 0.83 in). Content keeps a
// 1.5 mm inner margin because printers can't print to the paper edge.
export const TAG_SHEET = { cols: 4, rows: 14, w: 52.5, h: 297 / 14, pageW: 210, pageH: 297 }
export const TAGS_PER_SHEET = TAG_SHEET.cols * TAG_SHEET.rows

// Printers feed paper slightly off, and real sticker sheets don't always match
// their nominal size. After printing the test sheet staff can shift the whole
// layout (x, y in mm) and set the measured sticker height/width, so the rows
// stop drifting down the page. Kept per browser, since it belongs to that printer.
const NUDGE_KEY = 'hgcat-tag-nudge'
const DEFAULT_NUDGE = { x: 0, y: 0, h: Number(TAG_SHEET.h.toFixed(2)), w: TAG_SHEET.w }
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v != null ? n : d }
export function loadNudge() {
  try {
    const v = JSON.parse(localStorage.getItem(NUDGE_KEY)) || {}
    return { x: num(v.x, 0), y: num(v.y, 0), h: num(v.h, DEFAULT_NUDGE.h), w: num(v.w, DEFAULT_NUDGE.w) }
  } catch { return { ...DEFAULT_NUDGE } }
}
export function saveNudge(n) {
  try { localStorage.setItem(NUDGE_KEY, JSON.stringify(n)) } catch { /* private mode */ }
}
export const resetNudge = () => ({ ...DEFAULT_NUDGE })

function sheetCss(nudge = {}) {
  const S = TAG_SHEET
  const x = num(nudge.x, 0), y = num(nudge.y, 0)
  const h = Math.min(Math.max(num(nudge.h, DEFAULT_NUDGE.h), 15), 30)
  const w = Math.min(Math.max(num(nudge.w, DEFAULT_NUDGE.w), 40), 60)
  return `@page{size:A4;margin:0}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${S.pageW}mm}
body{font-family:Arial,"Helvetica Neue",sans-serif;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sheet{position:relative;width:${S.pageW}mm;height:${S.pageH}mm;overflow:hidden;page-break-after:always;break-after:page}
.sheet:last-child{page-break-after:auto;break-after:auto}
.grid{position:absolute;left:${x}mm;top:${y}mm;display:grid;grid-template-columns:repeat(${S.cols},${w}mm);grid-template-rows:repeat(${S.rows},${h}mm)}
.tag{display:flex;align-items:center;gap:1.6mm;padding:2.5mm 2mm;overflow:hidden}
.qr{width:14mm;height:14mm;flex-shrink:0;image-rendering:pixelated}
.txt{min-width:0;flex:1;line-height:1.15;overflow:hidden}
.code{font-size:9pt;font-weight:700;letter-spacing:.02em;white-space:nowrap}
.artist{font-size:6.2pt;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:.4mm}
.title{font-size:6pt;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta{font-size:5.4pt;color:#333;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.n{font-size:8pt;color:#999}
@media screen{body{background:#e9e6e0}.sheet{background:#fff;margin:12px auto;box-shadow:0 2px 10px rgba(0,0,0,.15)}.tag{outline:1px dashed #ccc}
.note{width:${S.pageW}mm;margin:12px auto 0;font-size:13px;line-height:1.5;color:#1a1714}}
@media print{.note{display:none}}`
}

const PRINT_NOTE = `<div class="note"><strong>Before printing:</strong> in the print dialog set <strong>Margins: None</strong> and
<strong>Scale: 100%</strong> (not "Fit to page"), and turn off headers and footers. Print one sheet on plain paper first and hold it against the sticker sheet.</div>`

function writeAndPrint(win, title, css, body) {
  if (!win || win.closed) throw new Error('Allow pop-ups to print tags')
  win.document.open()
  win.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(title)}</title><style>${css}</style></head><body>${PRINT_NOTE}${body}</body></html>`)
  win.document.close()
  setTimeout(() => win.print(), 600)
}

function sheets(cells) {
  const out = []
  for (let i = 0; i < cells.length; i += TAGS_PER_SHEET) {
    out.push(`<div class="sheet"><div class="grid">${cells.slice(i, i + TAGS_PER_SHEET).join('')}</div></div>`)
  }
  return out.join('')
}

// `skip` leaves that many stickers blank at the start so a part-used sheet can
// go back through the printer. `win` must be opened synchronously in the click
// handler, or pop-up blockers stop it.
export function openPrintWindow() {
  const win = window.open('', '_blank', 'width=900,height=1000')
  if (win) win.document.write('<p style="font-family:sans-serif;padding:24px">Preparing tags…</p>')
  return win
}

export async function printTags(win, works, artistName, { skip = 0, nudge = loadNudge() } = {}) {
  const tags = await Promise.all(works.map(async w => ({
    w, qr: await QRCode.toDataURL(tagUrl(w.id), { margin: 0, width: 280, errorCorrectionLevel: 'M' }),
  })))
  const cells = [...Array(skip).fill('<div class="tag"></div>'), ...tags.map(({ w, qr }) => `
    <div class="tag">
      <img class="qr" src="${qr}" alt="">
      <div class="txt">
        <div class="code">${esc(w.hg_code || '—')}</div>
        <div class="artist">${esc(artistName(w.artist_id))}</div>
        <div class="title">${esc(w.title)}</div>
        <div class="meta">${esc([w.year, sizeText(w)].filter(Boolean).join(' · '))}</div>
      </div>
    </div>`)]
  writeAndPrint(win, `Stock tags (${works.length})`, sheetCss(nudge), sheets(cells))
}

// One sheet with every sticker outlined and numbered, to print on plain paper
// and hold against the sticker sheet to check the line-up.
export function printTestSheet(win, nudge = loadNudge()) {
  const cells = Array.from({ length: TAGS_PER_SHEET }, (_, i) =>
    `<div class="tag" style="outline:.2mm solid #000;justify-content:center"><span class="n">${i + 1}</span></div>`)
  writeAndPrint(win, 'Stock tag test sheet', sheetCss(nudge), sheets(cells))
}
