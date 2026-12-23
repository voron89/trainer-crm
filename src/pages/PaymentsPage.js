// src/pages/PaymentsPage.js
import { useState, useEffect } from 'react'
import { useAuth } from '../hooks/useAuth'
import { supabase } from '../lib/supabase'
import { useNavigate } from 'react-router-dom'
import { format, startOfMonth, endOfMonth, startOfYear, endOfYear, subMonths, differenceInCalendarDays } from 'date-fns'
import { CreditCard, ChevronRight, AlertCircle, TrendingUp, Building2 } from 'lucide-react'
import { PAYMENT_STATUS_LABELS, CLIENT_TYPE_LABELS, CLIENT_TYPE_COLORS } from '../types'

const STATUS_BADGE = { paid: 'badge-green', pending: 'badge-yellow', overdue: 'badge-red' }

export default function PaymentsPage() {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const [payments, setPayments] = useState([])
  const [balances, setBalances] = useState([])
  const [gymRents, setGymRents] = useState([])
  const [clients, setClients] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!profile) return
    Promise.all([
      supabase.from('payments').select('*, clients(id, full_name, client_type)')
        .eq('trainer_id', profile.id).order('payment_date', { ascending: false }),
      supabase.from('client_session_balance').select('*'),
      supabase.from('gym_rent').select('*, clients(full_name)').eq('trainer_id', profile.id),
      supabase.from('clients').select('id, full_name, status, client_type').eq('trainer_id', profile.id).neq('status', 'self'),
    ]).then(([{ data: p }, { data: b }, { data: g }, { data: c }]) => {
      setClients(c || [])
      setPayments(p || [])
      // Остатки — только своих клиентов: владелец видит базу всех тренеров
      const own = new Set((c || []).map(x => x.id))
      setBalances((b || []).filter(x => own.has(x.client_id)))
      setGymRents(g || [])
      setLoading(false)
    })
  }, [profile])

  const now = new Date()
  const thisMonthStart = startOfMonth(now)
  const thisMonthEnd = endOfMonth(now)
  const prevMonthStart = startOfMonth(subMonths(now, 1))
  const prevMonthEnd = endOfMonth(prevMonthStart)
  const yearStart = startOfYear(now)
  const yearEnd = endOfYear(now)

  function paidInRange(start, end) {
    return payments.filter(p => {
      const d = new Date(p.payment_date)
      return p.status === 'paid' && d >= start && d <= end
    }).reduce((s, p) => s + Number(p.amount), 0)
  }

  const totalRevenue = payments.filter(p => p.status === 'paid').reduce((s, p) => s + Number(p.amount), 0)
  const thisMonthRevenue = paidInRange(thisMonthStart, thisMonthEnd)
  const prevMonthRevenue = paidInRange(prevMonthStart, prevMonthEnd)
  const yearRevenue = paidInRange(yearStart, yearEnd)

  // Аренда зала — суммарно оплачено
  const totalRentPaid = gymRents.reduce((s, g) => s + (g.sessions_paid * g.price_per_session), 0)

  // Чистый доход
  const netRevenue = totalRevenue - totalRentPaid
  const thisMonthNet = thisMonthRevenue // упрощённо — точный расчёт в карточке клиента

  // Онлайн-ведение оплачивается помесячно — остаток тренировок к нему не относится
  const typeOf = id => clients.find(c => c.id === id)?.client_type || 'gym'
  const lowBalance = balances.filter(b => b.sessions_remaining <= 2 && b.sessions_remaining >= 0
    && !(b.sessions_unpaid > 0) && typeOf(b.client_id) !== 'online_coaching')
  // Проведено, но не оплачено
  const debtors = balances.filter(b => b.sessions_unpaid > 0 && typeOf(b.client_id) !== 'online_coaching')
    .sort((a, b) => (b.debt_amount || 0) - (a.debt_amount || 0) || b.sessions_unpaid - a.sessions_unpaid)
  const debtSessions = debtors.reduce((s, b) => s + Number(b.sessions_unpaid), 0)
  const debtTotal = debtors.reduce((s, b) => s + Number(b.debt_amount || 0), 0)

  // ── По типам клиентов ───────────────────────────────────────────────
  const inRange = (p, start, end) => { const d = new Date(p.payment_date); return d >= start && d <= end }
  const byType = Object.keys(CLIENT_TYPE_LABELS).map(type => {
    const paid = payments.filter(p => p.status === 'paid' && (p.clients?.client_type || 'gym') === type)
    const sum = list => list.reduce((s, p) => s + Number(p.amount), 0)
    return {
      type,
      active: clients.filter(c => (c.client_type || 'gym') === type && c.status === 'active').length,
      month: sum(paid.filter(p => inRange(p, thisMonthStart, thisMonthEnd))),
      prevMonth: sum(paid.filter(p => inRange(p, prevMonthStart, prevMonthEnd))),
      year: sum(paid.filter(p => inRange(p, yearStart, yearEnd))),
    }
  })

  // ── Онлайн-ведение: у кого заканчивается или закончилось ─────────────
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const coachingEnding = clients
    .filter(c => c.client_type === 'online_coaching' && c.status === 'active')
    .map(c => {
      const until = payments.filter(p => p.client_id === c.id && p.status === 'paid' && p.period_end)
        .map(p => p.period_end).sort().pop()
      const left = until ? differenceInCalendarDays(new Date(until + 'T00:00:00'), today) : null
      return { ...c, until, left }
    })
    .filter(c => c.left == null || c.left <= 5)
    .sort((a, b) => (a.left ?? -999) - (b.left ?? -999))

  function pct(prev, curr) {
    if (!prev) return curr > 0 ? 100 : 0
    return Math.round(((curr - prev) / prev) * 100)
  }
  const monthPct = pct(prevMonthRevenue, thisMonthRevenue)

  if (loading) return <div className="loading-spinner"><div className="spinner" /></div>

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Оплаты</h1>
          <p className="page-subtitle">Финансовый обзор</p>
        </div>
      </div>

      {/* ── ЧИСТЫЙ ДОХОД ──────────────────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 16, marginBottom: 28 }}>
        <div className="stat-card" style={{ borderLeft: '3px solid var(--accent)' }}>
          <div className="stat-label">Этот месяц</div>
          <div className="stat-value stat-accent">{thisMonthRevenue.toLocaleString()} грн</div>
          <div style={{ fontSize: 12, color: monthPct >= 0 ? 'var(--success)' : 'var(--danger)', marginTop: 4 }}>
            {monthPct >= 0 ? '+' : ''}{monthPct}% к прошлому
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Прошлый месяц</div>
          <div className="stat-value">{prevMonthRevenue.toLocaleString()} грн</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">За год</div>
          <div className="stat-value">{yearRevenue.toLocaleString()} грн</div>
        </div>
        <div className="stat-card" style={{ borderLeft: '3px solid var(--danger)' }}>
          <div className="stat-label">Аренда зала (оплачено)</div>
          <div className="stat-value" style={{ color: 'var(--danger)' }}>{totalRentPaid.toLocaleString()} грн</div>
        </div>
        <div className="stat-card" style={{ borderLeft: '3px solid var(--success)' }}>
          <div className="stat-label">Чистый доход</div>
          <div className="stat-value" style={{ color: 'var(--success)' }}>{netRevenue.toLocaleString()} грн</div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>после аренды</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Платежей всего</div>
          <div className="stat-value">{payments.length}</div>
        </div>
        <div className="stat-card" style={debtors.length ? { borderLeft: '3px solid var(--danger)' } : undefined}>
          <div className="stat-label">Не оплачено</div>
          <div className="stat-value" style={{ color: debtors.length ? 'var(--danger)' : undefined }}>
            {debtTotal ? `${debtTotal.toLocaleString('ru-RU')} грн` : `${debtSessions} тр.`}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
            {debtors.length ? `${debtSessions} тр. у ${debtors.length} кл.` : 'долгов нет'}
          </div>
        </div>
      </div>

      {/* ── НЕ ОПЛАЧЕННЫЕ ТРЕНИРОВКИ ──────────────────────── */}
      {debtors.length > 0 && (
        <div className="card" style={{ marginBottom: 24, borderColor: 'rgba(239,68,68,0.45)' }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 12, color: 'var(--danger)' }}>
            Проведено, но не оплачено
          </h3>
          {debtors.map(b => (
            <div key={b.client_id} onClick={() => navigate(`/clients/${b.client_id}`)}
              style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--border)', cursor: 'pointer', fontSize: 14 }}>
              <span>{b.full_name}</span>
              <span style={{ color: 'var(--danger)', fontSize: 13, whiteSpace: 'nowrap' }}>
                {b.sessions_unpaid} тр.{b.debt_amount ? ` · ${Number(b.debt_amount).toLocaleString('ru-RU')} грн` : ''}
              </span>
            </div>
          ))}
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
            Сумма — по цене последней оплаты клиента. Новая оплата пакета сначала закрывает долг.
          </div>
        </div>
      )}

      {/* ── ИТОГОВАЯ ТАБЛИЦА ──────────────────────────────── */}
      <div className="card" style={{ marginBottom: 24 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
          <TrendingUp size={18} color="var(--success)" />
          <h2 style={{ fontSize: 15, fontWeight: 600 }}>Итог</h2>
        </div>
        {[
          { label: 'Общая выручка', value: totalRevenue, color: 'var(--text-primary)' },
          { label: 'Аренда зала (оплачено)', value: -totalRentPaid, color: 'var(--danger)' },
          { label: 'Чистый доход', value: netRevenue, color: 'var(--success)', bold: true },
          { label: 'Выручка этот месяц', value: thisMonthRevenue, color: 'var(--accent)' },
          { label: 'Выручка прошлый месяц', value: prevMonthRevenue, color: 'var(--text-secondary)' },
          { label: 'Выручка за год', value: yearRevenue, color: 'var(--text-primary)' },
        ].map((row, i, arr) => (
          <div key={i} style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            padding: '12px 0',
            borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none',
          }}>
            <span style={{ fontSize: 14, color: 'var(--text-secondary)' }}>{row.label}</span>
            <span style={{ fontSize: row.bold ? 18 : 15, fontWeight: row.bold ? 700 : 600, color: row.color }}>
              {row.value < 0 ? '−' : ''}{Math.abs(row.value).toLocaleString()} грн
            </span>
          </div>
        ))}
      </div>

      {/* ── ПО ТИПАМ КЛИЕНТОВ ─────────────────────────────── */}
      <div className="card" style={{ marginBottom: 24 }}>
        <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 14 }}>По типам клиентов</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 12 }}>
          {byType.map(t => (
            <div key={t.type} className="stat-card" style={{ borderLeft: `3px solid ${CLIENT_TYPE_COLORS[t.type]}`, padding: 14 }}>
              <div className="stat-label">{CLIENT_TYPE_LABELS[t.type]}</div>
              <div className="stat-value" style={{ fontSize: 20 }}>{t.month.toLocaleString()} грн</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.6 }}>
                этот месяц · прошлый {t.prevMonth.toLocaleString()} грн<br />
                за год {t.year.toLocaleString()} грн<br />
                активных клиентов: <strong style={{ color: 'var(--text-secondary)' }}>{t.active}</strong>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── ОНЛАЙН-ВЕДЕНИЕ ЗАКАНЧИВАЕТСЯ ──────────────────── */}
      {coachingEnding.length > 0 && (
        <div className="card" style={{ marginBottom: 24, borderColor: 'var(--warning)' }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 12, color: 'var(--warning)' }}>
            Онлайн-ведение заканчивается
          </h3>
          {coachingEnding.map(c => (
            <div key={c.id} onClick={() => navigate(`/clients/${c.id}`)}
              style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border)', cursor: 'pointer', fontSize: 14 }}>
              <span>{c.full_name}</span>
              <span style={{ color: c.left == null || c.left < 0 ? 'var(--danger)' : 'var(--warning)', fontSize: 13 }}>
                {c.left == null ? 'не оплачено'
                  : c.left < 0 ? `закончилось ${format(new Date(c.until + 'T00:00:00'), 'dd.MM')}`
                  : c.left === 0 ? 'сегодня последний день'
                  : `до ${format(new Date(c.until + 'T00:00:00'), 'dd.MM')} (${c.left} дн.)`}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* ── АРЕНДА ПО КЛИЕНТАМ ────────────────────────────── */}
      {gymRents.length > 0 && (
        <div className="card" style={{ marginBottom: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
            <Building2 size={18} color="var(--accent)" />
            <h2 style={{ fontSize: 15, fontWeight: 600 }}>Аренда зала по клиентам</h2>
          </div>
          <div className="table-container">
            <table>
              <thead>
                <tr>
                  <th>Клиент</th>
                  <th>Оплачено тр.</th>
                  <th>Цена/тр.</th>
                  <th>Оплачено грн</th>
                </tr>
              </thead>
              <tbody>
                {gymRents.map(g => (
                  <tr key={g.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/clients/${g.client_id}`)}>
                    <td style={{ fontWeight: 500 }}>{g.clients?.full_name}</td>
                    <td>{g.sessions_paid}</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{g.price_per_session} грн</td>
                    <td style={{ fontWeight: 600, color: 'var(--danger)' }}>
                      {(g.sessions_paid * g.price_per_session).toLocaleString()} грн
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── ПРЕДУПРЕЖДЕНИЕ ────────────────────────────────── */}
      {lowBalance.length > 0 && (
        <div style={{ background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.3)', borderRadius: 'var(--radius-sm)', padding: '12px 16px', marginBottom: 24, display: 'flex', gap: 10 }}>
          <AlertCircle size={16} color="var(--warning)" style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--warning)', marginBottom: 4 }}>Заканчиваются тренировки</div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {lowBalance.map(b => (
                <span key={b.client_id} style={{ cursor: 'pointer', textDecoration: 'underline' }}
                  onClick={() => navigate(`/clients/${b.client_id}`)}>
                  {b.full_name} ({b.sessions_remaining})
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── ИСТОРИЯ ПЛАТЕЖЕЙ ──────────────────────────────── */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)' }}>
          <h2 style={{ fontSize: 15, fontWeight: 600 }}>Все платежи</h2>
        </div>
        {payments.length === 0 ? (
          <div className="empty-state">
            <CreditCard size={32} className="empty-icon" />
            <p>Платежи пока не добавлены</p>
          </div>
        ) : (
          <div className="table-container">
            <table>
              <thead>
                <tr>
                  <th>Клиент</th>
                  <th>Дата</th>
                  <th>Пакет</th>
                  <th>Цена/тр.</th>
                  <th>Сумма</th>
                  <th>Статус</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {payments.map(p => (
                  <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/clients/${p.client_id}`)}>
                    <td style={{ fontWeight: 500 }}>{p.clients?.full_name}</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{format(new Date(p.payment_date), 'dd.MM.yyyy')}</td>
                    <td>{p.package_size} тр.</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{p.price_per_session || '—'} грн</td>
                    <td style={{ fontWeight: 600 }}>{Number(p.amount).toLocaleString()} грн</td>
                    <td><span className={`badge ${STATUS_BADGE[p.status]}`}>{PAYMENT_STATUS_LABELS[p.status]}</span></td>
                    <td><ChevronRight size={14} color="var(--text-muted)" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
