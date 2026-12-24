import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import RequireAuth from './components/RequireAuth'

// Public pages \u2014 load immediately
import Catalogue from './pages/Catalogue'

// Admin pages \u2014 lazy loaded
// AdminAuthLayout carries AuthProvider, so the auth client is only ever
// constructed once an /admin route renders.
const AdminAuthLayout = lazy(() => import('./components/AdminAuthLayout'))
const AdminLogin   = lazy(() => import('./pages/AdminLogin'))
const AdminLayout  = lazy(() => import('./pages/AdminLayout'))
const Dashboard    = lazy(() => import('./pages/Dashboard'))
const Artists      = lazy(() => import('./pages/Artists'))
const Artworks     = lazy(() => import('./pages/Artworks'))
const Archive      = lazy(() => import('./pages/Archive'))
const Sales        = lazy(() => import('./pages/Sales'))
const Clients      = lazy(() => import('./pages/Clients'))
const Safekeeping  = lazy(() => import('./pages/Safekeeping'))
const CRM = lazy(() => import('./pages/CRM'))
const AuditLog = lazy(() => import('./pages/AuditLog'))
const Settings = lazy(() => import('./pages/Settings'))
const HR = lazy(() => import('./pages/HR'))
const Jobs = lazy(() => import('./pages/Jobs'))
const StockTake = lazy(() => import('./pages/StockTake'))
const StockCount = lazy(() => import('./pages/StockCount'))
const StockScan = lazy(() => import('./pages/StockScan'))
const Search = lazy(() => import('./pages/Search'))
const Media = lazy(() => import('./pages/Media'))

const BackfillThumbnails = lazy(() => import('./pages/BackfillThumbnails'))
const BatchUpload = lazy(() => import('./pages/BatchUpload'))
const Consignors   = lazy(() => import('./pages/Consignors'))
const Loanees      = lazy(() => import('./pages/Loanees'))
const Books        = lazy(() => import('./pages/Books'))
const Forms        = lazy(() => import('./pages/Forms'))
const Reports      = lazy(() => import('./pages/Reports'))
const Certificates = lazy(() => import('./pages/Certificates'))
const Users        = lazy(() => import('./pages/Users'))
const ArtworkPage  = lazy(() => import('./pages/ArtworkPage'))
const BookPage     = lazy(() => import('./pages/BookPage'))
const FormSign     = lazy(() => import('./pages/FormSign'))
const CatalogueBuilder = lazy(() => import('./pages/CatalogueBuilder'))
const Shop         = lazy(() => import('./pages/Shop'))
const GiftVouchers = lazy(() => import('./pages/GiftVouchers'))
const ShopListing  = lazy(() => import('./pages/ShopListing'))
const ShopOrder    = lazy(() => import('./pages/ShopOrder'))

function TagRedirect() {
  const { artworkId } = useParams()
  return <Navigate to={`/admin/stock-take/scan/${artworkId}`} replace />
}

function PageLoader() {
  return (
    <div style={{ minHeight:'60vh', display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div style={{ fontFamily:'sans-serif', fontSize:13, color:'#9a9490' }}>Loading{'\u2026'}</div>
    </div>
  )
}

function UpdateBanner() {
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW()
  if (!needRefresh) return null
  return (
    <div style={{ position:'fixed', bottom:16, left:'50%', transform:'translateX(-50%)', background:'#1a1714', color:'#fff', padding:'10px 20px', borderRadius:4, fontSize:13, zIndex:9999, display:'flex', gap:12, alignItems:'center', boxShadow:'0 4px 16px rgba(0,0,0,.3)' }}>
      <span>New version available</span>
      <button onClick={() => { setNeedRefresh(false); updateServiceWorker(true); setTimeout(() => window.location.reload(), 300) }}
        style={{ background:'#E05C2A', border:'none', color:'#fff', padding:'4px 12px', borderRadius:3, cursor:'pointer', fontSize:12, fontWeight:600 }}>
        Update
      </button>
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <UpdateBanner />
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<Catalogue />} />
            <Route path="/artist/:artistId" element={<Catalogue />} />
            <Route path="/artwork/:id" element={<ArtworkPage />} />
            <Route path="/book/:id" element={<BookPage />} />
            <Route path="/sign/:token" element={<FormSign />} />
            <Route path="/shop/order/:token" element={<ShopOrder />} />
            {/* QR stock tags: short URL so the printed code stays small */}
            <Route path="/t/:artworkId" element={<TagRedirect />} />
            <Route path="/shop/:listingId" element={<ShopListing />} />
            {/* Auth lives here and nowhere else: public routes above never
                mount AuthProvider, so they never start a token refresh. */}
            <Route element={<AdminAuthLayout />}>
              <Route path="/admin/login" element={<AdminLogin />} />
              <Route path="/admin" element={
                <RequireAuth>
                  <AdminLayout />
                </RequireAuth>
              }>
                <Route index element={<Dashboard />} />
                <Route path="artists" element={<Artists />} />
                <Route path="artworks" element={<Artworks />} />
                <Route path="archive" element={<Archive />} />

                <Route path="sales" element={<Sales />} />
                <Route path="gift-vouchers" element={<GiftVouchers />} />
                <Route path="shop" element={<Shop />} />
                <Route path="clients" element={<Clients />} />
                <Route path="safekeeping" element={<Safekeeping />} />
                <Route path="crm" element={<CRM />} />
                <Route path="audit-log" element={<AuditLog />} />
                <Route path="settings" element={<Settings />} />
                <Route path="hr" element={<HR />} />
                <Route path="jobs" element={<Jobs />} />
                <Route path="stock-take" element={<StockTake />} />
                <Route path="stock-take/scan/:artworkId" element={<StockScan />} />
                <Route path="stock-take/:countId" element={<StockCount />} />
                <Route path="search" element={<Search />} />
                <Route path="media" element={<Media />} />

                <Route path="backfill-thumbnails" element={<BackfillThumbnails />} />
                <Route path="batch-upload" element={<BatchUpload />} />
                <Route path="consignors" element={<Consignors />} />
                <Route path="loanees" element={<Loanees />} />
                <Route path="books" element={<Books />} />
                <Route path="forms" element={<Forms />} />
                <Route path="catalogue" element={<CatalogueBuilder />} />
                <Route path="reports" element={<Reports />} />
                <Route path="certificates" element={<Certificates />} />
                <Route path="users" element={<Users />} />
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
    </BrowserRouter>
  )
}
