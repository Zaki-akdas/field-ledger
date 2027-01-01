import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, SyncProvider, ToastProvider, useAuth } from './lib/context.jsx';
import { useI18n } from './lib/i18n.jsx';
import { Loading } from './components/ui.jsx';

import Login from './pages/Login.jsx';
import RotatePassword from './pages/RotatePassword.jsx';
import FieldLayout from './components/FieldLayout.jsx';
import AdminLayout from './components/AdminLayout.jsx';

const StartDay = lazy(() => import('./pages/field/StartDay.jsx'));
const Bills = lazy(() => import('./pages/field/Bills.jsx'));
const BillDetail = lazy(() => import('./pages/field/BillDetail.jsx'));
const Collect = lazy(() => import('./pages/field/Collect.jsx'));
const CancelBill = lazy(() => import('./pages/field/CancelBill.jsx'));
const Shortage = lazy(() => import('./pages/field/Shortage.jsx'));
const FieldUpload = lazy(() => import('./pages/field/Upload.jsx'));
const Me = lazy(() => import('./pages/field/Me.jsx'));
const EndDay = lazy(() => import('./pages/field/EndDay.jsx'));
const FieldCrdBills = lazy(() => import('./pages/field/CrdBills.jsx'));
const FieldBeats = lazy(() => import('./pages/field/Beats.jsx'));

const Reconciliation = lazy(() => import('./pages/admin/Reconciliation.jsx'));
const BankRecon = lazy(() => import('./pages/admin/BankRecon.jsx'));
const Salesmen = lazy(() => import('./pages/admin/Salesmen.jsx'));
const Beats = lazy(() => import('./pages/admin/Beats.jsx'));
const Attendance = lazy(() => import('./pages/admin/Attendance.jsx'));
const SalesmanDetail = lazy(() => import('./pages/admin/SalesmanDetail.jsx'));
const CollectionReport = lazy(() => import('./pages/admin/CollectionReport.jsx'));
const AdminBills = lazy(() => import('./pages/admin/Bills.jsx'));
const PendingBills = lazy(() => import('./pages/admin/PendingBills.jsx'));
const CrdBills = lazy(() => import('./pages/admin/CrdBills.jsx'));
const CreditNotes = lazy(() => import('./pages/admin/CreditNotes.jsx'));
const Cancellations = lazy(() => import('./pages/admin/Cancellations.jsx'));
const Shortages = lazy(() => import('./pages/admin/Shortages.jsx'));
const CashRollup = lazy(() => import('./pages/admin/CashRollup.jsx'));
const AdminUpload = lazy(() => import('./pages/admin/Upload.jsx'));
const Stock = lazy(() => import('./pages/admin/Stock.jsx'));
const Shops = lazy(() => import('./pages/admin/Shops.jsx'));
const Trash = lazy(() => import('./pages/admin/Trash.jsx'));
const Audit = lazy(() => import('./pages/admin/Audit.jsx'));
const Errors = lazy(() => import('./pages/admin/Errors.jsx'));
const System = lazy(() => import('./pages/admin/System.jsx'));

function Guard({ children, role }) {
  const { user, loading } = useAuth();
  const { t } = useI18n();
  const location = useLocation();
  if (loading) return <Loading label={t('Opening your book…')} />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  // Forced rotation: a provisioned account must set its own password before
  // anything else in the app opens (the API enforces the same rule).
  if (user.must_change_password) return <Navigate to="/rotate-password" replace />;
  if (role && user.role !== role) {
    return <Navigate to={user.role === 'admin' ? '/admin' : '/field/bills'} replace />;
  }
  return children;
}

function Home() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={user.role === 'admin' ? '/admin' : '/field/start'} replace />;
}

