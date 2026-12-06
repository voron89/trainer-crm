// src/pages/OwnerPage.js
//
// Панель владельца сети. Только чтение: изменить данные тренеров нельзя
// (в базе у владельца есть только SELECT-политики).
//   • Тренеры — статистика каждого тренера (только то, что тренер разрешил
//     в «Мои данные»; данные приходят из rpc owner_network, миграция 10)
//   • База клиентов — архив всех клиентов всех тренеров (тренерам недоступен)
//   • Приглашения — ссылки для регистрации новых тренеров
import { useState, useEffect, useMemo } from 'react'
import { format, startOfMonth, endOfMonth, subMonths, startOfYear } from 'date-fns'
import { ru } from 'date-fns/locale'
import { Users, Database, UserPlus, Copy, Check, X, Download, Search, EyeOff, Send } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { PUBLIC_URL, TRAINER_GUIDE_URL } from '../lib/publicUrl'
import { useAuth } from '../hooks/useAuth'
import { CLIENT_TYPE_LABELS, STATUS_LABELS } from '../types'
import ClientTypeBadge from '../components/clients/ClientTypeBadge'

const TABS = [
  { id: 'trainers', label: 'Тренеры', icon: Users },
  { id: 'archive', label: 'База клиентов', icon: Database },
  { id: 'invites', label: 'Приглашения', icon: UserPlus },
]

// Журнал просмотров: тренер видит, когда владелец открывал его данные (миграция 09)
const logView = (action, trainers, client = null) => {
  const ids = [...new Set(trainers.filter(Boolean))]
  if (ids.length) supabase.rpc('log_owner_view', { p_action: action, p_trainers: ids, p_client: client }).then(() => {})
}

const money = n => `${Math.round(n || 0).toLocaleString('ru-RU')} грн`
const inRange = (d, a, b) => { const x = new Date(d); return x >= a && x <= b }

export default function OwnerPage() {
  const { profile } = useAuth()
  const [tab, setTab] = useState('trainers')

  if (!profile?.is_owner) {
    return <div className="page-container"><div className="empty-state"><p>Раздел доступен только владельцу</p></div></div>
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Сеть</h1>
          <p className="page-subtitle">Тренеры, их статистика и общая база клиентов. Только просмотр.</p>
        </div>
      </div>

      <div className="tabs" style={{ display: 'flex', gap: 6, marginBottom: 20, flexWrap: 'wrap' }}>
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={tab === t.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}>
            <t.icon size={14} /> {t.label}
          </button>
        ))}
      </div>

      {tab === 'trainers' && <TrainersTab />}
      {tab === 'archive' && <ArchiveTab />}
      {tab === 'invites' && <InvitesTab ownerId={profile.id} />}
    </div>
  )
}

// ─── Тренеры ─────────────────────────────────────────────────────────────

// Что тренер разрешил показывать владельцу (миграция 10)
const VIS_LABELS = {
  stats: 'статистика', clients: 'клиенты', contacts: 'контакты', notes: 'заметки',
  payments: 'оплаты', schedule: 'тренировки', programs: 'программы',
}

