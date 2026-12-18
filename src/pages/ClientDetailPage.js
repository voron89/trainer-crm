// src/pages/ClientDetailPage.js
import { useState, useEffect, useCallback } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { unreadFrom } from '../lib/chat'
import { useClients } from '../hooks/useClients'
import { usePayments } from '../hooks/usePayments'
import { usePrograms } from '../hooks/usePrograms'
import { useStats } from '../hooks/useStats'
import { useSchedule } from '../hooks/useSchedule'
import { ArrowLeft, Edit, Trash2, Plus, Phone, MessageCircle, Target } from 'lucide-react'
import { GOAL_LABELS, STATUS_LABELS } from '../types'
import ClientTypeBadge from '../components/clients/ClientTypeBadge'
import { format } from 'date-fns'
import ClientModal from '../components/clients/ClientModal'
import PaymentsTab from '../components/payments/PaymentsTab'
import ProgramsTab from '../components/programs/ProgramsTab'
import StatsTab from '../components/stats/StatsTab'
import ScheduleTab from '../components/schedule/ScheduleTab'
import TelegramLinkButton from '../components/clients/TelegramLinkButton'
import ReportList from '../components/reports/ReportList'
import DiaryPanel from '../components/clients/DiaryPanel'
import { TrainerChat } from './ChatsPage'

const TABS = [
  { id: 'reports', label: 'Отчёты' },
  { id: 'chat', label: 'Чат' },
  { id: 'diary', label: 'Дневник' },
  { id: 'programs', label: 'Программы' },
  { id: 'schedule', label: 'Расписание' },
  { id: 'payments', label: 'Оплаты' },
  { id: 'stats', label: 'Статистика' },
]

const STATUS_COLOR = { active: 'var(--success)', pause: 'var(--warning)', finished: 'var(--text-muted)' }

