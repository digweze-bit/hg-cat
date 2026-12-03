// Printable week of the media schedule: one A4 landscape sheet, a column per
// day, that can be printed or saved as PDF from the print dialog and sent out.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]))

const STATE_LABEL = { done:'Done', extra:'Extra', skipped:'Skipped', missed:'Missed', due:'Due today', upcoming:'' }
const STATE_COLOR = { done:'#2f7d4f', extra:'#2c5d8a', skipped:'#999', missed:'#b3261e', due:'#b8883a', upcoming:'#999' }

/**
 * @param {object} p
 * @param {string} p.title        e.g. "Week of 7 – 13 Dec 2026"
 * @param {string} p.scope        e.g. "All three houses" or "Picturebox"
 * @param {{label:string, items:object[]}[]} p.days   seven days, Monday first
 *        item: { house, houseShort, accent, channel, state, title, thumb, note, results }
 * @param {{who:string, theme:string, brief?:string}[]} p.themes
 * @param {{label:string, accent:string, posts:number, checks:number}[]} p.totals
 */
export async function printMediaWeek({ title, scope, days, themes, totals }) {
  // Open inside the click so popup blockers allow it.
  const w = window.open('', '_blank', 'width=1200,height=800')
  if (!w) { alert('Please allow popups to print the schedule'); return }

  let logo = ''
  try { const a = await import('./assets'); logo = a.LOGO_SMALL_B64 || a.LOGO_B64 || '' } catch { /* text header */ }

  const printed = new Date().toLocaleDateString('en-GB', { day:'numeric', month:'long', year:'numeric' })

  const item = it => `
    <div class="it" style="border-left-color:${esc(it.accent)}">
      <div class="top">
        <span class="box ${it.state === 'done' || it.state === 'extra' ? 'on' : ''}">${it.state === 'done' || it.state === 'extra' ? '✓' : ''}</span>
        <span><b style="color:${esc(it.accent)}">${esc(it.houseShort)}</b> ${esc(it.channel)}</span>
      </div>
      ${STATE_LABEL[it.state] ? `<div class="st" style="color:${STATE_COLOR[it.state]}">${STATE_LABEL[it.state]}${it.results ? ` · ${esc(it.results)}` : ''}</div>` : ''}
      ${it.title ? `<div class="post">${it.thumb ? `<img src="${esc(it.thumb)}" alt="">` : ''}<span>${esc(it.title)}</span></div>` : ''}
      ${it.note ? `<div class="note">✎ ${esc(it.note)}</div>` : ''}
    </div>`

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Media schedule — ${esc(title)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0;}
body{font-family:-apple-system,Helvetica,sans-serif;color:#1a1714;padding:24px 28px;font-size:10px;line-height:1.35;
     -webkit-print-color-adjust:exact;print-color-adjust:exact;}
.header{display:flex;justify-content:space-between;align-items:flex-end;padding-bottom:10px;border-bottom:2px solid #1a1714;margin-bottom:12px;}
.doc{font-family:Georgia,serif;font-size:20px;}
.sub{font-size:10px;color:#6b6760;}
.lbl{font-size:8px;text-transform:uppercase;letter-spacing:.08em;color:#999;}
.themes{background:#fdfaf3;border:1px solid #e8e3db;border-radius:3px;padding:7px 10px;margin-bottom:10px;}
.themes div{font-size:11px;margin-top:2px;} .themes .t{font-family:Georgia,serif;font-size:13px;}
.grid{display:grid;grid-template-columns:repeat(7,1fr);border:1px solid #d9d3c9;border-radius:3px;overflow:hidden;}
.day{border-right:1px solid #e8e3db;min-height:330px;padding:5px;} .day:last-child{border-right:none;}
.dh{font-size:9px;text-transform:uppercase;letter-spacing:.06em;color:#6b6760;padding:2px 2px 5px;border-bottom:1px solid #e8e3db;margin-bottom:5px;}
.dh b{color:#1a1714;font-size:11px;letter-spacing:0;text-transform:none;}
.it{border-left:3px solid #999;background:#f6f3ee;border-radius:2px;padding:4px 5px;margin-bottom:4px;page-break-inside:avoid;}
.top{display:flex;gap:5px;align-items:center;font-size:10px;}
.box{width:10px;height:10px;border:1px solid #6b6760;border-radius:2px;flex-shrink:0;font-size:8px;line-height:9px;text-align:center;color:#fff;}
.box.on{background:#2f7d4f;border-color:#2f7d4f;}
.st{font-size:8.5px;margin-top:1px;}
.post{display:flex;gap:4px;align-items:center;margin-top:3px;font-size:9px;}
.post img{width:30px;height:30px;object-fit:cover;border-radius:2px;flex-shrink:0;}
.note{font-size:9px;margin-top:3px;background:#fff;border-radius:2px;padding:2px 4px;white-space:pre-wrap;}
.empty{color:#bbb;font-size:9px;padding:4px 2px;}
.foot{display:flex;justify-content:space-between;gap:16px;margin-top:10px;font-size:9px;color:#6b6760;}
.tot span{margin-right:14px;} .tot b{font-weight:600;}
.lines{margin-top:12px;} .lines div{border-bottom:1px solid #d9d3c9;height:18px;}
@media print{@page{size:A4 landscape;margin:10mm;}body{padding:0;}}
</style></head><body>
<div class="header">
  <div>${logo ? `<img src="${logo}" style="height:26px;object-fit:contain;display:block">` : '<div style="font-size:15px;letter-spacing:.04em">HOURGLASS GALLERY</div>'}</div>
  <div style="text-align:right">
    <div class="doc">Media schedule · ${esc(title)}</div>
    <div class="sub">${esc(scope)} · printed ${printed}</div>
  </div>
</div>

${themes.length ? `<div class="themes"><div class="lbl">This week's theme</div>${themes.map(t =>
  `<div>${t.who ? `<b>${esc(t.who)}:</b> ` : ''}<span class="t">${esc(t.theme)}</span>${t.brief ? ` — ${esc(t.brief)}` : ''}</div>`).join('')}</div>` : ''}

<div class="grid">
  ${days.map(d => `<div class="day"><div class="dh">${d.label}</div>${d.items.length ? d.items.map(item).join('') : '<div class="empty">Nothing scheduled</div>'}</div>`).join('')}
</div>

<div class="foot">
  <div class="tot">${totals.map(t => `<span><b style="color:${esc(t.accent)}">${esc(t.label)}</b> ${t.posts} post${t.posts !== 1 ? 's' : ''}${t.checks ? `, ${t.checks} check${t.checks !== 1 ? 's' : ''}` : ''}</span>`).join('')}</div>
  <div>☐ to do · <span style="color:#2f7d4f">✓</span> done</div>
</div>

<div class="lines"><div class="lbl">Notes</div><div></div><div></div></div>
</body></html>`

  w.document.open(); w.document.write(html); w.document.close()

  // Wait for thumbnails so they don't print as blank boxes.
  const deadline = Date.now() + 8000
  const ready = () => Array.from(w.document.images || []).every(i => i.complete) || Date.now() > deadline
  const go = () => ready() ? (w.focus(), w.print()) : setTimeout(go, 200)
  setTimeout(go, 300)
}
