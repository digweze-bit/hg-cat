import { useState, useEffect, useRef } from 'react'

// An image thumbnail that survives flaky connections. If a load fails it retries
// the same URL (cache-busted) up to RETRIES times with a growing pause, then tries
// each fallback URL, and finally shows a blank placeholder instead of the
// browser's broken-image icon.
const RETRIES = 2

export default function Thumb({ src, fallbacks = [], style, alt = '', ...rest }) {
  const urls = [src, ...fallbacks].filter(Boolean).filter((u, i, a) => a.indexOf(u) === i)
  const key = urls.join('|')
  const [idx, setIdx] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const timer = useRef(null)

  useEffect(() => { setIdx(0); setAttempt(0) }, [key])
  useEffect(() => () => clearTimeout(timer.current), [])

  const base = urls[idx]
  if (!base) {
    const { width, height, borderRadius, border } = style || {}
    return <div style={{ width, height, borderRadius, border, background:'var(--parchment-2)', flexShrink:0 }} />
  }

  const url = attempt ? `${base}${base.includes('?') ? '&' : '?'}r=${attempt}` : base

  const onError = () => {
    clearTimeout(timer.current)
    if (attempt < RETRIES) {
      timer.current = setTimeout(() => setAttempt(a => a + 1), 800 * (attempt + 1))
    } else {
      setAttempt(0)
      setIdx(i => i + 1)
    }
  }

  // crossOrigin gives the service worker a real status code, so it caches only
  // successful loads (opaque responses hide failures).
  return <img key={url} src={url} alt={alt} style={style} crossOrigin="anonymous" onError={onError} {...rest} />
}
