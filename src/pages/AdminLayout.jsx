import { useEffect, useState } from 'react'
import { Outlet, useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../components/AuthProvider'
import { supabase } from '../lib/supabase'

const NAV = [
  { section: 'Catalogue' },
  { path: '/admin', label: 'Dashboard', icon: '\u25A4' },
  { path: '/admin/clients', label: 'Clients', icon: '\u25D3' },
  { path: '/admin/artists', label: 'Artists', icon: '\u25CE' },
  { path: '/admin/artworks', label: 'Artworks', icon: '\u25FB' },
  { path: '/admin/batch-upload', label: 'Batch upload', icon: '\u25A4' },
  { path: '/admin/stock-take', label: 'Stock take', icon: '\u2611' },
  { section: 'Archive' },
  { path: '/admin/archive', label: 'Live Archive', icon: '\u25C8' },
  { section: 'Commerce' },
  { path: '/admin/sales', label: 'Sales & Invoices', icon: '\u25D1' },
  { path: '/admin/gift-vouchers', label: 'Gift vouchers', icon: '\u25C7' },
  { path: '/admin/shop', label: 'Online Shop', icon: '\u25A2', badge: 'shop' },
  { path: '/admin/safekeeping', label: 'Safekeeping', icon: '\u25C8' },
  { path: '/admin/crm', label: 'CRM', icon: '\u25C7' },
  { path: '/admin/audit-log', label: 'Activity log', icon: '\u25A6' },


  { path: '/admin/search', label: 'Search', icon: '\u2315' },
  { path: '/admin/consignors', label: 'Consignors', icon: '\u25D0' },
  { path: '/admin/loanees', label: 'Loanees', icon: '\u25D1' },
  { path: '/admin/books', label: 'Books', icon: '\u25A3' },
  { path: '/admin/catalogue', label: 'Catalogue', icon: '\u25A4' },
  { path: '/admin/forms', label: 'Forms', icon: '\u25FB' },
  { path: '/admin/reports', label: 'Reports', icon: '\u25E7' },
  { path: '/admin/certificates', label: 'Certificates', icon: '\u25C7' },
  { section: 'Media' },
  { path: '/admin/media', label: 'Social & Newsletter', icon: '◱' },
  { section: 'Admin' },
  { path: '/admin/jobs', label: 'Team jobs', icon: '\u2611', badge: 'jobs' },
  { path: '/admin/hr', label: 'Job Check', icon: '\uD83D\uDCCB' },
  { path: '/admin/settings', label: 'Settings', icon: '\u2699' },
  { path: '/admin/users', label: 'Staff users', icon: '\u25C9', badge: 'staff' },
]

export default function AdminLayout() {
  const { profile, signOut } = useAuth()
  const navigate = useNavigate()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const location = useLocation()
  const shopCount = useShopCount()
  const jobsCount = useJobsCount(profile?.id)
  const staffCount = useStaffCount(profile?.role === 'admin')

  const isActive = (path) => {
    if (path === '/admin') return location.pathname === '/admin'
    return location.pathname.startsWith(path)
  }

  return (
    <div className="admin-layout">
      <div className={`sidebar-overlay ${sidebarOpen ? 'open' : ''}`} onClick={() => setSidebarOpen(false)} />
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-logo">
          <div className="sidebar-logo-text">Hourglass</div>
          <div className="sidebar-logo-sub">Gallery Platform</div>
        </div>

        <nav className="sidebar-nav">
          {NAV.map((item, i) => {
            if (item.section) return (
              <div key={i} className="sidebar-section">{item.section}</div>
            )
            return (
              <div
                key={item.path}
                className={`nav-item ${isActive(item.path) ? 'active' : ''}`}
                onClick={() => navigate(item.path)}
              >
                <span style={{ fontSize:14, opacity:.8 }}>{item.icon}</span>
                {item.label}
                {item.badge === 'shop' && shopCount > 0 && (
                  <span style={{ marginLeft:'auto', background:'#E05C2A', color:'#fff', borderRadius:10, fontSize:10, fontWeight:600, padding:'1px 7px' }}
                    aria-label={`${shopCount} waiting`}>{shopCount}</span>
                )}
                {item.badge === 'jobs' && jobsCount > 0 && (
                  <span style={{ marginLeft:'auto', background:'#E05C2A', color:'#fff', borderRadius:10, fontSize:10, fontWeight:600, padding:'1px 7px' }}
                    aria-label={`${jobsCount} jobs need you`}>{jobsCount}</span>
                )}
                {item.badge === 'staff' && staffCount > 0 && (
                  <span style={{ marginLeft:'auto', background:'#E05C2A', color:'#fff', borderRadius:10, fontSize:10, fontWeight:600, padding:'1px 7px' }}
                    aria-label={`${staffCount} staff awaiting approval`}>{staffCount}</span>
                )}
              </div>
            )
          })}
        </nav>

        <div className="sidebar-footer">
          <div style={{ fontSize:11, color:'rgba(255,255,255,.5)', marginBottom:8 }}>
            {profile?.full_name || profile?.email}
            <span style={{ marginLeft:6, background:'rgba(255,255,255,.1)', padding:'1px 6px', borderRadius:3, fontSize:10, textTransform:'uppercase' }}>
              {profile?.role}
            </span>
          </div>
          <button
            onClick={signOut}
            style={{ fontSize:12, color:'rgba(255,255,255,.4)', background:'none', border:'none', cursor:'pointer', padding:0 }}
          >
            Sign out
          </button>
        </div>
      </aside>

      <div className="admin-main">
        <div className="admin-topbar">
          <button className="hamburger" onClick={() => setSidebarOpen(true)}><span /><span /><span /></button>
          <div style={{ fontSize:13, color:'var(--muted)' }}>
            {location.pathname === '/admin' ? 'Dashboard' :
             location.pathname.includes('artists') ? 'Artists' :
             location.pathname.includes('artworks') ? 'Artworks' :
             location.pathname.includes('archive') ? 'Live Archive' :
             location.pathname.includes('sales') ? 'Sales & Invoices' :
             location.pathname.includes('gift-vouchers') ? 'Gift vouchers' :
             location.pathname.includes('shop') ? 'Online Shop' :
             location.pathname.includes('consignors') ? 'Consignors' :
             location.pathname.includes('loanees') ? 'Loanees' :
             location.pathname.includes('books') ? 'Books' :
             location.pathname.includes('forms') ? 'Forms' :
             location.pathname.includes('media') ? 'Media' :
             location.pathname.includes('certificates') ? 'Certificates' :
             location.pathname.includes('users') ? 'Staff Users' :
             location.pathname.includes('stock-take') ? 'Stock take' :
             location.pathname.includes('jobs') ? 'Team jobs' : ''}
          </div>
          <a href="/" target="_blank" style={{ fontSize:12, color:'var(--muted)' }}>
            View public site {'\u2197'}
          </a>
        </div>
        <div className="admin-content">
          <Outlet />
        </div>
      </div>
    </div>
  )
}

// Jobs needing the signed-in user: their own open/sent-back work, plus the
// review queue if they are an approved closer.
function useJobsCount(uid) {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!uid) return
    let alive = true
    async function count() {
      const [{ data: jobs }, { data: people }, { data: closer }] = await Promise.all([
        supabase.from('jobs').select('status,assignee_user_id,assignee_employee_id')
          .in('status', ['open', 'in_progress', 'sent_back', 'submitted']),
        supabase.rpc('job_people'),
        supabase.from('job_closers').select('user_id').eq('user_id', uid),
      ])
      const myEmp = (people || []).filter(p => p.user_id === uid && p.employee_id).map(p => p.employee_id)
      const isCloser = (closer || []).length > 0
      const total = (jobs || []).filter(j =>
        (j.status === 'submitted' && isCloser) ||
        (j.status !== 'submitted' && (j.assignee_user_id === uid || myEmp.includes(j.assignee_employee_id)))
      ).length
      if (alive) setN(total)
    }
    count()
    const t = setInterval(count, 60000)
    window.addEventListener('jobs:changed', count)
    return () => { alive = false; clearInterval(t); window.removeEventListener('jobs:changed', count) }
  }, [uid])
  return n
}

