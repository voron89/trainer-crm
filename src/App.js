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
import ChatsPage from './pages/ChatsPage'
import SchedulePage from './pages/SchedulePage'
import PaymentsPage from './pages/PaymentsPage'
import StatsPage from './pages/StatsPage'
import MyTrainingPage from './pages/MyTrainingPage'
import ClientRequestsPage from './pages/ClientRequestsPage'
import ClientRegisterPage from './pages/ClientRegisterPage'
import ClientPortalPage from './pages/ClientPortalPage'
import ClientReportsPage from './pages/ClientReportsPage'
import NotificationsPage from './pages/NotificationsPage'
import BulkCreatePage from './pages/BulkCreatePage'
import SettingsPage from './pages/SettingsPage'
import PrivacyPage from './pages/PrivacyPage'
import OwnerPage from './pages/OwnerPage'
import { LiveCoachingProvider, useCoaching } from './coaching/store'
import CoachingShell, { MorePage } from './coaching/Shell'
import HomePage from './coaching/HomePage'
import TrainingPage, { SessionPage } from './coaching/TrainingPage'
import NutritionPage from './coaching/NutritionPage'
import HealthPage from './coaching/HealthPage'
import ProgressPage from './coaching/ProgressPage'
import ChatPage from './coaching/ChatPage'
import ClientSchedule from './coaching/SchedulePage'
import { PaymentsPage as CoachingPayments, ReportsPage as CoachingReports } from './coaching/CoachPages'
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

// Кабинет клиента — src/coaching. Прежний экран из children остаётся тем,
// чей аккаунт тренер ещё не привязал к карточке
function ClientScreen({ page, children }) {
  const { loading, client, error, reload } = useCoaching()
  if (loading) return <div className="loading-spinner"><div className="spinner" /></div>
  if (error) return (
    <AppLayout><div className="page-container"><div className="empty-state">
      <p>Кабинет не загрузился. Проверьте интернет.</p>
      <button className="btn btn-primary" onClick={reload}>Повторить</button>
    </div></div></AppLayout>
  )
  return client ? <CoachingShell>{page}</CoachingShell> : children
}

const toPlan = <Navigate to="/my-workouts" replace />

function RootRedirect() {
  const { profile, loading } = useAuth()
  if (loading) return <div className="loading-spinner"><div className="spinner" /></div>
  if (profile?.role === 'client') return <Navigate to="/my-home" replace />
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
        <Route path="/chats" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><ChatsPage /></AppLayout>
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
        <Route path="/my-training" element={
          <PrivateRoute allowRoles={['trainer']}>
            <AppLayout><MyTrainingPage /></AppLayout>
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
        <Route path="/my-home" element={
          <PrivateRoute allowRoles={['client']}><ClientScreen page={<HomePage />}>{toPlan}</ClientScreen></PrivateRoute>
        } />
        <Route path="/my-session" element={
          <PrivateRoute allowRoles={['client']}><ClientScreen page={<SessionPage />}>{toPlan}</ClientScreen></PrivateRoute>
        } />
        <Route path="/my-nutrition" element={
          <PrivateRoute allowRoles={['client']}><ClientScreen page={<NutritionPage />}>{toPlan}</ClientScreen></PrivateRoute>
        } />
        <Route path="/my-health" element={
          <PrivateRoute allowRoles={['client']}><ClientScreen page={<HealthPage />}>{toPlan}</ClientScreen></PrivateRoute>
        } />
        <Route path="/my-chat" element={
          <PrivateRoute allowRoles={['client']}><ClientScreen page={<ChatPage />}>{toPlan}</ClientScreen></PrivateRoute>
        } />
        <Route path="/my-more" element={
          <PrivateRoute allowRoles={['client']}><ClientScreen page={<MorePage />}>{toPlan}</ClientScreen></PrivateRoute>
        } />
        <Route path="/my-workouts" element={
          <PrivateRoute allowRoles={['client']}>
            <ClientScreen page={<TrainingPage />}><AppLayout><ClientPortalPage tab="plan" /></AppLayout></ClientScreen>
          </PrivateRoute>
        } />
        <Route path="/my-schedule" element={
          <PrivateRoute allowRoles={['client']}>
            <ClientScreen page={<ClientSchedule />}><AppLayout><ClientPortalPage tab="schedule" /></AppLayout></ClientScreen>
          </PrivateRoute>
        } />
        <Route path="/my-stats" element={
          <PrivateRoute allowRoles={['client']}>
            <ClientScreen page={<ProgressPage />}><AppLayout><ClientPortalPage tab="stats" /></AppLayout></ClientScreen>
          </PrivateRoute>
        } />
        <Route path="/my-reports" element={
          <PrivateRoute allowRoles={['client']}>
            <ClientScreen page={<CoachingReports />}><AppLayout><ClientReportsPage /></AppLayout></ClientScreen>
          </PrivateRoute>
        } />
        <Route path="/my-payments" element={
          <PrivateRoute allowRoles={['client']}>
            <ClientScreen page={<CoachingPayments />}><AppLayout><ClientPortalPage tab="payments" /></AppLayout></ClientScreen>
          </PrivateRoute>
        } />

        {/* Профиль и удаление аккаунта — доступно обеим ролям */}
        <Route path="/settings" element={
          <PrivateRoute>
            <ClientScreen page={<SettingsPage />}><AppLayout><SettingsPage /></AppLayout></ClientScreen>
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
      <LiveCoachingProvider>
        <BrowserRouter>
          <Shell />
        </BrowserRouter>
      </LiveCoachingProvider>
    </AuthProvider>
  )
}
