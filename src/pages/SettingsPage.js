// src/pages/SettingsPage.js
import { useState, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { useBiometricLock } from '../hooks/useBiometricLock'
import { usePushNotifications } from '../hooks/usePushNotifications'
import { supabase } from '../lib/supabase'
import { tgLink } from '../components/clients/TelegramLinkButton'
import MyDataCard from '../components/settings/MyDataCard'
import UpdateAppCard from '../components/settings/UpdateAppCard'
import {
  Bell, MessageCircle, Send, BarChart2, Trash2, AlertTriangle,
  ChevronRight, ScanFace, Shield, Network, Dumbbell,
} from 'lucide-react'

const DELETE_FUNCTION_URL = `${process.env.REACT_APP_SUPABASE_URL}/functions/v1/delete-account`
const CONFIRM_WORD = 'УДАЛИТЬ'

// Разделы, которые не поместились в нижнюю панель на телефоне
const trainerExtra = [
  { to: '/requests', label: 'Заявки', icon: Bell },
  { to: '/bulk-create', label: 'Доступы', icon: MessageCircle },
  { to: '/notifications', label: 'Бот', icon: Send },
  { to: '/stats', label: 'Статистика', icon: BarChart2 },
  { to: '/my-training', label: 'Мои тренировки', icon: Dumbbell },
]

export default function SettingsPage() {
  const { user, profile, signOut } = useAuth()
  const navigate = useNavigate()

  const bio = useBiometricLock(Boolean(user))
  const push = usePushNotifications(user, null)

  const [modalOpen, setModalOpen] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  const [chatId, setChatId] = useState('')
  const [chatSaved, setChatSaved] = useState(false)

  const isTrainer = profile?.role === 'trainer'
  const [tgCode, setTgCode] = useState(null)

  // Код привязки к Telegram-боту. Лежит в отдельной таблице под RLS;
  // если строки ещё нет (новый тренер) — создаём.
  useEffect(() => {
    if (!isTrainer || !user?.id) return
    ;(async () => {
      let { data } = await supabase.from('tg_trainer_links').select('code').eq('trainer_id', user.id).maybeSingle()
      if (!data) {
        await supabase.from('tg_trainer_links').insert({ trainer_id: user.id })
        ;({ data } = await supabase.from('tg_trainer_links').select('code').eq('trainer_id', user.id).maybeSingle())
      }
      setTgCode(data?.code ?? null)
    })()
  }, [isTrainer, user?.id])

  useEffect(() => {
    setChatId(profile?.telegram_chat_id || '')
  }, [profile])

  async function saveChatId() {
    await supabase
      .from('profiles')
      .update({ telegram_chat_id: chatId.trim() || null })
      .eq('id', user.id)
    setChatSaved(true)
    setTimeout(() => setChatSaved(false), 2500)
  }

  async function toggleBiometric() {
    if (bio.enabled) bio.disable()
    else await bio.enable()
  }

  async function handleDelete() {
    setError('')
    setDeleting(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Сессия истекла. Войдите заново и повторите.')

      const res = await fetch(DELETE_FUNCTION_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
      })

      const payload = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(payload.error || `Сервер ответил ${res.status}`)

      await signOut()
      navigate('/login', { replace: true })
    } catch (e) {
      setError(e.message)
      setDeleting(false)
    }
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Профиль</h1>
          <p className="page-subtitle">Учётная запись и настройки</p>
        </div>
      </div>

      {/* ── Данные аккаунта ───────────────────────────── */}
      <div className="card" style={{ marginBottom: 16 }}>
        <Row label="Имя" value={profile?.full_name || '—'} />
        <div className="divider" />
        <Row label="Email" value={user?.email || '—'} />
        <div className="divider" />
        <Row label="Роль" value={isTrainer ? 'Тренер' : 'Клиент'} />
      </div>

      {/* ── Защита входа ──────────────────────────────── */}
      {bio.available && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <ScanFace size={18} color="var(--accent)" style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 6 }}>Face ID при открытии</div>
              <p style={{ color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.55, marginBottom: 12 }}>
                Приложение запросит подтверждение при запуске и после минуты в фоне.
                Пароль от аккаунта это не заменяет — просто закрывает данные клиентов
                от того, кто взял разблокированный телефон.
              </p>
              <button
                className={bio.enabled ? 'btn btn-secondary' : 'btn btn-primary'}
                onClick={toggleBiometric}
              >
                {bio.enabled ? 'Выключить' : 'Включить'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Уведомления ───────────────────────────────── */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 12 }}>Уведомления</div>

        {push.available && (
          <div style={{ marginBottom: 18 }}>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.55, marginBottom: 10 }}>
              Пуши на этот iPhone: {push.permission === 'granted'
                ? 'включены'
                : push.permission === 'denied'
                  ? 'запрещены в настройках iOS'
                  : 'не подключены'}
            </p>
            {push.permission !== 'granted' && (
              <button className="btn btn-secondary" onClick={push.register}>
                <Bell size={15} /> Разрешить уведомления
              </button>
            )}
          </div>
        )}

        {isTrainer && (
          <>
            {tgLink('t', tgCode) && (
              <div style={{ marginBottom: 16 }}>
                <a className="btn btn-primary" href={tgLink('t', tgCode)} target="_blank" rel="noreferrer">
                  {profile?.telegram_chat_id ? 'Переподключить Telegram-бота' : 'Подключить Telegram-бота'}
                </a>
                <p style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 8, lineHeight: 1.5 }}>
                  Откроется бот — нажмите «Start», чат привяжется сам. Каждое утро
                  будет приходить план на день.
                </p>
              </div>
            )}
            <label className="form-label">Chat ID в Telegram</label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="form-input"
                value={chatId}
                onChange={e => setChatId(e.target.value)}
                placeholder="366687870"
                style={{ flex: 1 }}
              />
              <button className="btn btn-secondary" onClick={saveChatId}>
                {chatSaved ? 'Сохранено' : 'Сохранить'}
              </button>
            </div>
            <p style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 8, lineHeight: 1.5 }}>
              Узнать свой ID можно у бота @userinfobot. Оставьте пустым — уведомления
              будут приходить только пушем.
            </p>
          </>
        )}
      </div>

      {/* ── Мои данные: что видит владелец сети ───────── */}
      {isTrainer && !profile?.is_owner && <MyDataCard userId={user?.id} />}

      {/* ── Разделы, скрытые на телефоне ──────────────── */}
      {isTrainer && (
        <div className="card" style={{ marginBottom: 16, padding: 0, overflow: 'hidden' }}>
          {(profile?.is_owner ? [...trainerExtra, { to: '/owner', label: 'Сеть', icon: Network }] : trainerExtra).map(({ to, label, icon: Icon }, i) => (
            <Link
              key={to}
              to={to}
              style={{
                display: 'flex', alignItems: 'center', gap: 12,
                padding: '14px 16px', textDecoration: 'none',
                color: 'var(--text-primary)', fontSize: 14,
                borderTop: i === 0 ? 'none' : '1px solid var(--border)',
              }}
            >
              <Icon size={17} color="var(--text-secondary)" />
              <span style={{ flex: 1 }}>{label}</span>
              <ChevronRight size={16} color="var(--text-muted)" />
            </Link>
          ))}
        </div>
      )}

      {/* ── Обновление приложения ─────────────────────── */}
      <UpdateAppCard />

      {/* ── Политика конфиденциальности ───────────────── */}
      <Link
        to="/privacy"
        className="card"
        style={{
          display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16,
          textDecoration: 'none', color: 'var(--text-primary)', fontSize: 14,
        }}
      >
        <Shield size={17} color="var(--text-secondary)" />
        <span style={{ flex: 1 }}>Политика конфиденциальности</span>
        <ChevronRight size={16} color="var(--text-muted)" />
      </Link>

      {/* ── Удаление аккаунта ─────────────────────────── */}
      <div className="card" style={{ borderColor: 'rgba(239, 68, 68, 0.3)' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
          <AlertTriangle size={18} color="var(--danger)" style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 6 }}>Удалить аккаунт</div>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.55 }}>
              {isTrainer && !profile?.is_owner
                ? 'Аккаунт и все ваши данные в CRM удаляются навсегда: карточки клиентов, программы, расписание, оплаты и статистика. Клиенты потеряют доступ к своим планам. Копия этих данных остаётся у владельца сети (только для просмотра) — см. «Мои данные».'
                : isTrainer
                ? 'Аккаунт и все связанные данные удаляются навсегда: карточки клиентов, программы, расписание, оплаты и статистика. Клиенты потеряют доступ к своим планам. Восстановить это нельзя.'
                : 'Аккаунт удаляется навсегда, доступ к программам и расписанию пропадёт. Тренер сохранит обезличенную запись о занятиях для своей отчётности — без вашего имени, телефона и email.'}
            </p>
          </div>
        </div>
        <button className="btn btn-danger" onClick={() => setModalOpen(true)}>
          <Trash2 size={15} /> Удалить аккаунт
        </button>
      </div>

      {/* ── Подтверждение ─────────────────────────────── */}
      {modalOpen && (
        <div className="modal-overlay" onClick={() => !deleting && setModalOpen(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Удалить аккаунт навсегда?</h2>
            </div>

            <p style={{ color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.55, marginBottom: 18 }}>
              Отменить это действие нельзя. Чтобы подтвердить, введите{' '}
              <b style={{ color: 'var(--text-primary)' }}>{CONFIRM_WORD}</b>.
            </p>

            <div className="form-group">
              <input
                className="form-input"
                value={confirmText}
                onChange={e => setConfirmText(e.target.value)}
                placeholder={CONFIRM_WORD}
                autoFocus
                disabled={deleting}
              />
            </div>

            {error && (
              <p style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 12 }}>{error}</p>
            )}

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setModalOpen(false)} disabled={deleting}>
                Отмена
              </button>
              <button
                className="btn btn-danger"
                onClick={handleDelete}
                disabled={deleting || confirmText.trim() !== CONFIRM_WORD}
              >
                {deleting ? 'Удаляем…' : 'Удалить навсегда'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Row({ label, value }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '4px 0' }}>
      <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{label}</span>
      <span style={{ fontSize: 14, fontWeight: 500, textAlign: 'right', wordBreak: 'break-word' }}>{value}</span>
    </div>
  )
}
