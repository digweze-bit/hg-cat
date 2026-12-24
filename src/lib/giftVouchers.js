import { formatAmount } from './currencies'

// No 0/O, 1/I: codes get read out over the phone. 32 characters, so taking
// each random byte modulo 32 is unbiased.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export function newVoucherCode() {
  const c = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => ALPHABET[b % 32]).join('')
  return `HGV-${c.slice(0, 4)}-${c.slice(4)}`
}

export const today = () => new Date().toLocaleDateString('en-CA')

export const fmtDate = d => d
  ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  : ''

// Balance and display state come from the redemption payments, never stored
export function withBalance(v) {
  const used = (v.payments || []).reduce((s, p) => s + Number(p.amount), 0)
  const balance = Math.round((Number(v.amount) - used) * 100) / 100
  let state = v.status
  if (v.status === 'sold') {
    if (balance <= 0) state = 'redeemed'
    else if (v.sale_invoice?.status === 'cancelled') state = 'cancelled'
    else if (v.expires_on && v.expires_on < today()) state = 'expired'
    else if (used > 0) state = 'part-used'
  }
  return { ...v, balance, state }
}

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export const CARD_FONTS = 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500&family=Montserrat:wght@400;500&display=swap'

// The gift card, drawn as one 6 x 4 in SVG so print and screen are identical.
// textLength pins each line's width, so a fallback font can't break the layout.
export function voucherCardSVG(v) {
  const ink = '#232323', rule = '#8f8069'
  const line = (text, y, size, width, extra = '') =>
    `<text x="${768 - width / 2}" y="${y}" font-size="${size}" textLength="${width}" ${extra}>${text}</text>`
  const value = formatAmount(v.amount, v.currency).replace(/\.00$/, '')
  const foot = [v.code, v.expires_on && `Valid until ${fmtDate(v.expires_on)}`].filter(Boolean).join('   \u00B7   ')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1536 1024" role="img" aria-label="Gift card ${esc(v.code)}, ${esc(value)}"
    style="display:block;width:100%;height:auto" fill="${ink}" font-family="Montserrat, 'Century Gothic', Helvetica, sans-serif">
    <rect width="1536" height="1024" fill="#f8f5ee"/>
    <rect x="38" y="38" width="1460" height="948" fill="none" stroke="${rule}" stroke-width="4"/>
    <path d="M664 148h23v78h80v-78h24v173h-24v-77h-80v77h-23z"/>
    <path d="M853 148h25l-49 173h-25z" fill="#e07f22"/>
    ${line('HOURGLASS', 396, 54, 543, 'font-weight="500"')}
    ${line('GALLERY', 452, 35, 298, 'font-weight="500"')}
    <path d="M675 532h186M675 758h186" stroke="${rule}" stroke-width="3"/>
    ${line('GIFT CARD', 682, 86, 620, `font-weight="500" font-family="'Cormorant Garamond', Georgia, serif"`)}
    <text x="768" y="816" font-size="29" text-anchor="middle" letter-spacing="2">${esc(value)}</text>
    ${line('298C AKIN OLUGBADE STREET, VICTORIA ISLAND', 884, 21, 668)}
    <text x="768" y="948" font-size="18" text-anchor="middle" letter-spacing="2.5" fill="#6b6760" xml:space="preserve">${esc(foot)}</text>
  </svg>`
}

// Light PDF of one card, small enough to email or WhatsApp: a 300 dpi image on a
// 6 x 4 in page. An SVG drawn to a canvas can't see the page's fonts, so they are
// embedded, cut down to a fixed set of characters. (Fixed, so that voucher codes
// are never sent to Google.)
const PDF_FONTS = CARD_FONTS + '&text=' + encodeURIComponent(
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ,.-\u00B7\u20A6$\u00A3\u20AC\u20B5\u00A5')

const dataURL = blob => new Promise((res, rej) => {
  const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob)
})
const get = async url => { const r = await fetch(url); if (!r.ok) throw new Error('Could not load the card fonts'); return r }

export async function downloadVoucherPDF(v) {
  let css = await (await get(PDF_FONTS)).text()
  for (const url of new Set(css.match(/https:[^)'"]+/g))) {
    css = css.replaceAll(url, await dataURL(await (await get(url)).blob()))
  }
  const svg = voucherCardSVG(v).replace('<svg ', '<svg width="1800" height="1200" ').replace('<rect', `<style>${css}</style><rect`)
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await img.decode()
  const canvas = Object.assign(document.createElement('canvas'), { width: 1800, height: 1200 })
  const ctx = canvas.getContext('2d')
  // Embedded fonts can miss the first draw, so draw, wait, and draw again
  ctx.drawImage(img, 0, 0)
  await new Promise(res => setTimeout(res, 150))
  ctx.drawImage(img, 0, 0)
  const { default: jsPDF } = await import('jspdf')
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'in', format: [6, 4] })
  pdf.addImage(canvas.toDataURL('image/jpeg', 0.88), 'JPEG', 0, 0, 6, 4)
  pdf.save(`Hourglass gift card ${v.code}.pdf`)
}

// One 6 x 4 in page per card
export function printVouchers(vouchers) {
  const w = window.open('', '_blank', 'width=960,height=700')
  if (!w) { alert('Please allow popups for this site to print vouchers'); return }
  w.document.open()
  w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${vouchers.length === 1 ? esc(vouchers[0].code) : 'Gift cards'}</title>
<link rel="stylesheet" href="${CARD_FONTS}"><style>
@page{size:6in 4in;margin:0}
*{margin:0;padding:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
section{width:6in;height:4in;overflow:hidden;break-after:page}
section:last-child{break-after:auto}
@media screen{body{padding:24px}section{margin-bottom:24px}}
</style></head><body>${vouchers.map(v => `<section>${voucherCardSVG(v)}</section>`).join('')}</body></html>`)
  w.document.close()
  w.focus()
  // Print once the fonts are in, but never wait more than 3 seconds for them
  const fonts = new Promise(res => { w.onload = res }).then(() => Promise.all(
    ['500 20px "Cormorant Garamond"', '400 20px Montserrat', '500 20px Montserrat'].map(f => w.document.fonts.load(f, 'GIFT \u20A6'))
  )).catch(() => {})
  Promise.race([fonts, new Promise(res => setTimeout(res, 3000))]).then(() => setTimeout(() => w.print(), 200))
}
