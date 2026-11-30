// Signed consignment note as a PDF (A4), built in the browser so it can be
// saved to the Forms record, downloaded or shared straight from a phone.
import jsPDF from 'jspdf'
import { termsSummary, workTerms } from './consignmentNote'

const INK = '#1a1714'
const MUTED = '#6b6760'
const FAINT = '#999999'
const SYM = { NGN: 'NGN ', USD: 'USD ', GBP: 'GBP ', EUR: 'EUR ' } // jsPDF's core fonts have no ₦ glyph

export const fmtPrice = (amount, currency = 'NGN') =>
  amount === '' || amount == null ? '—' : `${SYM[currency] || ''}${Number(amount).toLocaleString()}`

// The core PDF fonts are Latin-1 only: swap the few characters they lack.
const pdfText = s => String(s ?? '')
  .replace(/₦/g, 'NGN ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/—/g, '-').replace(/–/g, '-').replace(/…/g, '...')

// Flatten any image (PNG signatures included) onto white and re-encode as a
// modest JPEG, so a note with several photos stays small enough to share.
function toJpeg(src, maxPx) {
  return new Promise(resolve => {
    if (!src) return resolve('')
    const img = new Image()
    img.onload = () => {
      const s = Math.min(1, maxPx / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s))
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height)
      ctx.drawImage(img, 0, 0, c.width, c.height)
      resolve(c.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => resolve('')
    img.src = src
  })
}

function imgSize(doc, src, maxW, maxH) {
  try {
    const p = doc.getImageProperties(src)
    const s = Math.min(maxW / p.width, maxH / p.height)
    return { w: p.width * s, h: p.height * s }
  } catch { return { w: maxW, h: maxH } }
}

/**
 * @param {object} p
 * @param {object} p.consignor   { name, type, email, phone, address, sale_type, term_type, commission_rate, fixed_amount }
 * @param {object[]} p.works     { title, year, artist_name, medium, dimensions, price, currency, commission_rate, photo (data URL) }
 * @param {string[]} p.terms
 * @param {string} p.reference
 * @param {string} p.date        consignment date, YYYY-MM-DD
 * @param {string} p.consignorSig data URL of the consignor's drawn signature
 * @param {string} p.gallerySig  data URL of the gallery signature
 * @param {string} p.gallerySigner name printed under the gallery signature
 * @returns {Promise<Blob>}
 */
export async function buildConsignmentNotePdf({ consignor, works, terms, reference, date, consignorSig, gallerySig, gallerySigner }) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pw = 210, ph = 297, m = 16, cw = pw - m * 2
  let y = m

  const font = (size, style = 'normal', color = INK) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(color) }
  const footer = () => {
    doc.setDrawColor('#e0dbd4'); doc.setLineWidth(0.2); doc.line(m, ph - 14, pw - m, ph - 14)
    font(7, 'normal', FAINT)
    doc.text('Hourglass Gallery  ·  298C Akin Olugbade Street, Victoria Island, Lagos  ·  info@hourglassgallery.com', pw / 2, ph - 9, { align: 'center' })
    doc.text(pdfText(reference || ''), pw - m, ph - 9, { align: 'right' })
  }
  const ensure = h => { if (y + h > ph - 22) { footer(); doc.addPage(); y = m } }

  const dateText = new Date((date || new Date().toISOString().slice(0, 10)) + 'T00:00:00')
    .toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

  // Header
  let logo = ''
  try { const a = await import('./assets'); logo = await toJpeg(a.LOGO_SMALL_B64 || a.LOGO_B64 || '', 600) } catch { /* text fallback */ }
  const [photos, sigA, sigB] = await Promise.all([
    Promise.all(works.map(w => toJpeg(w.photo, 500))),
    toJpeg(consignorSig, 600),
    toJpeg(gallerySig, 600),
  ])
  if (logo) {
    const s = imgSize(doc, logo, 60, 11)
    doc.addImage(logo, 'JPEG', m, y, s.w, s.h)
  } else {
    font(13); doc.text('HOURGLASS GALLERY', m, y + 7)
  }
  doc.setFont('times', 'normal'); doc.setFontSize(20); doc.setTextColor(INK)
  doc.text('Consignment Note', pw - m, y + 6, { align: 'right' })
  font(8.5, 'normal', MUTED)
  doc.text(pdfText(`Ref ${reference || '-'}  ·  ${dateText}`), pw - m, y + 11.5, { align: 'right' })
  y += 16
  doc.setDrawColor(INK); doc.setLineWidth(0.6); doc.line(m, y, pw - m, y)
  y += 8

  // Parties
  const colW = (cw - 10) / 2
  const party = (x, label, name, lines) => {
    let yy = y
    font(7, 'normal', FAINT); doc.text(label.toUpperCase(), x, yy); yy += 5
    font(11, 'bold'); doc.text(doc.splitTextToSize(pdfText(name || '-'), colW), x, yy); yy += 5
    font(9, 'normal', MUTED)
    lines.filter(Boolean).forEach(l => {
      const wrapped = doc.splitTextToSize(pdfText(l), colW)
      doc.text(wrapped, x, yy); yy += wrapped.length * 4
    })
    return yy
  }
  const y1 = party(m, 'Consignor', consignor?.name, [consignor?.type, consignor?.address, consignor?.email, consignor?.phone])
  const y2 = party(m + colW + 10, 'Consignee', 'Hourglass Gallery', ['298C Akin Olugbade Street, Victoria Island, Lagos', 'info@hourglassgallery.com'])
  y = Math.max(y1, y2) + 6

  // Works
  font(7, 'normal', FAINT)
  doc.text(`WORKS ON CONSIGNMENT (${works.length})  ·  CONSIGNED ${dateText.toUpperCase()}`, m, y)
  y += 3
  doc.setDrawColor(INK); doc.setLineWidth(0.4); doc.line(m, y, pw - m, y)
  y += 4

  const TH = 30 // thumbnail box
  works.forEach((w, i) => {
    const textX = m + 8 + TH + 5
    const textW = cw - (textX - m) - 42
    const lines = []
    const title = `${w.title || 'Untitled'}${w.year ? `, ${w.year}` : ''}`
    const sub = [w.artist_name, [w.medium, w.dimensions].filter(Boolean).join('  ·  '), w.notes, w.hg_code].filter(Boolean)
    font(10.5, 'bolditalic')
    const titleLines = doc.splitTextToSize(pdfText(title), textW)
    font(9, 'normal', MUTED)
    sub.forEach(s => lines.push(...doc.splitTextToSize(pdfText(s), textW)))
    const rowH = Math.max(TH, titleLines.length * 4.6 + lines.length * 4.2) + 6
    ensure(rowH)

    font(9, 'normal', FAINT); doc.text(String(i + 1), m, y + 4)
    if (photos[i]) {
      const s = imgSize(doc, photos[i], TH, TH)
      doc.addImage(photos[i], 'JPEG', m + 8 + (TH - s.w) / 2, y + (TH - s.h) / 2, s.w, s.h)
    } else {
      doc.setFillColor('#f0ece4'); doc.rect(m + 8, y, TH, TH, 'F')
    }
    let ty = y + 4
    font(10.5, 'bolditalic'); doc.text(titleLines, textX, ty); ty += titleLines.length * 4.6
    font(9, 'normal', MUTED); doc.text(lines, textX, ty)

    font(10, 'bold'); doc.text(pdfText(fmtPrice(w.price, w.currency)), pw - m, y + 4, { align: 'right' })
    font(8, 'normal', MUTED); doc.text(pdfText(workTerms(w, consignor)), pw - m, y + 9, { align: 'right' })

    y += rowH
    doc.setDrawColor('#ece8e1'); doc.setLineWidth(0.2); doc.line(m, y - 3, pw - m, y - 3)
  })
  y += 3

  // Terms
  ensure(20)
  font(8, 'bold'); doc.text('TERMS OF CONSIGNMENT', m, y); y += 5
  const summary = termsSummary(consignor, works)
  if (summary.length) {
    font(9, 'normal')
    const sl = summary.flatMap(s => doc.splitTextToSize(pdfText(s), cw - 6))
    ensure(sl.length * 4.2 + 5)
    doc.setFillColor('#f9f8f6'); doc.rect(m, y - 3.5, cw, sl.length * 4.2 + 3, 'F')
    doc.text(sl, m + 3, y); y += sl.length * 4.2 + 3
  }
  font(8.5, 'normal', '#3a3732')
  terms.filter(t => t && t.trim()).forEach((t, i) => {
    const tl = doc.splitTextToSize(pdfText(t.trim()), cw - 7)
    ensure(tl.length * 3.9 + 1.5)
    doc.text(`${i + 1}.`, m, y)
    doc.text(tl, m + 7, y)
    y += tl.length * 3.9 + 1.5
  })

  // Signatures
  y += 6
  ensure(42)
  const sigW = (cw - 20) / 2, sx2 = m + sigW + 20
  const putSig = (src, x) => {
    if (!src) return
    const s = imgSize(doc, src, sigW, 22)
    doc.addImage(src, 'JPEG', x, y + 22 - s.h, s.w, s.h)
  }
  putSig(sigA, m)
  putSig(sigB, sx2)
  y += 24
  doc.setDrawColor(INK); doc.setLineWidth(0.3)
  doc.line(m, y, m + sigW, y); doc.line(sx2, y, sx2 + sigW, y)
  y += 4.5
  font(9, 'bold')
  doc.text(doc.splitTextToSize(pdfText(`Consignor: ${consignor?.name || ''}`), sigW), m, y)
  doc.text('For Hourglass Gallery', sx2, y)
  y += 4.5
  font(8, 'normal', MUTED)
  doc.text(`Signed ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`, m, y)
  doc.text(pdfText(gallerySigner ? `${gallerySigner} · authorised signatory` : 'Authorised signatory'), sx2, y)

  footer()
  return doc.output('blob')
}
