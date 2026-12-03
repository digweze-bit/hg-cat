import { useMemo, useState } from 'react'
import { printMediaWeek } from '../lib/mediaWeekPrint'

// The posting rhythm: each rule says which house posts to which channel on
// which weekdays. Slots are worked out from the rules; a tick records what
// happened to a slot. A slot with no tick is simply not done yet.

export const SCHEDULE_CHANNELS = [
  { id:'instagram',  label:'Instagram',  short:'IG',     glyph:'◉', entry:{ kind:'social', channel:'instagram' } },
  { id:'tiktok',     label:'TikTok',     short:'TikTok', glyph:'♪', entry:{ kind:'social', channel:'tiktok' } },
  { id:'youtube',    label:'YouTube',    short:'YT',     glyph:'▶', entry:{ kind:'social', channel:'youtube' } },
  { id:'blog',       label:'Blog',       short:'Blog',   glyph:'✎', entry:{ kind:'social', channel:'blog' } },
  { id:'newsletter', label:'Newsletter', short:'News',   glyph:'✉', entry:{ kind:'newsletter', channel:null } },
  { id:'facebook',   label:'Facebook',   short:'FB',     glyph:'◐', entry:{ kind:'social', channel:'facebook' } },
  { id:'x',          label:'X',          short:'X',      glyph:'✕', entry:{ kind:'social', channel:'x' } },
  { id:'linkedin',   label:'LinkedIn',   short:'In',     glyph:'▣', entry:{ kind:'social', channel:'linkedin' } },
  { id:'whatsapp',   label:'WhatsApp',   short:'WA',     glyph:'◑', entry:{ kind:'social', channel:'whatsapp' } },
  { id:'wordpress',  label:'WordPress check', short:'WP check',    glyph:'☑', entry:null },
  { id:'artsy',      label:'Artsy check',     short:'Artsy check', glyph:'☑', entry:null },
]
export const schedChannelOf = id => SCHEDULE_CHANNELS.find(c => c.id === id) || { id, label:id, short:id, glyph:'◻', entry:null }

// What gets measured after a post goes out. The first field is the audience
// figure the report compares on; enquiries is the one that matters most.
const METRIC_SETS = {
  social:     [['reach','Reach / views'], ['likes','Likes'], ['comments','Comments'], ['shares','Shares'],
               ['saves','Saves'], ['enquiries','Enquiries']],
  newsletter: [['opens','Opens'], ['sent','Sent to'], ['clicks','Clicks'], ['enquiries','Enquiries']],
  blog:       [['views','Views'], ['enquiries','Enquiries']],
}
export function metricsFor(channel) {
  if (channel === 'newsletter') return METRIC_SETS.newsletter
  if (channel === 'blog') return METRIC_SETS.blog
  return schedChannelOf(channel).entry ? METRIC_SETS.social : null
}
const num = v => (v === '' || v == null || isNaN(Number(v))) ? 0 : Number(v)
const audienceOf = (channel, res) => res ? num(res[metricsFor(channel)?.[0]?.[0]]) : 0
const engagementOf = res => res ? num(res.likes) + num(res.comments) + num(res.shares) + num(res.saves) : 0
const fmtN = n => n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : n.toLocaleString()

const DAY_LABELS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']
const MONTHS = ['January','February','March','April','May','June',
                'July','August','September','October','November','December']