function TrainersTab() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null)

  useEffect(() => {
    supabase.rpc('owner_network').then(({ data: d, error: e }) => {
      if (e) { setError(e.message); setData([]); return }
      setData(d || [])
      const ids = k => (d || []).filter(t => t.visible?.[k]).map(t => t.id)
      logView('stats', ids('stats'))
      logView('clients', ids('clients'))
    })
  }, [])

  const rows = useMemo(() => {
    if (!data) return []
    const now = new Date()
    const mStart = startOfMonth(now), mEnd = endOfMonth(now)
    const pStart = startOfMonth(subMonths(now, 1)), pEnd = endOfMonth(subMonths(now, 1))
    const yStart = startOfYear(now)
    return data.map(t => {
      if (!t.stats) return { ...t }
      const pay = t.stats.payments || [], ses = t.stats.sessions || [], cl = t.stats.clients || []
      const sum = (l, k = 'amount') => l.reduce((a, p) => a + Number(p[k] || 0), 0)
      const monthPay = pay.filter(p => inRange(p.payment_date, mStart, mEnd))
      const yearPay = pay.filter(p => new Date(p.payment_date) >= yStart)
      return {
        ...t,
        active: cl.filter(c => c.status === 'active').length,
        byType: Object.keys(CLIENT_TYPE_LABELS).map(k => ({
          type: k, n: cl.filter(c => c.client_type === k && c.status === 'active').length,
        })),
        month: sum(monthPay),
        monthRent: sum(monthPay, 'rent'),
        prevMonth: sum(pay.filter(p => inRange(p.payment_date, pStart, pEnd))),
        year: sum(yearPay),
        yearRent: sum(yearPay, 'rent'),
        doneMonth: ses.filter(s => s.status === 'completed' && inRange(s.scheduled_at, mStart, mEnd)).length,
        plannedMonth: ses.filter(s => s.status === 'planned' && inRange(s.scheduled_at, mStart, mEnd)).length,
        missedMonth: ses.filter(s => s.status === 'missed' && inRange(s.scheduled_at, mStart, mEnd)).length,
      }
    })
  }, [data])

  if (!data) return <div className="loading-spinner"><div className="spinner" /></div>

  const withStats = rows.filter(r => r.stats)
  const total = withStats.reduce((a, r) => ({
    active: a.active + r.active, month: a.month + r.month, year: a.year + r.year,
    net: a.net + r.month - r.monthRent, done: a.done + r.doneMonth,
  }), { active: 0, month: 0, year: 0, net: 0, done: 0 })
  const hiddenStats = rows.length - withStats.length

  return (
    <>
      {error && <div className="card" style={{ color: 'var(--danger)', marginBottom: 12, fontSize: 13 }}>Не удалось загрузить: {error}</div>}

      <div className="stats-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 12, marginBottom: 8 }}>
        <Stat label="Тренеров" value={rows.length} />
        <Stat label="Активных клиентов" value={total.active} />
        <Stat label="Доход за месяц" value={money(total.month)} />
        <Stat label="Чистыми за месяц" value={money(total.net)} hint="минус аренда зала" />
        <Stat label="Доход за год" value={money(total.year)} />
        <Stat label="Тренировок за месяц" value={total.done} />
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 20 }}>
        {hiddenStats > 0
          ? `Итоги без ${hiddenStats} ${hiddenStats === 1 ? 'тренера, который скрыл' : 'тренеров, которые скрыли'} статистику.`
          : 'Каждый тренер сам выбирает, что вам видно (Профиль → Мои данные).'}
      </div>

      {rows.map(r => {
        const hidden = Object.entries(r.visible || {}).filter(([, v]) => !v).map(([k]) => VIS_LABELS[k])
        return (
          <div key={r.id} className="card" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', cursor: 'pointer' }}
              onClick={() => setOpen(open === r.id ? null : r.id)}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="avatar" style={{ width: 38, height: 38 }}>{r.full_name?.slice(0, 1)}</div>
                <div>
                  <div style={{ fontWeight: 600 }}>{r.full_name}{r.is_owner && <span style={{ fontSize: 11, color: 'var(--accent)', marginLeft: 8 }}>владелец</span>}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    с {format(new Date(r.created_at), 'd MMM yyyy', { locale: ru })} · {r.bot ? 'бот подключён' : 'бот не подключён'}
                  </div>
                  {hidden.length > 0 && (
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                      <EyeOff size={11} style={{ verticalAlign: -1 }} /> скрыто тренером: {hidden.join(', ')}
                    </div>
                  )}
                </div>
              </div>
              {r.stats ? (
                <div style={{ display: 'flex', gap: 18, fontSize: 13, flexWrap: 'wrap' }}>
                  <Mini label="активных" value={r.active} />
                  <Mini label="месяц" value={money(r.month)} />
                  <Mini label="чистыми" value={money(r.month - r.monthRent)} />
                  <Mini label="тренировок" value={`${r.doneMonth} / ${r.doneMonth + r.plannedMonth}`} />
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>статистика скрыта</div>
              )}
            </div>

            {open === r.id && (
              <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                {r.stats && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10, marginBottom: 14 }}>
                    <Stat small label="Прошлый месяц" value={money(r.prevMonth)} />
                    <Stat small label="Аренда за месяц" value={money(r.monthRent)} />
                    <Stat small label="Доход за год" value={money(r.year)} />
                    <Stat small label="Чистыми за год" value={money(r.year - r.yearRent)} />
                    <Stat small label="Пропущено в месяце" value={r.missedMonth} />
                    {r.byType.map(t => <Stat small key={t.type} label={CLIENT_TYPE_LABELS[t.type]} value={`${t.n} акт.`} />)}
                  </div>
                )}
                {r.clients ? (
                  <div style={{ overflowX: 'auto' }}>
                    <table className="table" style={{ width: '100%', fontSize: 13 }}>
                      <thead><tr>
                        <th>Клиент</th><th>Тип</th><th>Статус</th>
                        {r.visible.contacts && <th>Контакты</th>}
                        {r.visible.notes && <th>Цель</th>}
                        {r.visible.payments && <th>Оплачено</th>}
                        {r.visible.schedule && <th>Трен.</th>}
                        {r.visible.programs && <th>Программы</th>}
                        <th>С</th>
                      </tr></thead>
                      <tbody>
                        {r.clients.map(c => (
                          <tr key={c.id}>
                            <td>{c.full_name}</td>
                            <td><ClientTypeBadge type={c.client_type} /></td>
                            <td>{STATUS_LABELS[c.status] || c.status}</td>
                            {r.visible.contacts && <td style={{ fontSize: 12 }}>{[c.phone, c.email].filter(Boolean).join(' · ') || '—'}</td>}
                            {r.visible.notes && <td style={{ fontSize: 12 }}>{c.goal || '—'}</td>}
                            {r.visible.payments && <td>{money(c.paid)}{c.last_payment && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>посл. {format(new Date(c.last_payment), 'dd.MM.yy')}</div>}</td>}
                            {r.visible.schedule && <td>{c.done}{c.next_session && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>след. {format(new Date(c.next_session), 'dd.MM HH:mm')}</div>}</td>}
                            {r.visible.programs && <td style={{ fontSize: 12 }}>{(c.programs || []).join(', ') || '—'}</td>}
                            <td>{format(new Date(c.created_at), 'dd.MM.yy')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Тренер скрыл список клиентов.</div>
                )}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

// ─── База клиентов (архив) ───────────────────────────────────────────────

function ArchiveTab() {
  const [rows, setRows] = useState(null)
  const [trainers, setTrainers] = useState([])
  const [q, setQ] = useState('')
  const [trainer, setTrainer] = useState('all')
  const [showDeleted, setShowDeleted] = useState(true)
  const [open, setOpen] = useState(null)

  useEffect(() => {
    Promise.all([
      supabase.from('owner_archive').select('entity, entity_id, trainer_id, client_id, data, created_at, deleted_at'),
      supabase.from('profiles').select('id, full_name').eq('role', 'trainer'),
    ]).then(([a, t]) => {
      setRows(a.data || []); setTrainers(t.data || [])
      logView('clients', (a.data || []).filter(r => r.entity === 'clients').map(r => r.trainer_id))
    })
  }, [])

  const clients = useMemo(() => {
    if (!rows) return []
    const trainerName = id => trainers.find(t => t.id === id)?.full_name || '—'
    return rows.filter(r => r.entity === 'clients').map(r => {
      const pays = rows.filter(x => x.entity === 'payments' && x.client_id === r.entity_id && x.data.status === 'paid')
      return {
        id: r.entity_id, ...r.data,
        trainer_id: r.trainer_id, trainer: trainerName(r.trainer_id),
        deleted_at: r.deleted_at, archived_at: r.created_at,
        paid: pays.reduce((a, p) => a + Number(p.data.amount || 0), 0),
        payCount: pays.length,
        sessions: rows.filter(x => x.entity === 'schedule' && x.client_id === r.entity_id).length,
      }
    }).sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''))
  }, [rows, trainers])

  const list = clients.filter(c =>
    (trainer === 'all' || c.trainer_id === trainer) &&
    (showDeleted || !c.deleted_at) &&
    (!q || [c.full_name, c.phone, c.email, c.telegram].join(' ').toLowerCase().includes(q.toLowerCase())))

  function exportCsv() {
    logView('export', list.map(c => c.trainer_id))
    const cols = ['full_name', 'phone', 'email', 'telegram', 'trainer', 'client_type', 'status', 'goal', 'created_at', 'paid', 'payCount', 'sessions', 'deleted_at']
    const head = ['Имя', 'Телефон', 'Email', 'Telegram', 'Тренер', 'Тип', 'Статус', 'Цель', 'Добавлен', 'Оплачено, грн', 'Оплат', 'Тренировок', 'Удалён у тренера']
    const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`
    const csv = [head.map(esc).join(';'), ...list.map(c => cols.map(k => esc(
      k === 'client_type' ? CLIENT_TYPE_LABELS[c[k] || 'gym'] : k === 'status' ? (STATUS_LABELS[c[k]] || c[k]) : c[k]
    )).join(';'))].join('\n')
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url; a.download = `clients-${format(new Date(), 'yyyy-MM-dd')}.csv`; a.click()
    URL.revokeObjectURL(url)
  }

  if (!rows) return <div className="loading-spinner"><div className="spinner" /></div>

  return (
    <>
      <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
          <Search size={14} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input className="form-input" style={{ paddingLeft: 34 }} placeholder="Имя, телефон, email, Telegram"
            value={q} onChange={e => setQ(e.target.value)} />
        </div>
        <select className="form-select" style={{ width: 180 }} value={trainer} onChange={e => setTrainer(e.target.value)}>
          <option value="all">Все тренеры</option>
          {trainers.map(t => <option key={t.id} value={t.id}>{t.full_name}</option>)}
        </select>
        <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center', color: 'var(--text-secondary)' }}>
          <input type="checkbox" checked={showDeleted} onChange={e => setShowDeleted(e.target.checked)} /> удалённые у тренеров
        </label>
        <button className="btn btn-secondary btn-sm" onClick={exportCsv}><Download size={14} /> Excel (CSV)</button>
      </div>

      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
        {list.length} из {clients.length} клиентов. Копия сохраняется автоматически и не удаляется, если тренер удалил клиента.
      </div>

      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="table" style={{ width: '100%', fontSize: 13 }}>
          <thead><tr><th>Клиент</th><th>Тренер</th><th>Тип</th><th>Статус</th><th>Контакты</th><th>Оплачено</th><th>Трен.</th></tr></thead>
          <tbody>
            {list.map(c => (
              <tr key={c.id} onClick={() => setOpen(c)} style={{ cursor: 'pointer', opacity: c.deleted_at ? 0.55 : 1 }}>
                <td>{c.full_name}{c.deleted_at && <span style={{ fontSize: 11, color: 'var(--danger)', marginLeft: 6 }}>удалён</span>}</td>
                <td>{c.trainer}</td>
                <td><ClientTypeBadge type={c.client_type} /></td>
                <td>{STATUS_LABELS[c.status] || c.status}</td>
                <td style={{ fontSize: 12 }}>{[c.phone, c.telegram, c.email].filter(Boolean).join(' · ') || '—'}</td>
                <td>{money(c.paid)}</td>
                <td>{c.sessions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {open && <ArchiveClient client={open} rows={rows} onClose={() => setOpen(null)} />}
    </>
  )
}

function ArchiveClient({ client, rows, onClose }) {
  useEffect(() => { logView('client_card', [client.trainer_id], client.id) }, [client.id, client.trainer_id])
  const of = entity => rows.filter(r => r.entity === entity && r.client_id === client.id)
  const pays = of('payments').map(r => r.data).sort((a, b) => (b.payment_date || '').localeCompare(a.payment_date || ''))
  const sessions = of('schedule').map(r => r.data).sort((a, b) => (b.scheduled_at || '').localeCompare(a.scheduled_at || ''))
  const programs = of('training_programs').map(p => ({
    ...p.data, deleted_at: p.deleted_at,
    workouts: of('workouts').filter(w => w.data.program_id === p.entity_id)
      .sort((a, b) => (a.data.order_index ?? 0) - (b.data.order_index ?? 0))
      .map(w => ({
        ...w.data,
        exercises: of('exercises').filter(e => e.data.workout_id === w.entity_id)
          .sort((a, b) => (a.data.order_index ?? 0) - (b.data.order_index ?? 0))
          .map(e => ({
            ...e.data,
            sets: of('exercise_sets').filter(s => s.data.exercise_id === e.entity_id)
              .map(s => s.data).sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0)),
          })),
      })),
  }))

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 720 }}>
        <div className="modal-header">
          <h2 className="modal-title">{client.full_name}</h2>
          <button className="btn-icon" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.8, marginBottom: 14 }}>
          Тренер: <strong>{client.trainer}</strong> · {CLIENT_TYPE_LABELS[client.client_type || 'gym']} · {STATUS_LABELS[client.status] || client.status}<br />
          {[client.phone, client.telegram, client.email].filter(Boolean).join(' · ')}
          {client.notes && <><br />Заметки: {client.notes}</>}
          {client.deleted_at && <><br /><span style={{ color: 'var(--danger)' }}>Удалён у тренера {format(new Date(client.deleted_at), 'dd.MM.yyyy')}</span></>}
        </div>

        <h3 style={{ fontSize: 14, fontWeight: 600, margin: '10px 0' }}>Оплаты ({pays.length})</h3>
        {pays.length ? pays.map((p, i) => (
          <div key={i} style={{ fontSize: 13, display: 'flex', gap: 12, padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
            <span style={{ width: 90 }}>{p.payment_date}</span>
            <span style={{ width: 110, fontWeight: 600 }}>{money(p.amount)}</span>
            <span style={{ color: 'var(--text-muted)' }}>{p.period_end ? `ведение до ${p.period_end}` : p.package_size ? `${p.package_size} тр.` : ''} · {p.status}</span>
          </div>
        )) : <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>нет</div>}

        <h3 style={{ fontSize: 14, fontWeight: 600, margin: '16px 0 10px' }}>Тренировки ({sessions.length})</h3>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', maxHeight: 120, overflowY: 'auto' }}>
          {sessions.map((s, i) => (
            <span key={i} style={{ display: 'inline-block', marginRight: 10 }}>
              {format(new Date(s.scheduled_at), 'dd.MM.yy HH:mm')} {s.status === 'completed' ? '✓' : s.status === 'missed' ? '✗' : ''}
            </span>
          ))}
        </div>

        <h3 style={{ fontSize: 14, fontWeight: 600, margin: '16px 0 10px' }}>Программы ({programs.length})</h3>
        {programs.map((p, pi) => (
          <div key={pi} style={{ marginBottom: 12, border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}{p.deleted_at && <span style={{ color: 'var(--danger)', fontSize: 11 }}> (удалена)</span>}</div>
            {p.workouts.map((w, wi) => (
              <div key={wi} style={{ marginTop: 8 }}>
                <div style={{ fontSize: 13, color: 'var(--accent)' }}>{w.name}</div>
                {w.exercises.map((e, ei) => (
                  <div key={ei} style={{ fontSize: 12, color: 'var(--text-secondary)', paddingLeft: 10 }}>
                    • {e.name}: {e.sets.map(s => `${s.planned_weight ?? 'св'}×${(s.actual_reps_log || []).join(',') || s.planned_reps || '—'}`).join(', ')}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Приглашения ─────────────────────────────────────────────────────────

function InvitesTab({ ownerId }) {
  const [invites, setInvites] = useState(null)
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(null)
  const [error, setError] = useState('')

  const load = () => supabase.from('trainer_invites').select('*').order('created_at', { ascending: false })
    .then(({ data }) => setInvites(data || []))
  useEffect(() => { load() }, [])

  const link = code => `${PUBLIC_URL}/login?invite=${code}`

  async function create() {
    setError('')
    const { error: err } = await supabase.from('trainer_invites').insert({ note: note.trim() || null, created_by: ownerId })
    if (err) setError(err.message); else { setNote(''); load() }
  }

  async function revoke(code) {
    await supabase.from('trainer_invites').update({ revoked: true }).eq('code', code)
    load()
  }

  // Текст приглашения: ссылка на регистрацию + инструкция. Ссылки — полные
  // https-адреса на отдельных строках, чтобы Telegram сделал их кликабельными.
  const message = i => [
    'Приглашение в Voronovskiy Lab CRM 👋',
    '',
    `1. Регистрация (ссылка одноразовая, действует до ${format(new Date(i.expires_at), 'dd.MM.yyyy')}):`,
    link(i.code),
    '',
    '2. Инструкция: регистрация, приложение на телефоне и Telegram-бот:',
    TRAINER_GUIDE_URL,
  ].join('\n')

  async function share(i) {
    const text = message(i)
    try {
      if (navigator.share) await navigator.share({ text })
      else await navigator.clipboard.writeText(text)
    } catch (_) { return }
    setCopied(i.code); setTimeout(() => setCopied(null), 2000)
  }

  async function copy(i) {
    try { await navigator.clipboard.writeText(message(i)) } catch (_) { return }
    setCopied(i.code); setTimeout(() => setCopied(null), 2000)
  }

  const state = i => i.used_by ? ['Использовано', 'var(--success)']
    : i.revoked ? ['Отозвано', 'var(--text-muted)']
    : new Date(i.expires_at) < new Date() ? ['Истекло', 'var(--text-muted)']
    : ['Действует', 'var(--accent)']

  return (
    <>
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
          Новый тренер регистрируется только по ссылке-приглашению. Ссылка одноразовая и действует 14 дней.
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input className="form-input" style={{ flex: 1, minWidth: 200 }} placeholder="Для кого (необязательно), например: Ира, зал на Таирова"
            value={note} onChange={e => setNote(e.target.value)} />
          <button className="btn btn-primary" onClick={create}><UserPlus size={15} /> Создать приглашение</button>
        </div>
        {error && <div style={{ color: 'var(--danger)', fontSize: 13, marginTop: 8 }}>{error}</div>}
      </div>

      {!invites ? <div className="loading-spinner"><div className="spinner" /></div> : invites.map(i => {
        const [label, color] = state(i)
        const active = label === 'Действует'
        return (
          <div key={i.code} className="card" style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{i.note || 'Без пометки'}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                создано {format(new Date(i.created_at), 'dd.MM.yyyy')} · до {format(new Date(i.expires_at), 'dd.MM.yyyy')}
              </div>
            </div>
            <span style={{ fontSize: 12, color, fontWeight: 600 }}>{label}</span>
            {active && <>
              {navigator.share && (
                <button className="btn btn-primary btn-sm" onClick={() => share(i)}>
                  <Send size={13} /> Отправить
                </button>
              )}
              <button className="btn btn-secondary btn-sm" onClick={() => copy(i)}>
                {copied === i.code ? <Check size={13} /> : <Copy size={13} />} {copied === i.code ? 'Скопировано' : 'Копировать'}
              </button>
              <button className="btn-icon" title="Отозвать" onClick={() => revoke(i.code)}><X size={14} /></button>
            </>}
          </div>
        )
      })}
    </>
  )
}

function Stat({ label, value, hint, small }) {
  return (
    <div className="stat-card" style={small ? { padding: 10 } : undefined}>
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={{ fontSize: small ? 16 : 22 }}>{value}</div>
      {hint && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{hint}</div>}
    </div>
  )
}

function Mini({ label, value }) {
  return (
    <div style={{ textAlign: 'right' }}>
      <div style={{ fontWeight: 600 }}>{value}</div>
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{label}</div>
    </div>
  )
}
