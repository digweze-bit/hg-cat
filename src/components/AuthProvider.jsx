import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { AuthContext } from './authContext'

// Re-exported so existing admin pages can keep importing useAuth from here.
export { useAuth } from './authContext'

export function AuthProvider({ children }) {
  const [user, setUser]       = useState(undefined) // undefined = still checking
  const [profile, setProfile] = useState(null)

  useEffect(() => {
    // Fire getSession \u2014 Supabase reads from localStorage first so this is near-instant
    // on repeat visits. First visit hits the network.
    supabase.auth.getSession().then(({ data: { session } }) => {
      const u = session?.user ?? null
      setUser(u)
      if (u) {
        // Load profile in background \u2014 don't block rendering
        supabase.from('profiles').select('*').eq('id', u.id).single()
          .then(({ data }) => setProfile(data))
      }
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const u = session?.user ?? null
      setUser(u)
      if (u) {
        supabase.from('profiles').select('*').eq('id', u.id).single()
          .then(({ data }) => setProfile(data))
      } else {
        setProfile(null)
      }
    })
    return () => subscription.unsubscribe()
  }, [])

  async function signIn(email, password) {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw error
  }

  // New staff request access themselves. The handle_new_user trigger makes
  // their profiles row 'staff' and unapproved — an admin approves it on the
  // Staff users page — and staff_signup_notify alerts the gallery.
  async function signUp(email, password, fullName) {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName || '' } },
    })
    if (error) throw error
    // With email confirmation on, Supabase returns a stub user with no
    // identities when the address is already registered.
    if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw new Error('An account with this email already exists — sign in instead.')
    }
    return data
  }

  async function signOut() {
    await supabase.auth.signOut()
    setProfile(null)
  }

  return (
    <AuthContext.Provider value={{ user, profile, signIn, signUp, signOut, loading: user === undefined }}>
      {children}
    </AuthContext.Provider>
  )
}