// ---- dates (all local, as YYYY-MM-DD) ---------------------------
const pad2 = n => String(n).padStart(2, '0')
export const toKey = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
export const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d) }
export const todayKey = () => toKey(new Date())
export const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return toKey(d) }
const isoDow = k => (fromKey(k).getDay() + 6) % 7 + 1        // 1 = Monday
export const weekStart = k => addDays(k, 1 - isoDow(k))
export const monthStart = k => k.slice(0, 8) + '01'
export const monthEnd = k => { const d = fromKey(monthStart(k)); return toKey(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
function fmtShort(k) { const d = fromKey(k); return `${DAY_LABELS[isoDow(k) - 1]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}` }
function fmtRange(a, b) {
  const A = fromKey(a), B = fromKey(b)
  return `${A.getDate()} ${MONTHS[A.getMonth()].slice(0, 3)} – ${B.getDate()} ${MONTHS[B.getMonth()].slice(0, 3)} ${B.getFullYear()}`
}
function daysBetween(a, b) {
  const out = []
  for (let k = a; k <= b; k = addDays(k, 1)) out.push(k)
  return out
}

export const ruleLive = (r, k) => r.starts_on <= k && (!r.ends_on || k <= r.ends_on)
export const ruleFalls = (r, k) => ruleLive(r, k) && (r.weekdays || []).includes(isoDow(k))
export const tickKey = (ruleId, k) => `${ruleId}|${k}`
const seriesKey = r => `${r.brand}|${r.channel}|${r.task}`

// Every slot the rules call for between two dates, scheduled or extra.
export function buildSlots(rules, tickMap, from, to) {
  const out = []
  const days = daysBetween(from, to)
  for (const r of rules) {
    for (const k of days) {
      const tick = tickMap.get(tickKey(r.id, k)) || null
      const scheduled = ruleFalls(r, k)
      if (scheduled || (tick && tick.state === 'done')) out.push({ rule:r, date:k, tick, scheduled })
    }
  }
  return out
}

// The entry that stands for a slot: the one linked to its tick, else one of
// the same house and channel released that day.
export function slotEntries(slot, entries) {
  const linkedId = slot.tick?.entry_id
  const linked = linkedId ? entries.filter(e => e.id === linkedId) : []
  const map = schedChannelOf(slot.rule.channel).entry
  if (!map) return linked
  const matched = entries.filter(e =>
    e.id !== linkedId && e.release_date === slot.date && e.brand === slot.rule.brand &&
    e.kind === map.kind && (map.kind === 'newsletter' || e.channel === map.channel))
  return [...linked, ...matched]
}

export function slotState(slot, today = todayKey()) {
  const s = slot.tick?.state
  if (s === 'done') return slot.scheduled ? 'done' : 'extra'
  if (s === 'skipped') return 'skipped'
  if (slot.date < today) return 'missed'
  if (slot.date === today) return 'due'
  return 'upcoming'
}

// Themes that apply to a week for a house: its own, then the all-houses one.
export function themesFor(themes, wk, brand) {
  return (themes || []).filter(t => t.week_start === wk && (brand === 'all' || t.brand === 'all' || t.brand === brand))
}

const STATE_STYLE = {
  done:     { color:'var(--green, #2f7d4f)', label:'Done' },
  extra:    { color:'var(--blue, #2c5d8a)',  label:'Extra' },
  skipped:  { color:'var(--muted)',          label:'Skipped' },
  missed:   { color:'var(--red, #b3261e)',   label:'Missed' },
  due:      { color:'var(--gold, #b8883a)',  label:'Due today' },
  upcoming: { color:'var(--muted)',          label:'Upcoming' },
}

// ===================================================================
// Schedule calendar
// ===================================================================
export function ScheduleView({
  rules, tickMap, entries, brands, brand, brandOf, themes,
  onTick, onAttachNew, onAttachExisting, onOpenEntry, onOpenSettings, onOpenThemes, onResults, Thumb,
}) {
  const [mode, setMode] = useState('week')           // 'week' | 'month'
  const [anchor, setAnchor] = useState(todayKey())
  const [open, setOpen] = useState(null)              // slot whose detail is open
  const [extraDay, setExtraDay] = useState(null)
  const today = todayKey()

  const scopedRules = useMemo(
    () => brand === 'all' ? rules : rules.filter(r => r.brand === brand),
    [rules, brand]
  )

  const [from, to] = mode === 'week'
    ? [weekStart(anchor), addDays(weekStart(anchor), 6)]
    : [weekStart(monthStart(anchor)), addDays(weekStart(monthEnd(anchor)), 6)]
  const days = daysBetween(from, to)

  const slots = useMemo(() => buildSlots(scopedRules, tickMap, from, to), [scopedRules, tickMap, from, to])
  const byDay = useMemo(() => {
    const m = new Map()
    for (const s of slots) {
      if (!m.has(s.date)) m.set(s.date, [])
      m.get(s.date).push(s)
    }
    const order = id => brands.findIndex(b => b.id === id)
    for (const list of m.values()) {
      list.sort((a, b) => order(a.rule.brand) - order(b.rule.brand) ||
        SCHEDULE_CHANNELS.findIndex(c => c.id === a.rule.channel) - SCHEDULE_CHANNELS.findIndex(c => c.id === b.rule.channel))
    }
    return m
  }, [slots, brands])

  // This week at a glance, whatever the calendar is showing.
  const glance = useMemo(() => {
    const ws = weekStart(today)
    const wk = buildSlots(scopedRules, tickMap, ws, addDays(ws, 6))
    const c = { scheduled:0, done:0, extra:0, missed:0, due:0, upcoming:0, skipped:0 }
    wk.forEach(s => {
      const st = slotState(s, today)
      if (s.scheduled) c.scheduled++
      c[st]++
    })
    return c
  }, [scopedRules, tickMap, today])

  function shift(n) {
    if (mode === 'week') setAnchor(a => addDays(a, 7 * n))
    else setAnchor(a => { const d = fromKey(monthStart(a)); d.setMonth(d.getMonth() + n); return toKey(d) })
  }

  const title = mode === 'week'
    ? fmtRange(from, to)
    : `${MONTHS[fromKey(anchor).getMonth()]} ${fromKey(anchor).getFullYear()}`
  const inMonth = k => mode === 'week' || k.slice(0, 7) === anchor.slice(0, 7)

  // The week on screen; in month view, this week if it falls in the month, else its first week.
  function printWeek() {
    const ws = mode === 'week' ? from
      : today.slice(0, 7) === anchor.slice(0, 7) ? weekStart(today) : weekStart(monthStart(anchor))
    const we = addDays(ws, 6)
    const wkSlots = buildSlots(scopedRules, tickMap, ws, we)
    const order = id => brands.findIndex(b => b.id === id)
    const chOrder = id => SCHEDULE_CHANNELS.findIndex(c => c.id === id)
    const days = daysBetween(ws, we).map(k => {
      const d = fromKey(k)
      const items = wkSlots.filter(s => s.date === k)
        .sort((a, b) => order(a.rule.brand) - order(b.rule.brand) || chOrder(a.rule.channel) - chOrder(b.rule.channel))
        .map(s => {
          const b = brandOf(s.rule.brand)
          const e = slotEntries(s, entries)[0]
          const a = e?.assets?.[0]
          const res = s.tick?.results
          return {
            houseShort: short(b), accent: b.accent, channel: schedChannelOf(s.rule.channel).label,
            state: slotState(s, today), title: e?.title || '',
            thumb: a ? (a.thumb_url || (a.media_type === 'image' ? a.url : '')) : '',
            note: s.tick?.note || '',
            results: res ? `${fmtN(audienceOf(s.rule.channel, res))} ${s.rule.channel === 'newsletter' ? 'opens' : 'reach'}${num(res.enquiries) ? `, ${res.enquiries} enq.` : ''}` : '',
          }
        })
      return { label: `${DAY_LABELS[(d.getDay() + 6) % 7]} <b>${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}</b>`, items }
    })
    const shown = brand === 'all' ? brands : brands.filter(b => b.id === brand)
    printMediaWeek({
      title: `Week of ${fmtRange(ws, we)}`,
      scope: brand === 'all' ? 'All three houses' : brandOf(brand).label,
      days,
      themes: themesFor(themes, ws, brand).map(t => ({
        who: t.brand === 'all' ? (brand === 'all' ? 'All houses' : '') : brandOf(t.brand).label,
        theme: t.theme, brief: t.brief || '',
      })),
      totals: shown.map(b => {
        const mine = wkSlots.filter(s => s.scheduled && s.rule.brand === b.id)
        return { label: b.label, accent: b.accent,
                 posts: mine.filter(s => s.rule.task === 'post').length,
                 checks: mine.filter(s => s.rule.task === 'check').length }
      }),
    })
  }
  const tbd = scopedRules.filter(r => !r.ends_on && !(r.weekdays || []).length)

  return (
    <div>
      {/* this week */}
      <div className="card" style={{ display:'flex', gap:22, flexWrap:'wrap', alignItems:'center',
                                     padding:'12px 16px', marginBottom:14 }}>
        <div style={{ fontSize:11, color:'var(--muted)', textTransform:'uppercase', letterSpacing:'.08em' }}>
          This week
        </div>
        <Stat n={`${glance.done}/${glance.scheduled}`} label="done" color={STATE_STYLE.done.color} />
        {glance.due > 0      && <Stat n={glance.due} label="due today" color={STATE_STYLE.due.color} />}
        {glance.missed > 0   && <Stat n={glance.missed} label="missed" color={STATE_STYLE.missed.color} />}
        {glance.extra > 0    && <Stat n={glance.extra} label="extra" color={STATE_STYLE.extra.color} />}
        {glance.upcoming > 0 && <Stat n={glance.upcoming} label="still to come" />}
        <div style={{ flex:1, minWidth:120, height:6, background:'var(--parchment)', borderRadius:6, overflow:'hidden' }}>
          <div style={{ height:'100%', borderRadius:6, background:STATE_STYLE.done.color,
                        width: `${glance.scheduled ? Math.min(100, 100 * glance.done / glance.scheduled) : 0}%` }} />
        </div>
      </div>

      {/* nav */}
      <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:14, flexWrap:'wrap' }}>
        <button className="btn btn-outline btn-sm" onClick={() => shift(-1)}>{'←'}</button>
        <div style={{ fontFamily:'var(--font-serif)', fontSize:'1.2rem', minWidth:210 }}>{title}</div>
        <button className="btn btn-outline btn-sm" onClick={() => shift(1)}>{'→'}</button>
        <button className="btn btn-ghost btn-sm" onClick={() => setAnchor(todayKey())}>Today</button>
        <div style={{ display:'flex', gap:4, marginLeft:8 }}>
          {['week', 'month'].map(m => (
            <button key={m} className={`btn btn-sm ${mode === m ? 'btn-primary' : 'btn-outline'}`}
              onClick={() => setMode(m)}>{m === 'week' ? 'Week' : 'Month'}</button>
          ))}
        </div>
        <button className="btn btn-outline btn-sm" style={{ marginLeft:'auto' }} onClick={printWeek}
          title="Print this week, or save it as a PDF to send">
          {'⎙'} Print week
        </button>
        <button className="btn btn-outline btn-sm" onClick={onOpenThemes}>
          {'◇'} Weekly themes
        </button>
        <button className="btn btn-outline btn-sm" onClick={onOpenSettings}>
          {'⚙'} Schedule settings
        </button>
      </div>

      {/* the week's theme(s) */}
      {(() => {
        const weeks = daysBetween(from, to).filter((_, i) => i % 7 === 0)
        const rows = weeks.map(wk => ({ wk, list: themesFor(themes, wk, brand) }))
        const any = rows.some(r => r.list.length)
        return (
          <div className="card" style={{ padding:'10px 14px', marginBottom:12, background:'#fdfaf3',
                                         borderColor:'var(--line)' }}>
            {!any && (
              <div style={{ fontSize:12, color:'var(--muted)', display:'flex', gap:10, alignItems:'center' }}>
                No theme set for {mode === 'week' ? 'this week' : 'these weeks'}.
                <button className="btn btn-ghost btn-sm" onClick={onOpenThemes}>Set one</button>
              </div>
            )}
            {any && rows.map(({ wk, list }) => (
              <div key={wk} style={{ display:'flex', gap:10, alignItems:'baseline', flexWrap:'wrap',
                                     fontSize:13, padding:'2px 0' }}>
                <span style={{ fontSize:10, color:'var(--muted)', textTransform:'uppercase', letterSpacing:'.08em',
                               width:mode === 'week' ? 'auto' : 86, flexShrink:0 }}>
                  {mode === 'week' ? 'Theme' : `Wk of ${fromKey(wk).getDate()} ${MONTHS[fromKey(wk).getMonth()].slice(0, 3)}`}
                </span>
                {list.length === 0 && <span style={{ fontSize:12, color:'var(--muted)' }}>{'—'}</span>}
                {list.map(t => (
                  <span key={t.id} title={t.brief || ''}>
                    {t.brand !== 'all' && <b style={{ color:brandOf(t.brand).accent, fontWeight:600 }}>{short(brandOf(t.brand))}: </b>}
                    <span style={{ fontFamily:'var(--font-serif)' }}>{t.theme}</span>
                    {t.brief && mode === 'week' && <span style={{ fontSize:12, color:'var(--muted)' }}> {'—'} {t.brief}</span>}
                  </span>
                ))}
              </div>
            ))}
          </div>
        )
      })()}

      <div className="table-wrap">
        <div className="card" style={{ padding:0, overflow:'hidden', minWidth: mode === 'week' ? 900 : 760 }}>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(7, 1fr)', borderBottom:'1px solid var(--line)' }}>
            {DAY_LABELS.map(d => (
              <div key={d} style={{ padding:'8px 10px', fontSize:10, color:'var(--muted)',
                                    textTransform:'uppercase', letterSpacing:'.08em' }}>{d}</div>
            ))}
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(7, 1fr)' }}>
            {days.map(k => {
              const list = byDay.get(k) || []
              const isToday = k === today
              const dim = !inMonth(k)
              return (
                <div key={k} style={{ minHeight: mode === 'week' ? 260 : 120, padding:6,
                                      borderRight:'1px solid var(--line-soft)', borderBottom:'1px solid var(--line-soft)',
                                      background: isToday ? '#fdfaf3' : dim ? 'var(--parchment)' : 'var(--white)',
                                      opacity: dim ? .55 : 1 }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:5 }}>
                    <span style={{ fontSize:11, color: isToday ? 'var(--gold)' : 'var(--muted)',
                                   fontWeight: isToday ? 700 : 400 }}>
                      {fromKey(k).getDate()}{mode === 'week' ? ` ${MONTHS[fromKey(k).getMonth()].slice(0, 3)}` : ''}
                    </span>
                    <button title="Log something done that was not on the schedule"
                      onClick={() => setExtraDay(k)}
                      style={{ border:'none', background:'none', color:'var(--muted)', cursor:'pointer',
                               fontSize:13, padding:'0 3px' }}>+</button>
                  </div>
                  {list.map(s => (
                    <SlotChip key={tickKey(s.rule.id, s.date)} slot={s} compact={mode === 'month'}
                      entries={slotEntries(s, entries)} brandOf={brandOf} showBrand={brand === 'all'}
                      today={today} Thumb={Thumb}
                      onToggle={() => onTick(s, s.tick?.state === 'done' ? null : 'done')}
                      onNote={n => onTick(s, s.tick?.state || 'planned', n)}
                      onOpen={() => setOpen(s)} />
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <div style={{ display:'flex', gap:14, flexWrap:'wrap', marginTop:10, fontSize:11, color:'var(--muted)' }}>
        {['done', 'due', 'missed', 'skipped', 'extra'].map(s => (
          <span key={s}><span style={{ display:'inline-block', width:8, height:8, borderRadius:8, marginRight:5,
                                       background: STATE_STYLE[s].color }} />{STATE_STYLE[s].label}</span>
        ))}
        {tbd.length > 0 && (
          <span style={{ marginLeft:'auto' }}>
            No days set yet: {tbd.map(r => `${brandOf(r.brand).label} ${schedChannelOf(r.channel).label}`).join(', ')}
          </span>
        )}
      </div>

      {open && (
        <SlotDetail slot={slotFresh(open, tickMap)} entries={entries} brandOf={brandOf} today={today}
          themes={themesFor(themes, weekStart(open.date), open.rule.brand)}
          onResults={res => onResults(slotFresh(open, tickMap), res)}
          Thumb={Thumb} onClose={() => setOpen(null)}
          onTick={state => onTick(slotFresh(open, tickMap), state)}
          onAttachNew={() => { setOpen(null); onAttachNew(open) }}
          onAttachExisting={e => onAttachExisting(open, e)}
          onOpenEntry={e => { setOpen(null); onOpenEntry(e) }}
          onNote={note => onTick(slotFresh(open, tickMap), slotFresh(open, tickMap).tick?.state || 'planned', note)} />
      )}

      {extraDay && (
        <ExtraPicker day={extraDay} rules={scopedRules.filter(r => ruleLive(r, extraDay) || !r.ends_on)}
          tickMap={tickMap} brandOf={brandOf}
          onPick={r => { onTick({ rule:r, date:extraDay, tick:tickMap.get(tickKey(r.id, extraDay)) || null,
                                  scheduled: ruleFalls(r, extraDay) }, 'done'); setExtraDay(null) }}
          onClose={() => setExtraDay(null)} />
      )}
    </div>
  )
}

const slotFresh = (s, tickMap) => ({ ...s, tick: tickMap.get(tickKey(s.rule.id, s.date)) || null })

function Stat({ n, label, color }) {
  return (
    <div style={{ display:'flex', alignItems:'baseline', gap:5 }}>
      <span style={{ fontSize:18, fontFamily:'var(--font-serif)', color: color || 'var(--ink)' }}>{n}</span>
      <span style={{ fontSize:11, color:'var(--muted)' }}>{label}</span>
    </div>
  )
}

function SlotChip({ slot, entries, brandOf, showBrand, today, compact, Thumb, onToggle, onOpen, onNote }) {
  const b = brandOf(slot.rule.brand)
  const ch = schedChannelOf(slot.rule.channel)
  const st = slotState(slot, today)
  const done = st === 'done' || st === 'extra'
  const first = entries[0]
  const note = slot.tick?.note || ''
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(note)
  const [saving, setSaving] = useState(false)

  function startEdit(e) { e.stopPropagation(); setDraft(note); setEditing(true) }
  async function commit() {
    if (saving) return
    const next = draft.trim()
    if (next === note) { setEditing(false); return }
    setSaving(true)
    try { await onNote(next) } finally { setSaving(false); setEditing(false) }
  }
  const quick = text => setDraft(d => d.trim() ? `${d.trim()} · ${text}` : text)

  return (
    <div style={{ display:'flex', gap:6, alignItems:'flex-start', marginBottom:4, padding:'4px 5px',
                  borderRadius:3, background: done ? '#f1f7f2' : 'var(--parchment)',
                  borderLeft:`3px solid ${b.accent}`,
                  outline: st === 'missed' ? `1px solid ${STATE_STYLE.missed.color}` : 'none',
                  opacity: st === 'skipped' ? .55 : 1 }}>
      <input type="checkbox" checked={done} onChange={onToggle}
        title={done ? 'Mark not done' : 'Mark done'}
        style={{ marginTop:2, cursor:'pointer', accentColor: STATE_STYLE.done.color, flexShrink:0 }} />
      <div onClick={onOpen} style={{ flex:1, minWidth:0, cursor:'pointer' }}>
        <div style={{ fontSize:11, lineHeight:1.3, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis',
                      textDecoration: st === 'skipped' ? 'line-through' : 'none' }}>
          <span style={{ opacity:.6, marginRight:4 }}>{ch.glyph}</span>
          {showBrand || !compact ? <b style={{ color:b.accent, fontWeight:600 }}>{short(b)} </b> : null}
          {compact ? ch.short : ch.label}
          {st === 'extra' && <span style={{ color:STATE_STYLE.extra.color }}> · extra</span>}
        </div>
        {!compact && (
          <div style={{ fontSize:10, color: STATE_STYLE[st].color, marginTop:1 }}>
            {STATE_STYLE[st].label}
            {slot.tick?.results ? ` · ${fmtN(audienceOf(slot.rule.channel, slot.tick.results))} ${slot.rule.channel === 'newsletter' ? 'opens' : 'reach'}${num(slot.tick.results.enquiries) ? `, ${slot.tick.results.enquiries} enq.` : ''}` : ''}
          </div>
        )}

        {/* note, written straight into the box */}
        {!compact && !editing && note && (
          <div onClick={startEdit} title="Edit note"
            style={{ fontSize:10, lineHeight:1.35, color:'var(--ink)', marginTop:3, padding:'3px 5px',
                     background:'rgba(255,255,255,.7)', borderRadius:2, whiteSpace:'pre-wrap', cursor:'text' }}>
            {'✎'} {note}
          </div>
        )}
        {!compact && !editing && !note && (
          <button onClick={startEdit}
            style={{ border:'none', background:'none', padding:0, marginTop:2, fontSize:10, cursor:'pointer',
                     color:'var(--muted)', fontFamily:'inherit' }}>
            {'✎'} add note
          </button>
        )}
        {!compact && editing && (
          <div onClick={e => e.stopPropagation()} style={{ marginTop:3, cursor:'default' }}>
            <textarea autoFocus rows={2} value={draft} disabled={saving}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit() }
                if (e.key === 'Escape') { setEditing(false); setDraft(note) }
              }}
              placeholder="e.g. went out a day early"
              style={{ width:'100%', fontSize:11, padding:'4px 5px', border:'1px solid var(--line)', borderRadius:2,
                       fontFamily:'inherit', resize:'vertical', boxSizing:'border-box' }} />
            <div style={{ display:'flex', gap:4, flexWrap:'wrap', alignItems:'center', marginTop:2 }}>
              {['Done early', 'Done late', 'Rescheduled'].map(q => (
                <button key={q} onMouseDown={e => e.preventDefault()} onClick={() => quick(q)}
                  style={{ fontSize:9, padding:'1px 5px', borderRadius:2, border:'1px solid var(--line)',
                           background:'var(--white)', color:'var(--muted)', cursor:'pointer', fontFamily:'inherit' }}>
                  {q}
                </button>
              ))}
              <button onClick={commit} disabled={saving}
                style={{ marginLeft:'auto', fontSize:10, padding:'1px 7px', borderRadius:2, border:'none',
                         background:'var(--ink)', color:'#fff', cursor:'pointer', fontFamily:'inherit' }}>
                {saving ? '…' : 'Save'}
              </button>
            </div>
          </div>
        )}
        {compact && note && (
          <span title={note} style={{ fontSize:9, color:'var(--muted)', marginRight:4 }}>{'✎'} note</span>
        )}
        {!compact && first && (
          <div style={{ display:'flex', gap:5, alignItems:'center', marginTop:4 }}>
            <Thumb entry={first} size={44} />
            <div style={{ fontSize:10, lineHeight:1.3, color:'var(--ink)', overflow:'hidden',
                          display:'-webkit-box', WebkitLineClamp:3, WebkitBoxOrient:'vertical' }}>
              {first.title}{entries.length > 1 ? ` (+${entries.length - 1})` : ''}
            </div>
          </div>
        )}
        {compact && first && <span style={{ fontSize:9, color:'var(--muted)' }}>{'▣'} ready</span>}
      </div>
    </div>
  )
}

const short = b => ({ hourglass:'HG', picturebox:'PB', adire:'YA' }[b.id] || b.label)

function SlotDetail({ slot, entries, brandOf, today, themes, Thumb, onClose, onTick, onAttachNew, onAttachExisting, onOpenEntry, onNote, onResults }) {
  const b = brandOf(slot.rule.brand)
  const ch = schedChannelOf(slot.rule.channel)
  const st = slotState(slot, today)
  const mine = slotEntries(slot, entries)
  const [note, setNote] = useState(slot.tick?.note || '')
  const map = ch.entry
  // Stored work for this house and channel that has no date yet, ready to drop in.
  const held = map ? entries.filter(e => !e.release_date && e.brand === slot.rule.brand &&
    e.kind === map.kind && (map.kind === 'newsletter' || e.channel === map.channel) && e.status !== 'published') : []

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth:560 }}>
        <div className="modal-header">
          <div>
            <div className="modal-title">{b.label} {'·'} {ch.label}</div>
            <div style={{ fontSize:11, color:'var(--muted)', marginTop:2 }}>
              {fmtShort(slot.date)} {'·'} <span style={{ color:STATE_STYLE[st].color }}>{STATE_STYLE[st].label}</span>
              {slot.tick?.done_at && slot.tick.state === 'done' && (
                <> {'·'} ticked {new Date(slot.tick.done_at).toLocaleDateString('en-GB', { day:'numeric', month:'short' })}
                  {slot.tick.done_by_email ? ` by ${slot.tick.done_by_email.split('@')[0]}` : ''}</>
              )}
            </div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>{'✕'}</button>
        </div>
        <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:14 }}>
          {slot.rule.notes && <div style={{ fontSize:12, color:'var(--muted)' }}>{slot.rule.notes}</div>}
          {themes.length > 0 && (
            <div style={{ fontSize:12, background:'#fdfaf3', border:'1px solid var(--line-soft)', borderRadius:3,
                          padding:'8px 10px' }}>
              <span style={{ fontSize:10, color:'var(--muted)', textTransform:'uppercase', letterSpacing:'.08em' }}>
                This week's theme
              </span>
              {themes.map(t => (
                <div key={t.id} style={{ marginTop:3 }}>
                  <span style={{ fontFamily:'var(--font-serif)', fontSize:14 }}>{t.theme}</span>
                  {t.brief && <span style={{ color:'var(--muted)' }}> {'—'} {t.brief}</span>}
                </div>
              ))}
            </div>
          )}

          <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
            <button className={`btn btn-sm ${slot.tick?.state === 'done' ? 'btn-primary' : 'btn-outline'}`}
              onClick={() => onTick(slot.tick?.state === 'done' ? null : 'done')}>
              {'✓'} {slot.tick?.state === 'done' ? 'Done' : 'Mark done'}
            </button>
            {slot.scheduled && (
              <button className={`btn btn-sm ${slot.tick?.state === 'skipped' ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => onTick(slot.tick?.state === 'skipped' ? null : 'skipped')}
                title="Deliberately not done - holiday, closure. Does not count against the schedule.">
                Skip this one
              </button>
            )}
          </div>

          <div className="form-group">
            <label className="form-label">Note</label>
            <div style={{ display:'flex', gap:6 }}>
              <input className="form-input" value={note} onChange={e => setNote(e.target.value)}
                placeholder={ch.entry ? 'e.g. posted the Onobrakpeya reel' : 'e.g. 3 works added, 2 marked sold'} />
              <button className="btn btn-outline btn-sm" disabled={note === (slot.tick?.note || '')}
                onClick={() => onNote(note)}>Save</button>
            </div>
          </div>

          {slot.tick?.state === 'done' && metricsFor(slot.rule.channel) && (
            <ResultsForm channel={slot.rule.channel} value={slot.tick.results} at={slot.tick.results_at}
              onSave={onResults} />
          )}

          {map && (
            <div>
              <div className="form-label" style={{ marginBottom:6 }}>Content for this slot</div>
              {mine.length === 0 && (
                <div style={{ fontSize:12, color:'var(--muted)', marginBottom:8 }}>
                  Nothing stored for this day yet.
                </div>
              )}
              {mine.map(e => (
                <div key={e.id} onClick={() => onOpenEntry(e)}
                  style={{ display:'flex', gap:10, alignItems:'center', padding:6, marginBottom:6, cursor:'pointer',
                           border:'1px solid var(--line-soft)', borderRadius:3 }}>
                  <Thumb entry={e} size={56} />
                  <div style={{ fontSize:12 }}>
                    <div style={{ fontWeight:500 }}>{e.title}</div>
                    <div style={{ fontSize:11, color:'var(--muted)' }}>{e.status}</div>
                  </div>
                </div>
              ))}
              <div style={{ display:'flex', gap:6, flexWrap:'wrap', alignItems:'center' }}>
                <button className="btn btn-outline btn-sm" onClick={onAttachNew}>+ Upload for this day</button>
                {held.length > 0 && (
                  <select className="form-select" style={{ width:240, fontSize:12 }} value=""
                    onChange={ev => { const e = held.find(x => x.id === ev.target.value); if (e) onAttachExisting(e) }}>
                    <option value="">Use something held for later{'…'}</option>
                    {held.map(e => <option key={e.id} value={e.id}>{e.title}</option>)}
                  </select>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function ResultsForm({ channel, value, at, onSave, compact }) {
  const fields = metricsFor(channel) || []
  const [vals, setVals] = useState(() => Object.fromEntries(fields.map(([k]) => [k, value?.[k] ?? ''])))
  const [saving, setSaving] = useState(false)
  const dirty = fields.some(([k]) => String(vals[k] ?? '') !== String(value?.[k] ?? ''))
  async function save() {
    setSaving(true)
    const out = {}
    for (const [k] of fields) if (vals[k] !== '' && vals[k] != null) out[k] = Math.max(0, Math.round(Number(vals[k]) || 0))
    try { await onSave(Object.keys(out).length ? out : null) } finally { setSaving(false) }
  }
  return (
    <div>
      {!compact && (
        <div className="form-label" style={{ marginBottom:6 }}>
          Results {at && <span style={{ fontWeight:400, color:'var(--muted)', textTransform:'none', letterSpacing:0 }}>
            {'·'} logged {new Date(at).toLocaleDateString('en-GB', { day:'numeric', month:'short' })}</span>}
        </div>
      )}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(92px, 1fr))', gap:6 }}>
        {fields.map(([k, label]) => (
          <label key={k} style={{ fontSize:10, color: k === 'enquiries' ? 'var(--gold)' : 'var(--muted)' }}>
            {label}
            <input type="number" min={0} className="form-input" style={{ padding:'5px 7px', fontSize:13 }}
              value={vals[k]} onChange={e => setVals(v => ({ ...v, [k]: e.target.value }))} />
          </label>
        ))}
      </div>
      <div style={{ display:'flex', gap:8, alignItems:'center', marginTop:6 }}>
        <button className="btn btn-outline btn-sm" disabled={!dirty || saving} onClick={save}>
          {saving ? 'Saving…' : 'Save results'}
        </button>
        {!compact && <span style={{ fontSize:10, color:'var(--muted)' }}>Best logged 3{'–'}7 days after posting, from the app's insights.</span>}
      </div>
    </div>
  )
}

function ExtraPicker({ day, rules, tickMap, brandOf, onPick, onClose }) {
  const options = rules.filter(r => {
    const t = tickMap.get(tickKey(r.id, day))
    return !(t && t.state === 'done')
  })
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth:420 }}>
        <div className="modal-header">
          <div>
            <div className="modal-title">Log as done {'·'} {fmtShort(day)}</div>
            <div style={{ fontSize:11, color:'var(--muted)', marginTop:2 }}>
              Anything not on the schedule for this day counts as an extra.
            </div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>{'✕'}</button>
        </div>
        <div className="modal-body" style={{ padding:0 }}>
          {options.length === 0 && <div style={{ padding:16, fontSize:12, color:'var(--muted)' }}>Everything for this day is ticked.</div>}
          {options.map(r => {
            const b = brandOf(r.brand)
            return (
              <div key={r.id} onClick={() => onPick(r)}
                style={{ padding:'10px 16px', borderBottom:'1px solid var(--line-soft)', cursor:'pointer', fontSize:13,
                         borderLeft:`3px solid ${b.accent}` }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--parchment)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                {b.label} {'·'} {schedChannelOf(r.channel).label}
                {ruleFalls(r, day) && <span style={{ fontSize:11, color:'var(--muted)' }}> (on the schedule)</span>}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// ===================================================================
// Report
// ===================================================================
const PERIODS = [
  { id:'this-week',  label:'This week' },
  { id:'last-week',  label:'Last week' },
  { id:'this-month', label:'This month' },
  { id:'last-month', label:'Last month' },
  { id:'quarter',    label:'Last 3 months' },
  { id:'custom',     label:'Custom' },
]
function periodRange(id, custom) {
  const t = todayKey()
  switch (id) {
    case 'this-week':  return [weekStart(t), addDays(weekStart(t), 6)]
    case 'last-week':  return [addDays(weekStart(t), -7), addDays(weekStart(t), -1)]
    case 'this-month': return [monthStart(t), monthEnd(t)]
    case 'last-month': { const p = addDays(monthStart(t), -1); return [monthStart(p), monthEnd(p)] }
    case 'quarter':    { const d = fromKey(monthStart(t)); d.setMonth(d.getMonth() - 2); return [toKey(d), monthEnd(t)] }
    default:           return [custom.from, custom.to]
  }
}

export function ScheduleReport({ rules, tickMap, brands, brand, brandOf, onTick, themes, entries, onResults }) {
  const [period, setPeriod] = useState('this-week')
  const [custom, setCustom] = useState({ from: monthStart(todayKey()), to: todayKey() })
  const [from, to] = periodRange(period, custom)
  const today = todayKey()

  const scopedRules = brand === 'all' ? rules : rules.filter(r => r.brand === brand)
  const slots = useMemo(() => (from && to && from <= to) ? buildSlots(scopedRules, tickMap, from, to) : [],
    [scopedRules, tickMap, from, to])

  const { rows, totals, gaps } = useMemo(() => {
    const bySeries = new Map()
    const blank = () => ({ scheduled:0, done:0, late:0, skipped:0, missed:0, due:0, upcoming:0, extra:0 })
    const totals = blank()
    const gaps = []
    for (const s of slots) {
      const key = seriesKey(s.rule)
      if (!bySeries.has(key)) bySeries.set(key, { rule:s.rule, ...blank() })
      const row = bySeries.get(key)
      const st = slotState(s, today)
      for (const t of [row, totals]) {
        if (s.scheduled) t.scheduled++
        t[st]++
        if (st === 'done' && s.tick?.done_at && toKey(new Date(s.tick.done_at)) > s.date) t.late++
      }
      if (st === 'missed') gaps.push(s)
    }
    const order = id => brands.findIndex(b => b.id === id)
    const rows = [...bySeries.values()].sort((a, b) =>
      order(a.rule.brand) - order(b.rule.brand) ||
      SCHEDULE_CHANNELS.findIndex(c => c.id === a.rule.channel) - SCHEDULE_CHANNELS.findIndex(c => c.id === b.rule.channel))
    gaps.sort((a, b) => a.date.localeCompare(b.date))
    return { rows, totals, gaps }
  }, [slots, today, brands])

  // Due counts as owed only once the day is out; upcoming is not owed yet.
  const owed = r => r.scheduled - r.skipped - r.upcoming - r.due
  const pct = r => owed(r) > 0 ? Math.round(100 * r.done / owed(r)) : null
  function verdict(r) {
    if (owed(r) <= 0 && !r.extra) return { text:'Not due yet', color:'var(--muted)' }
    if (r.missed > 0) return { text:`Behind by ${r.missed}`, color:STATE_STYLE.missed.color }
    if (r.extra > 0) return { text:`Exceeded by ${r.extra}`, color:STATE_STYLE.extra.color }
    return { text:'Met', color:STATE_STYLE.done.color }
  }
  const tv = verdict(totals)

  return (
    <div>
      <div style={{ display:'flex', gap:6, flexWrap:'wrap', alignItems:'center', marginBottom:14 }}>
        {PERIODS.map(p => (
          <button key={p.id} className={`btn btn-sm ${period === p.id ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => setPeriod(p.id)}>{p.label}</button>
        ))}
        {period === 'custom' && (
          <>
            <input type="date" className="form-input" style={{ width:150 }} value={custom.from}
              onChange={e => setCustom(c => ({ ...c, from:e.target.value }))} />
            <span style={{ color:'var(--muted)' }}>to</span>
            <input type="date" className="form-input" style={{ width:150 }} value={custom.to}
              onChange={e => setCustom(c => ({ ...c, to:e.target.value }))} />
          </>
        )}
        <button className="btn btn-ghost btn-sm" style={{ marginLeft:'auto' }} onClick={() => window.print()}>Print</button>
      </div>

      {from && to && (
        <div style={{ fontSize:12, color:'var(--muted)', marginBottom:10 }}>
          {fmtRange(from, to)}{to >= today ? ' · counted up to today; later slots are shown as still to come' : ''}
        </div>
      )}

      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(140px, 1fr))', gap:10, marginBottom:18 }}>
        <Box n={tv.text} label="Overall" color={tv.color} big />
        <Box n={pct(totals) === null ? '—' : `${pct(totals)}%`} label="Of what was owed, done" />
        <Box n={totals.done} label={`Done on schedule${totals.late ? ` (${totals.late} late)` : ''}`} color={STATE_STYLE.done.color} />
        <Box n={totals.missed} label="Missed" color={totals.missed ? STATE_STYLE.missed.color : undefined} />
        <Box n={totals.extra} label="Extras" color={totals.extra ? STATE_STYLE.extra.color : undefined} />
        <Box n={totals.skipped} label="Skipped" />
        {(totals.due + totals.upcoming) > 0 && <Box n={totals.due + totals.upcoming} label="Still to come" />}
      </div>

      <div className="table-wrap">
        <table className="table" style={{ width:'100%' }}>
          <thead>
            <tr>
              <th>House</th><th>Channel</th><th style={{ textAlign:'right' }}>Scheduled</th>
              <th style={{ textAlign:'right' }}>Done</th><th style={{ textAlign:'right' }}>Missed</th>
              <th style={{ textAlign:'right' }}>Skipped</th><th style={{ textAlign:'right' }}>Extra</th>
              <th style={{ textAlign:'right' }}>Hit</th><th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={9} style={{ color:'var(--muted)', textAlign:'center', padding:20 }}>Nothing scheduled in this period.</td></tr>
            )}
            {rows.map(r => {
              const b = brandOf(r.rule.brand)
              const v = verdict(r)
              return (
                <tr key={seriesKey(r.rule)}>
                  <td><span style={{ color:b.accent, fontWeight:600 }}>{b.label}</span></td>
                  <td>{schedChannelOf(r.rule.channel).label}</td>
                  <td style={{ textAlign:'right' }}>{r.scheduled}</td>
                  <td style={{ textAlign:'right' }}>{r.done}{r.late ? <span style={{ fontSize:10, color:'var(--muted)' }}> ({r.late} late)</span> : ''}</td>
                  <td style={{ textAlign:'right', color: r.missed ? STATE_STYLE.missed.color : undefined }}>{r.missed}</td>
                  <td style={{ textAlign:'right' }}>{r.skipped}</td>
                  <td style={{ textAlign:'right', color: r.extra ? STATE_STYLE.extra.color : undefined }}>{r.extra}</td>
                  <td style={{ textAlign:'right' }}>{pct(r) === null ? '—' : `${pct(r)}%`}</td>
                  <td style={{ color:v.color, fontSize:12 }}>{v.text}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div style={{ marginTop:22 }}>
        <div style={{ fontSize:13, fontWeight:600, marginBottom:4 }}>Gaps {'—'} slots that passed without being done</div>
        {gaps.length === 0
          ? <div style={{ fontSize:12, color:'var(--muted)' }}>None in this period.</div>
          : (
            <div className="card" style={{ padding:0 }}>
              {gaps.map(s => {
                const b = brandOf(s.rule.brand)
                return (
                  <div key={tickKey(s.rule.id, s.date)} style={{ display:'flex', alignItems:'center', gap:12, padding:'8px 14px',
                                                                  borderBottom:'1px solid var(--line-soft)', borderLeft:`3px solid ${b.accent}` }}>
                    <div style={{ width:110, fontSize:12 }}>{fmtShort(s.date)}</div>
                    <div style={{ flex:1, fontSize:13 }}>{b.label} {'·'} {schedChannelOf(s.rule.channel).label}</div>
                    <button className="btn btn-ghost btn-sm" onClick={() => onTick(s, 'done')}>Done late</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => onTick(s, 'skipped')}>Skip</button>
                  </div>
                )
              })}
            </div>
          )}
      </div>

      <ResultsSection slots={slots} today={today} brands={brands} brandOf={brandOf} themes={themes}
        entries={entries} brand={brand} onResults={onResults} />
    </div>
  )
}

function ResultsSection({ slots, today, brands, brandOf, themes, entries, brand, onResults }) {
  const [logging, setLogging] = useState(null)
  const data = useMemo(() => {
    const posted = slots.filter(s => s.tick?.state === 'done' && metricsFor(s.rule.channel))
    const logged = posted.filter(s => s.tick.results)
    const settle = addDays(today, -3)
    const awaiting = posted.filter(s => !s.tick.results && s.date <= settle).sort((a, b) => a.date.localeCompare(b.date))

    const series = new Map()
    for (const s of logged) {
      const k = seriesKey(s.rule)
      if (!series.has(k)) series.set(k, { rule:s.rule, posts:0, audience:0, engagement:0, enquiries:0, best:null })
      const r = series.get(k)
      const a = audienceOf(s.rule.channel, s.tick.results)
      r.posts++; r.audience += a; r.engagement += engagementOf(s.tick.results); r.enquiries += num(s.tick.results.enquiries)
      if (!r.best || a > r.best.a) r.best = { a, s }
    }
    const order = id => brands.findIndex(b => b.id === id)
    const seriesRows = [...series.values()].sort((a, b) => order(a.rule.brand) - order(b.rule.brand) ||
      SCHEDULE_CHANNELS.findIndex(c => c.id === a.rule.channel) - SCHEDULE_CHANNELS.findIndex(c => c.id === b.rule.channel))

    const weeks = new Map()
    for (const s of logged) {
      const wk = weekStart(s.date)
      if (!weeks.has(wk)) weeks.set(wk, { wk, posts:0, audience:0, enquiries:0 })
      const w = weeks.get(wk)
      w.posts++; w.audience += audienceOf(s.rule.channel, s.tick.results); w.enquiries += num(s.tick.results.enquiries)
    }
    const weekRows = [...weeks.values()].sort((a, b) => a.wk.localeCompare(b.wk))

    const top = [...logged].sort((a, b) =>
      num(b.tick.results.enquiries) - num(a.tick.results.enquiries) ||
      audienceOf(b.rule.channel, b.tick.results) - audienceOf(a.rule.channel, a.tick.results)).slice(0, 5)

    const tot = { posted: posted.length, logged: logged.length,
      audience: logged.reduce((n, s) => n + audienceOf(s.rule.channel, s.tick.results), 0),
      enquiries: logged.reduce((n, s) => n + num(s.tick.results.enquiries), 0) }
    return { awaiting, seriesRows, weekRows, top, tot }
  }, [slots, today, brands])

  const titleOf = s => entries.find(e => e.id === s.tick?.entry_id)?.title
  const label = s => `${brandOf(s.rule.brand).label} · ${schedChannelOf(s.rule.channel).label}`

  return (
    <div style={{ marginTop:30, paddingTop:18, borderTop:'1px solid var(--line)' }}>
      <div style={{ fontFamily:'var(--font-serif)', fontSize:'1.15rem', marginBottom:4 }}>Results</div>
      <div style={{ fontSize:12, color:'var(--muted)', marginBottom:12 }}>
        {data.tot.logged} of {data.tot.posted} posts in this period have results logged
        {data.tot.logged > 0 && <> {'·'} {fmtN(data.tot.audience)} reached {'·'} <b style={{ color:'var(--gold)' }}>{data.tot.enquiries} enquiries</b></>}
      </div>

      {data.awaiting.length > 0 && (
        <div style={{ marginBottom:20 }}>
          <div style={{ fontSize:13, fontWeight:600, marginBottom:6 }}>
            Waiting for results <span style={{ fontWeight:400, color:'var(--muted)', fontSize:12 }}>{'—'} out 3+ days, nothing logged</span>
          </div>
          <div className="card" style={{ padding:0 }}>
            {data.awaiting.map(s => {
              const k = tickKey(s.rule.id, s.date)
              return (
                <div key={k} style={{ padding:'8px 14px', borderBottom:'1px solid var(--line-soft)',
                                      borderLeft:`3px solid ${brandOf(s.rule.brand).accent}` }}>
                  <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                    <div style={{ width:110, fontSize:12 }}>{fmtShort(s.date)}</div>
                    <div style={{ flex:1, fontSize:13 }}>{label(s)}
                      {titleOf(s) && <span style={{ color:'var(--muted)' }}> {'—'} {titleOf(s)}</span>}</div>
                    <button className="btn btn-ghost btn-sm" onClick={() => setLogging(logging === k ? null : k)}>
                      {logging === k ? 'Close' : 'Log results'}
                    </button>
                  </div>
                  {logging === k && (
                    <div style={{ padding:'8px 0 4px' }}>
                      <ResultsForm compact channel={s.rule.channel} value={s.tick.results}
                        onSave={async res => { await onResults(s, res); setLogging(null) }} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {data.seriesRows.length > 0 && (
        <div className="table-wrap" style={{ marginBottom:20 }}>
          <table>
            <thead>
              <tr>
                <th>House</th><th>Channel</th><th style={{ textAlign:'right' }}>Posts logged</th>
                <th style={{ textAlign:'right' }}>Total reach</th><th style={{ textAlign:'right' }}>Avg per post</th>
                <th style={{ textAlign:'right' }}>Engagement</th><th style={{ textAlign:'right' }}>Enquiries</th><th>Best post</th>
              </tr>
            </thead>
            <tbody>
              {data.seriesRows.map(r => {
                const b = brandOf(r.rule.brand)
                const social = metricsFor(r.rule.channel) === METRIC_SETS.social
                return (
                  <tr key={seriesKey(r.rule)}>
                    <td><span style={{ color:b.accent, fontWeight:600 }}>{b.label}</span></td>
                    <td>{schedChannelOf(r.rule.channel).label}</td>
                    <td style={{ textAlign:'right' }}>{r.posts}</td>
                    <td style={{ textAlign:'right' }}>{fmtN(r.audience)}</td>
                    <td style={{ textAlign:'right' }}>{fmtN(Math.round(r.audience / r.posts))}</td>
                    <td style={{ textAlign:'right' }} title="Likes, comments, shares and saves as a share of reach">
                      {social && r.audience ? `${(100 * r.engagement / r.audience).toFixed(1)}%` : '—'}
                    </td>
                    <td style={{ textAlign:'right', color: r.enquiries ? 'var(--gold)' : undefined, fontWeight: r.enquiries ? 600 : 400 }}>{r.enquiries}</td>
                    <td style={{ fontSize:12 }}>{r.best ? `${fmtShort(r.best.s.date)}${titleOf(r.best.s) ? ` — ${titleOf(r.best.s)}` : ''}` : ''}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {data.top.length > 0 && (
        <div style={{ marginBottom:20 }}>
          <div style={{ fontSize:13, fontWeight:600, marginBottom:6 }}>Top posts {'—'} by enquiries, then reach</div>
          <div className="card" style={{ padding:0 }}>
            {data.top.map((s, i) => (
              <div key={tickKey(s.rule.id, s.date)} style={{ display:'flex', gap:12, alignItems:'center', padding:'8px 14px',
                                                              borderBottom:'1px solid var(--line-soft)' }}>
                <span style={{ fontFamily:'var(--font-serif)', fontSize:16, width:18, color:'var(--muted)' }}>{i + 1}</span>
                <div style={{ flex:1, fontSize:13 }}>
                  {titleOf(s) || label(s)}
                  <div style={{ fontSize:11, color:'var(--muted)' }}>{label(s)} {'·'} {fmtShort(s.date)}</div>
                </div>
                <div style={{ fontSize:12, textAlign:'right' }}>
                  {fmtN(audienceOf(s.rule.channel, s.tick.results))} reach
                  <div style={{ color:'var(--gold)' }}>{num(s.tick.results.enquiries)} enquiries</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.weekRows.length > 0 && (
        <div>
          <div style={{ fontSize:13, fontWeight:600, marginBottom:6 }}>By weekly theme {'—'} which themes landed</div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Week of</th><th>Theme</th><th style={{ textAlign:'right' }}>Posts logged</th>
                    <th style={{ textAlign:'right' }}>Reach</th><th style={{ textAlign:'right' }}>Avg per post</th>
                    <th style={{ textAlign:'right' }}>Enquiries</th></tr>
              </thead>
              <tbody>
                {data.weekRows.map(w => {
                  const t = themesFor(themes, w.wk, brand)
                  return (
                    <tr key={w.wk}>
                      <td>{fmtShort(w.wk).slice(4)}</td>
                      <td>{t.length ? t.map(x => (x.brand === 'all' ? '' : `${short(brandOf(x.brand))}: `) + x.theme).join(' · ')
                                     : <span style={{ color:'var(--muted)' }}>No theme</span>}</td>
                      <td style={{ textAlign:'right' }}>{w.posts}</td>
                      <td style={{ textAlign:'right' }}>{fmtN(w.audience)}</td>
                      <td style={{ textAlign:'right' }}>{fmtN(Math.round(w.audience / w.posts))}</td>
                      <td style={{ textAlign:'right', color: w.enquiries ? 'var(--gold)' : undefined }}>{w.enquiries}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data.tot.posted === 0 && (
        <div style={{ fontSize:12, color:'var(--muted)' }}>No posts ticked done in this period yet.</div>
      )}
    </div>
  )
}

// ===================================================================
// Weekly themes
// ===================================================================
export function ThemePlanner({ themes, brands, brandOf, onSave, onClose }) {
  const first = addDays(weekStart(todayKey()), -14)
  const weeks = Array.from({ length: 16 }, (_, i) => addDays(first, i * 7))
  const cols = [{ id:'all', label:'All houses' }, ...brands]
  const key = (wk, b) => `${wk}|${b}`
  const initial = useMemo(() => {
    const m = {}
    for (const t of themes) m[key(t.week_start, t.brand)] = { theme:t.theme || '', brief:t.brief || '' }
    return m
  }, [themes])
  const [vals, setVals] = useState(initial)
  const [saving, setSaving] = useState(false)
  const thisWeek = weekStart(todayKey())
  const get = (wk, b, f) => vals[key(wk, b)]?.[f] || ''
  const put = (wk, b, f, v) => setVals(x => ({ ...x, [key(wk, b)]: { ...(x[key(wk, b)] || { theme:'', brief:'' }), [f]: v } }))

  async function save() {
    setSaving(true)
    const upserts = [], deletes = []
    for (const wk of weeks) for (const c of cols) {
      const now = vals[key(wk, c.id)] || { theme:'', brief:'' }
      const was = initial[key(wk, c.id)] || { theme:'', brief:'' }
      if (now.theme.trim() === was.theme.trim() && now.brief.trim() === was.brief.trim()) continue
      if (!now.theme.trim()) { if (was.theme) deletes.push({ week_start:wk, brand:c.id }) }
      else upserts.push({ week_start:wk, brand:c.id, theme:now.theme.trim(), brief:now.brief.trim() || null })
    }
    try { await onSave({ upserts, deletes }); onClose() }
    catch (err) { alert('Could not save the themes: ' + err.message) }
    finally { setSaving(false) }
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-xl">
        <div className="modal-header">
          <div>
            <div className="modal-title">Weekly themes</div>
            <div style={{ fontSize:11, color:'var(--muted)', marginTop:2 }}>
              One idea that steers the week's content. Set it for all houses, or give a house its own.
              The brief line is what whoever posts should lean on.
            </div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>{'✕'}</button>
        </div>
        <div className="modal-body table-wrap">
          <table style={{ minWidth:900 }}>
            <thead>
              <tr>
                <th style={{ width:96 }}>Week of</th>
                {cols.map(c => <th key={c.id} style={{ color: c.accent || undefined }}>{c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {weeks.map(wk => (
                <tr key={wk} style={{ background: wk === thisWeek ? '#fdfaf3' : undefined, opacity: wk < thisWeek ? .6 : 1 }}>
                  <td style={{ fontSize:12, whiteSpace:'nowrap' }}>
                    {fmtShort(wk).slice(4)}{wk === thisWeek && <div style={{ fontSize:10, color:'var(--gold)' }}>this week</div>}
                  </td>
                  {cols.map(c => (
                    <td key={c.id} style={{ padding:'6px 6px' }}>
                      <input className="form-input" style={{ fontSize:12, padding:'5px 7px', marginBottom:3 }}
                        placeholder="Theme" value={get(wk, c.id, 'theme')}
                        onChange={e => put(wk, c.id, 'theme', e.target.value)} />
                      {get(wk, c.id, 'theme') && (
                        <input className="form-input" style={{ fontSize:11, padding:'4px 7px', color:'var(--muted)' }}
                          placeholder="Brief (optional)" value={get(wk, c.id, 'brief')}
                          onChange={e => put(wk, c.id, 'brief', e.target.value)} />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save themes'}</button>
        </div>
      </div>
    </div>
  )
}

function Box({ n, label, color, big }) {
  return (
    <div className="card" style={{ padding:'10px 14px' }}>
      <div style={{ fontFamily:'var(--font-serif)', fontSize: big ? 17 : 22, color: color || 'var(--ink)', lineHeight:1.2 }}>{n}</div>
      <div style={{ fontSize:11, color:'var(--muted)', marginTop:3 }}>{label}</div>
    </div>
  )
}

// ===================================================================
// Settings
// ===================================================================
export function ScheduleSettings({ rules, brands, brandOf, prefs, trimStats, onSave, onSavePrefs, onTrimNow, onClose }) {
  const current = rules.filter(r => !r.ends_on || r.ends_on >= todayKey())
  const [draft, setDraft] = useState(() => current.map(r => ({ ...r, weekdays:[...(r.weekdays || [])], _orig:r })))
  const [removed, setRemoved] = useState([])
  const [saving, setSaving] = useState(false)
  const [trimDays, setTrimDays] = useState(prefs?.trim_after_days ?? 14)
  const [trimOn, setTrimOn] = useState(prefs?.trim_enabled ?? true)

  const set = (i, patch) => setDraft(d => d.map((r, j) => j === i ? { ...r, ...patch } : r))
  const toggleDay = (i, n) => set(i, {
    weekdays: draft[i].weekdays.includes(n) ? draft[i].weekdays.filter(x => x !== n) : [...draft[i].weekdays, n].sort(),
  })
  function add() {
    setDraft(d => [...d, { brand: brands[0].id, channel:'instagram', task:'post', weekdays:[], notes:'', _new:true }])
  }
  function remove(i) {
    const r = draft[i]
    if (r._orig) setRemoved(x => [...x, r._orig])
    setDraft(d => d.filter((_, j) => j !== i))
  }
  async function save() {
    setSaving(true)
    try {
      await onSave({ draft, removed })
      if (trimDays !== prefs?.trim_after_days || trimOn !== prefs?.trim_enabled) {
        await onSavePrefs({ trim_after_days: Number(trimDays) || 14, trim_enabled: trimOn })
      }
      onClose()
    } catch (err) { alert('Could not save the schedule: ' + err.message) }
    finally { setSaving(false) }
  }

  const grouped = brands.map(b => ({ b, items: draft.map((r, i) => ({ r, i })).filter(x => x.r.brand === b.id) }))
  const perWeek = b => draft.filter(r => r.brand === b && r.task === 'post').reduce((n, r) => n + r.weekdays.length, 0)

  return (
    <div className="modal-overlay">
      <div className="modal modal-xl">
        <div className="modal-header">
          <div>
            <div className="modal-title">Schedule settings</div>
            <div style={{ fontSize:11, color:'var(--muted)', marginTop:2 }}>
              Changes apply from today. Past weeks keep being judged against the schedule that applied then.
            </div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>{'✕'}</button>
        </div>
        <div className="modal-body">
          {grouped.map(({ b, items }) => (
            <div key={b.id} style={{ marginBottom:18 }}>
              <div style={{ fontSize:13, fontWeight:600, color:b.accent, marginBottom:6 }}>
                {b.label} <span style={{ fontWeight:400, color:'var(--muted)', fontSize:11 }}>{'·'} {perWeek(b.id)} posts a week</span>
              </div>
              {items.length === 0 && <div style={{ fontSize:12, color:'var(--muted)' }}>Nothing scheduled.</div>}
              {items.map(({ r, i }) => (
                <div key={r.id || `new${i}`} style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap',
                                                      padding:'6px 0', borderBottom:'1px solid var(--line-soft)' }}>
                  <select className="form-select" style={{ width:130 }} value={r.brand}
                    onChange={e => set(i, { brand:e.target.value })}>
                    {brands.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
                  </select>
                  <select className="form-select" style={{ width:160 }} value={r.channel}
                    onChange={e => {
                      const c = e.target.value
                      set(i, { channel:c, task: schedChannelOf(c).entry ? 'post' : 'check' })
                    }}>
                    {SCHEDULE_CHANNELS.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                  <div style={{ display:'flex', gap:3 }}>
                    {DAY_LABELS.map((d, n) => {
                      const on = r.weekdays.includes(n + 1)
                      return (
                        <button key={d} onClick={() => toggleDay(i, n + 1)}
                          style={{ width:36, padding:'5px 0', fontSize:11, borderRadius:3, cursor:'pointer', fontFamily:'inherit',
                                   border:'1px solid ' + (on ? 'var(--ink)' : 'var(--line)'),
                                   background: on ? 'var(--ink)' : 'var(--white)', color: on ? '#fff' : 'var(--muted)' }}>
                          {d}
                        </button>
                      )
                    })}
                  </div>
                  <input className="form-input" style={{ flex:1, minWidth:160 }} value={r.notes || ''}
                    placeholder={r.weekdays.length ? 'Note (optional)' : 'No days yet - to be decided'}
                    onChange={e => set(i, { notes:e.target.value })} />
                  <button className="btn btn-ghost btn-sm" style={{ color:'var(--red)' }} onClick={() => remove(i)}
                    title="Stop this from today">{'✕'}</button>
                </div>
              ))}
            </div>
          ))}
          <button className="btn btn-outline btn-sm" onClick={add}>+ Add a line</button>

          <div style={{ marginTop:26, paddingTop:16, borderTop:'1px solid var(--line)' }}>
            <div style={{ fontSize:13, fontWeight:600, marginBottom:4 }}>Storage clean-up</div>
            <div style={{ fontSize:12, color:'var(--muted)', marginBottom:10, maxWidth:640 }}>
              Once a post has gone out, the stored clip and large preview are no longer needed.
              The clean-up removes them and keeps only the small thumbnail, so the calendar and
              the record still show what went out. Originals at source are never touched.
            </div>
            <label style={{ display:'flex', gap:8, alignItems:'center', fontSize:13, marginBottom:8 }}>
              <input type="checkbox" checked={trimOn} onChange={e => setTrimOn(e.target.checked)} />
              Clean up automatically
              <input type="number" min={1} max={365} className="form-input" style={{ width:70 }}
                value={trimDays} onChange={e => setTrimDays(e.target.value)} />
              days after a post goes out
            </label>
            <div style={{ display:'flex', gap:10, alignItems:'center' }}>
              <span style={{ fontSize:12, color:'var(--muted)' }}>
                {trimStats.entries
                  ? `${trimStats.files} file${trimStats.files !== 1 ? 's' : ''} in ${trimStats.entries} published post${trimStats.entries !== 1 ? 's' : ''} can be cleaned up now.`
                  : 'Nothing waiting to be cleaned up.'}
              </span>
              {trimStats.entries > 0 && (
                <button className="btn btn-outline btn-sm" onClick={onTrimNow}>Clean up now</button>
              )}
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save schedule'}</button>
        </div>
      </div>
    </div>
  )
}
