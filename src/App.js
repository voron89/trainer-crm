// src/App.js
import { useCallback } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './hooks/useAuth'
import { useBiometricLock } from './hooks/useBiometricLock'
import { usePushNotifications } from './hooks/usePushNotifications'
import BiometricGate from './components/auth/BiometricGate'
import Sidebar from './components/layout/Sidebar'
import AuthPage from './pages/AuthPage'
import DashboardPage from './pages/DashboardPage'
import ClientsPage from './pages/ClientsPage'
import ClientDetailPage from './pages/ClientDetailPage'
import SchedulePage from './pages/SchedulePage'
import PaymentsPage from './pages/PaymentsPage'
import StatsPage from './pages/StatsPage'
import ClientRequestsPage from './pages/ClientRequestsPage'
import ClientRegisterPage from './pages/ClientRegisterPage'
import ClientPortalPage from './pages/ClientPortalPage'
import ClientReportsPage from './pages/ClientReportsPage'
import NotificationsPage from './pages/NotificationsPage'
import BulkCreatePage from './pages/BulkCreatePage'
import SettingsPage from './pages/SettingsPage'
import PrivacyPage from './pages/PrivacyPage'
import OwnerPage from './pages/OwnerPage'
import './styles/global.css'

function PrivateRoute({ children, allowRoles }) {
  const { user, profile, loading } = useAuth()
  if (loading) return <div className="loading-spinner"><div className="spinner" /></div>
  if (!user) return <Navigate to="/login" replace />
  if (allowRoles && profile && !allowRoles.includes(profile.role)) return <Navigate to="/" replace />
  return children
}

function AppLayout({ children }) {
  return (
    <div className="app-layout">
      <Sidebar />
      <main className="main-content" style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>{children}</main>
    </div>
  )
}

function RootRedirect() {
  const { profile, loading } = useAuth()
  if (loading) return <div className="loading-spinner"><div className="spinner" /></div>
  if (profile?.role === 'client') return <Navigate to="/my-workouts" replace />
  return <Navigate to="/dashboard" replace />
}

// Живёт внутри роутера: отсюда доступны и сессия, и навигация
function Shell() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()

  const lock = useBiometricLock(Boolean(user))

  // Тап по пушу открывает нужный экран
  const handlePushNavigate = useCallback(route => navigate(route), [navigate])
  usePushNotifications(user, handlePushNavigate)

  async function handleSignOut() {
    await signOut()
    navigate('/login', { replace: true })
  }

  return (
    <BiometricGate locked={lock.locked} onUnlock={lock.unlock} onSignOut={handleSignOut}>
      <Routes>
        <Route path="/login" element={<AuthPage />} />
        <Route path="/" element={<PrivateRoute><RootRedirect /></PrivateRoute>} />

        {/* Trainer routes */}
        <Route path="/dashboard" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><DashboardPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/clients" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><ClientsPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/clients/:id" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><ClientDetailPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/schedule" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><SchedulePage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/payments" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><PaymentsPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/stats" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><StatsPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/notifications" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><NotificationsPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/bulk-create" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><BulkCreatePage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/owner" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><OwnerPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/requests" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><ClientRequestsPage /></AppLayout>
          </PrivateRoute>
        } />

        {/* Public registration */}
        <Route path="/register/:trainerId" element={<ClientRegisterPage />} />
        <Route path="/register" element={<ClientRegisterPage />} />

        {/* Публичная политика конфиденциальности — ссылка идёт в App Store Connect */}
        <Route path="/privacy" element={<PrivacyPage />} />

        {/* Client routes */}
        <Route path="/my-workouts" element={
          <PrivateRoute allowRoles={['client']}>
            <AppLayout><ClientPortalPage tab="plan" /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/my-schedule" element={
          <PrivateRoute allowRoles={['client']}>
            <AppLayout><ClientPortalPage tab="schedule" /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/my-stats" element={
          <PrivateRoute allowRoles={['client']}>
            <AppLayout><ClientPortalPage tab="stats" /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/my-reports" element={
          <PrivateRoute allowRoles={['client']}>
            <AppLayout><ClientReportsPage /></AppLayout>
          </PrivateRoute>
        } />
        <Route path="/my-payments" element={
          <PrivateRoute allowRoles={['client']}>
            <AppLayout><ClientPortalPage tab="payments" /></AppLayout>
          </PrivateRoute>
        } />

        {/* Профиль и удаление аккаунта — доступно обеим ролям */}
        <Route path="/settings" element={
          <PrivateRoute>
            <AppLayout><SettingsPage /></AppLayout>
          </PrivateRoute>
        } />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BiometricGate>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </AuthProvider>
  )
}