function NotFound() {
  const { user } = useAuth();
  const { t } = useI18n();
  return (
    <div className="mx-auto max-w-md px-6 py-24 text-center">
      <p className="num text-[42px] font-medium text-line-strong">404</p>
      <h1 className="mt-2 text-[20px] font-semibold">{t('That page isn’t in the book')}</h1>
      <p className="mt-1 text-[14px] text-ink-soft">{t('Check the address, or head back to your dashboard.')}</p>
      <a href="/" className="mt-5 inline-block rounded-lg bg-ink px-4 py-2.5 text-[14px] font-medium text-paper">{t('Go home')}</a>

      {/* Minimal footer — present on every screen so the app doesn't feel naked.
          Replace the placeholder links behind real routes/docs when they exist. */}
      {user && (
        <footer className="mt-14 border-t border-line pt-5 text-[11.5px] text-ink-faint">
          <div className="flex flex-col gap-2 text-center">
            <p className="text-[11px] uppercase tracking-wider text-ink-faint">{t('Field Ledger')}</p>
            <nav className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1" aria-label={t('Footer')}>
              {/* Uncomment real links here when the pages exist: */}
              {/* <a href="/privacy" className="underline underline-offset-2 hover:text-ink">Privacy</a>
              <a href="/terms" className="underline underline-offset-2 hover:text-ink">Terms</a>
              <a href="/support" className="underline underline-offset-2 hover:text-ink">Support</a> */}
              <span className="text-ink-faint/60">© 2026 {t('Field Ledger')} · Made by Zaki</span>
            </nav>
          </div>
        </footer>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <SyncProvider>
          <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/rotate-password" element={<RotatePassword />} />
            <Route path="/" element={<Home />} />

            <Route path="/field" element={<Guard role="salesman"><FieldLayout /></Guard>}>
              <Route index element={<StartDay />} />
              <Route path="start" element={<StartDay />} />
              {/* Distinct keys: the Bills and Collect lists share one component
                  and React would otherwise keep the instance (and its filters)
                  alive when switching tabs, instead of restoring each list's own
                  remembered view. */}
              <Route path="bills" element={<Bills key="list-bills" />} />
              <Route path="collect" element={<Bills key="list-collect" mode="collect" />} />
              <Route path="bills/:id" element={<BillDetail />} />
              <Route path="bills/:id/collect" element={<Collect />} />
              <Route path="bills/:id/cancel" element={<CancelBill />} />
              <Route path="bills/:id/shortage" element={<Shortage />} />
              <Route path="bills/:id/return" element={<Shortage mode="return" />} />
              <Route path="upload" element={<FieldUpload />} />
              <Route path="me" element={<Me />} />
              <Route path="crd" element={<FieldCrdBills key="field-crd" initialTab="crd" />} />
              <Route path="cn" element={<FieldCrdBills key="field-cn" initialTab="cn" />} />
              <Route path="beats" element={<FieldBeats />} />
              <Route path="end" element={<EndDay />} />
            </Route>

            <Route path="/admin" element={<Guard role="admin"><AdminLayout /></Guard>}>
              <Route index element={<Reconciliation />} />
              <Route path="collection" element={<CollectionReport />} />
              <Route path="salesmen" element={<Salesmen />} />
              <Route path="beats" element={<Beats />} />
              <Route path="attendance" element={<Attendance />} />
              <Route path="salesmen/:id" element={<SalesmanDetail />} />
              <Route path="shops" element={<Shops />} />
              <Route path="bills" element={<AdminBills />} />
              <Route path="pending" element={<PendingBills />} />
              <Route path="crd" element={<CrdBills />} />
              <Route path="cn" element={<CreditNotes />} />
              <Route path="cancellations" element={<Cancellations />} />
              <Route path="shortages" element={<Shortages />} />
              <Route path="cash" element={<CashRollup />} />
              <Route path="upload" element={<AdminUpload />} />
              <Route path="stock" element={<Stock />} />
              <Route path="bank" element={<BankRecon />} />
              <Route path="trash" element={<Trash />} />
              <Route path="audit" element={<Audit />} />
              <Route path="errors" element={<Errors />} />
              <Route path="system" element={<System />} />
            </Route>

            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
        </SyncProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