// Staff who have requested access and are waiting for an admin to approve
// them. Admins only: RLS shows every profile to an admin and nobody else.
function useStaffCount(isAdmin) {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!isAdmin) { setN(0); return }
    let alive = true
    async function count() {
      const { count: c } = await supabase.from('profiles')
        .select('id', { count: 'exact', head: true }).eq('approved', false).eq('declined', false)
      if (alive) setN(c || 0)
    }
    count()
    const t = setInterval(count, 60000)
    window.addEventListener('staff:changed', count)
    return () => { alive = false; clearInterval(t); window.removeEventListener('staff:changed', count) }
  }, [isAdmin])
  return n
}

// Buy requests, receipts to check, paid orders to post and new questions.
function useShopCount() {
  const [n, setN] = useState(0)
  useEffect(() => {
    let alive = true
    async function count() {
      const head = { count: 'exact', head: true }
      const res = await Promise.all([
        supabase.from('shop_orders').select('id', head).in('status', ['requested', 'paid']),
        supabase.from('shop_payments').select('id', head).eq('status', 'pending_review'),
        supabase.from('shop_inquiries').select('id', head).eq('status', 'new'),
      ])
      if (alive) setN(res.reduce((s, r) => s + (r.count || 0), 0))
    }
    count()
    const t = setInterval(count, 60000)
    window.addEventListener('shop:changed', count)
    return () => { alive = false; clearInterval(t); window.removeEventListener('shop:changed', count) }
  }, [])
  return n
}