export default function ClientDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { clients, updateClient, deleteClient, loading } = useClients()
  const { balance } = usePayments(id)
  const [params] = useSearchParams()
  const [activeTab, setActiveTab] = useState(params.get('tab') || null)
  const [unseen, setUnseen] = useState(0)
  const [showEdit, setShowEdit] = useState(false)

  const client = clients.find(c => c.id === id)
  const coaching = client?.client_type === 'online_coaching'
  // На ведении главное — отчёты, в зале — программа; расписания на ведении нет
  const tabs = coaching ? TABS.filter(t => t.id !== 'schedule') : [...TABS.slice(3), ...TABS.slice(0, 3)]

  // Онлайн-ведение открывается на отчётах, остальные — на программах
  useEffect(() => {
    if (client && !activeTab) setActiveTab(coaching ? 'reports' : 'programs')
  }, [client, coaching, activeTab])

  // Счётчик непросмотренных отчётов на вкладке
  useEffect(() => {
    supabase.from('client_reports').select('id', { count: 'exact', head: true })
      .eq('client_id', id).is('seen_at', null)
      .then(({ count }) => setUnseen(count || 0))
  }, [id])
  // ...и непрочитанных сообщений; открытый чат сам отмечает их прочитанными
  const [unread, setUnread] = useState(0)
  useEffect(() => {
    const load = () => unreadFrom(id).then(setUnread).catch(() => {})
    load()
    window.addEventListener('chat-change', load)
    return () => window.removeEventListener('chat-change', load)
  }, [id])
  const onUnseen = useCallback(n => setUnseen(n), [])

  if (loading) return <div className="loading-spinner"><div className="spinner" /></div>
  if (!client) return (
    <div className="page-container">
      <button className="btn btn-ghost" onClick={() => navigate('/clients')}><ArrowLeft size={16} /> Назад</button>
      <div className="empty-state" style={{ marginTop: 40 }}><p>Клиент не найден</p></div>
    </div>
  )

  async function handleUpdate(data) {
    const { error } = await updateClient(id, data)
    if (!error) setShowEdit(false)
    return { error }
  }

  async function handleDelete() {
    if (!window.confirm('Удалить клиента? Это действие нельзя отменить.')) return
    const { error } = await deleteClient(id)
    if (!error) navigate('/clients')
  }

  const initials = client.full_name?.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()

  return (
    <div className="page-container">
      {/* Back */}
      <button className="btn btn-ghost" style={{ marginBottom: 20 }} onClick={() => navigate('/clients')}>
        <ArrowLeft size={16} /> К списку клиентов
      </button>

      {/* Header card */}
      <div className="card" style={{ marginBottom: 24 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, flexWrap: 'wrap' }}>
          <div className="avatar avatar-lg" style={{ width: 80, height: 80, fontSize: 28 }}>
            {client.avatar_url ? <img src={client.avatar_url} alt="" /> : initials}
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
              <h1 style={{ fontSize: 22, fontWeight: 700 }}>{client.full_name}</h1>
              <span style={{ fontSize: 12, padding: '3px 10px', borderRadius: 20, background: 'var(--bg-input)', color: STATUS_COLOR[client.status] }}>
                ● {STATUS_LABELS[client.status]}
              </span>
              <ClientTypeBadge type={client.client_type} style={{ fontSize: 12, padding: '3px 10px' }} />
            </div>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 12 }}>
              {client.goal && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--accent)' }}>
                  <Target size={13} /> {GOAL_LABELS[client.goal]}
                </div>
              )}
              {client.phone && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text-secondary)' }}>
                  <Phone size={13} /> {client.phone}
                </div>
              )}
              {client.email && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text-secondary)' }}>
                  <MessageCircle size={13} /> {client.email}
                </div>
              )}
              {client.client_type === 'online_training' && client.meeting_link && (
                <a href={client.meeting_link} target="_blank" rel="noreferrer"
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--accent)' }}>
                  💻 Ссылка на созвон
                </a>
              )}
            </div>
            {client.notes && (
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', background: 'var(--bg-input)', padding: '8px 12px', borderRadius: 'var(--radius-sm)', maxWidth: 500 }}>
                {client.notes}
              </p>
            )}
          </div>

          {/* Balance badge */}
          <div style={{ background: 'var(--accent-muted)', border: '1px solid var(--accent)', borderRadius: 'var(--radius-sm)', padding: '12px 16px', textAlign: 'center', minWidth: 120 }}>
            {client.client_type === 'online_coaching' ? (
              <>
                <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--accent)' }}>
                  {balance?.coaching_until ? format(new Date(balance.coaching_until + 'T00:00:00'), 'dd.MM') : '—'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {balance?.coaching_until ? 'ведение оплачено до' : 'ведение не оплачено'}
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--accent)' }}>{balance?.sessions_remaining ?? 0}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>тренировок осталось</div>
              </>
            )}
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <TelegramLinkButton client={client} />
            <button className="btn-icon" onClick={() => setShowEdit(true)} title="Редактировать"><Edit size={15} /></button>
            <button className="btn-icon" onClick={handleDelete} title="Удалить" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="tabs">
        {tabs.map(t => (
          <button key={t.id} className={`tab-btn ${activeTab === t.id ? 'active' : ''}`} onClick={() => setActiveTab(t.id)}>
            {t.label}
            {t.id === 'chat' && unread > 0 && <span className="ch-badge" style={{ marginLeft: 6 }}>{unread}</span>}
            {t.id === 'reports' && unseen > 0 && (
              <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, background: 'var(--accent)', color: 'white', borderRadius: 10, padding: '1px 7px' }}>{unseen}</span>
            )}
          </button>
        ))}
      </div>

      {activeTab === 'reports' && <ReportList clientId={id} mode="trainer" client={client} onUnseenChange={onUnseen} />}
      {activeTab === 'chat' && <div className="cht-main cht-tab"><TrainerChat clientId={id} reachable={Boolean(client.profile_id || client.telegram_chat_id)} /></div>}
      {activeTab === 'diary' && <DiaryPanel clientId={id} />}
      {activeTab === 'programs' && <ProgramsTab clientId={id} clientName={client.full_name} />}
      {activeTab === 'schedule' && <ScheduleTab clientId={id} />}
      {activeTab === 'payments' && <PaymentsTab clientId={id} client={client} />}
      {activeTab === 'stats' && <StatsTab clientId={id} />}

      {showEdit && <ClientModal client={client} onClose={() => setShowEdit(false)} onSave={handleUpdate} />}
    </div>
  )
}
