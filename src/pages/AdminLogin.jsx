import { useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../components/AuthProvider'

export default function AdminLogin() {
  const { signIn, signUp } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [mode, setMode] = useState('signin')   // 'signin' | 'signup'
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [loading, setLoading] = useState(false)

  function switchMode(next) {
    setMode(next)
    setError('')
    setPassword('')
    setConfirm('')
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      if (mode === 'signup') {
        if (password.length < 8) throw new Error('Choose a password of at least 8 characters')
        if (password !== confirm) throw new Error('The two passwords do not match')
        await signUp(email.trim(), password, fullName.trim())
        // Whether or not Supabase signed them in, access waits on an admin.
        setSent(true)
      } else {
        await signIn(email.trim(), password)
        const from = location.state?.from
        navigate(typeof from === 'string' && from.startsWith('/admin/') ? from : '/admin')
      }
    } catch (err) {
      setError(err.message || (mode === 'signup' ? 'Could not create the account' : 'Invalid email or password'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center', background:'var(--parchment)', padding:24 }}>
      <div style={{ width:'100%', maxWidth:380 }}>
        {/* Logo */}
        <div style={{ textAlign:'center', marginBottom:36 }}>
          <div style={{ fontFamily:'var(--font-serif)', fontSize:'2rem', marginBottom:4 }}>Hourglass Gallery</div>
          <div style={{ fontSize:11, color:'var(--muted)', textTransform:'uppercase', letterSpacing:'.1em' }}>Staff Portal</div>
        </div>

        {sent ? (
          <div className="card" style={{ padding:'28px 32px', textAlign:'center' }}>
            <h2 style={{ fontFamily:'var(--font-serif)', fontSize:'1.3rem', fontWeight:400, marginBottom:14 }}>Request sent</h2>
            <p style={{ fontSize:13.5, color:'var(--muted)', lineHeight:1.75 }}>
              Thank you, {fullName || email}. The gallery admin has been notified and will approve your
              account. You{'’'}ll be able to sign in with this email and password once they do.
            </p>
            <button className="btn btn-outline" style={{ marginTop:20 }}
              onClick={() => { setSent(false); switchMode('signin') }}>
              Back to sign in
            </button>
          </div>
        ) : (
          <div className="card" style={{ padding:'28px 32px' }}>
            {/* Sign in / Request access */}
            <div style={{ display:'flex', gap:4, borderBottom:'1px solid var(--line)', marginBottom:22 }}>
              {[['signin','Sign in'], ['signup','Request access']].map(([key, label]) => (
                <button key={key} type="button" onClick={() => switchMode(key)}
                  style={{
                    background:'none', border:'none', cursor:'pointer', padding:'6px 10px 10px',
                    fontFamily:'var(--font-serif)', fontSize:'1.05rem',
                    color: mode === key ? 'var(--ink)' : 'var(--muted)',
                    borderBottom: mode === key ? '2px solid var(--ink)' : '2px solid transparent',
                    marginBottom:-1,
                  }}>
                  {label}
                </button>
              ))}
            </div>

            {mode === 'signup' && (
              <p style={{ fontSize:12.5, color:'var(--muted)', lineHeight:1.7, marginBottom:18 }}>
                New staff: create your own password below. An admin is notified and has to approve
                your account before you can get in.
              </p>
            )}

            {error && (
              <div style={{ background:'#fce8e8', border:'1px solid #f5c0c0', borderRadius:3, padding:'10px 14px', fontSize:13, color:'var(--red)', marginBottom:18 }}>
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} style={{ display:'flex', flexDirection:'column', gap:16 }}>
              {mode === 'signup' && (
                <div className="form-group">
                  <label className="form-label">Full name</label>
                  <input
                    className="form-input"
                    type="text"
                    value={fullName}
                    onChange={e => setFullName(e.target.value)}
                    placeholder="Your name"
                    required
                    autoFocus
                  />
                </div>
              )}
              <div className="form-group">
                <label className="form-label">Email address</label>
                <input
                  className="form-input"
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="you@hourglassgallery.com"
                  required
                  autoFocus={mode === 'signin'}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Password</label>
                <input
                  className="form-input"
                  type="password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="********"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  required
                />
                {mode === 'signup' && (
                  <div style={{ fontSize:11.5, color:'var(--muted)', marginTop:5 }}>At least 8 characters.</div>
                )}
              </div>
              {mode === 'signup' && (
                <div className="form-group">
                  <label className="form-label">Confirm password</label>
                  <input
                    className="form-input"
                    type="password"
                    value={confirm}
                    onChange={e => setConfirm(e.target.value)}
                    placeholder="********"
                    autoComplete="new-password"
                    required
                  />
                </div>
              )}
              <button className="btn btn-primary" type="submit" disabled={loading} style={{ marginTop:4, padding:'11px' }}>
                {loading
                  ? (mode === 'signup' ? 'Sending request…' : 'Signing in…')
                  : (mode === 'signup' ? 'Request access' : 'Sign in')}
              </button>
            </form>

            <div style={{ textAlign:'center', marginTop:18, fontSize:12, color:'var(--muted)' }}>
              {mode === 'signin' ? (
                <>New here? <button type="button" onClick={() => switchMode('signup')}
                  style={{ background:'none', border:'none', padding:0, cursor:'pointer', color:'var(--ink)', textDecoration:'underline', fontSize:12 }}>
                  Request staff access</button></>
              ) : (
                <>Already approved? <button type="button" onClick={() => switchMode('signin')}
                  style={{ background:'none', border:'none', padding:0, cursor:'pointer', color:'var(--ink)', textDecoration:'underline', fontSize:12 }}>
                  Sign in</button></>
              )}
            </div>
          </div>
        )}

        <div style={{ textAlign:'center', marginTop:20 }}>
          <a href="/" style={{ fontSize:12, color:'var(--muted)' }}>{'←'} Back to gallery</a>
        </div>
      </div>
    </div>
  )
}
