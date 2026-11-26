import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from './authContext'

export default function RequireAuth({ children }) {
  const { user, profile, loading, signOut } = useAuth()
  const location = useLocation()

  // Still checking session \u2014 show minimal spinner
  if (loading) return (
    <div style={{ display:'flex', alignItems:'center', justifyContent:'center', minHeight:'100vh' }}>
      <div style={{ width:24, height:24, border:'2px solid #e0dbd4', borderTopColor:'#1a1714', borderRadius:'50%', animation:'spin 0.7s linear infinite' }}/>
      <style>{'@keyframes spin{to{transform:rotate(360deg)}}'}</style>
    </div>
  )

  // Not logged in
  if (!user) return <Navigate to="/admin/login" replace state={{ from: location.pathname }} />

  // Logged in but profile not yet loaded {'\u2014'} render children anyway
  // Profile check happens below once loaded
  if (!profile) return children

  // Profile loaded but not approved
  if (!profile.approved) return (
    <div style={{ display:'flex', alignItems:'center', justifyContent:'center', minHeight:'100vh', padding:'24px' }}>
      <div style={{ maxWidth:400, textAlign:'center' }}>
        <div style={{ fontFamily:'var(--font-serif)', fontSize:'1.5rem', marginBottom:12 }}>
          {profile.declined ? 'No Access' : 'Access Pending'}
        </div>
        <p style={{ color:'var(--muted)', fontSize:14, lineHeight:1.7 }}>
          {profile.declined
            ? 'This account does not have access to the staff portal. Speak to a gallery admin if you think that is a mistake.'
            : 'Your request has been sent to the gallery admin. You’ll be able to sign in once they approve your account.'}
        </p>
        <button className="btn btn-outline mt-4"
          onClick={signOut}>
          Sign out
        </button>
      </div>
    </div>
  )

  return children
}
