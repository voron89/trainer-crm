// src/coaching/SchedulePage.js — расписание занятий с тренером
import { useState } from 'react'
import { Navigate } from 'react-router-dom'
import { CalendarDays, History } from 'lucide-react'
import { useCoaching } from './store'
import { Card } from './Shell'
import { SESSION_STATUS_LABELS } from '../types'
import { addDays, fmtDay, nextSessions, sessionDay, sessionTime, today } from './model'

const RESPONSE = { confirmed: 'вы подтвердили', reschedule: 'вы попросили перенос', cancelled: 'вы отменили' }

const cap = s => s[0].toUpperCase() + s.slice(1)
export const dayName = day => (day === today() ? 'Сегодня' : day === addDays(today(), 1) ? 'Завтра' : cap(fmtDay(day, { weekday: 'long', day: 'numeric', month: 'long' })))

export default function SchedulePage() {
  const c = useCoaching()
  const [limit, setLimit] = useState(10)
  if (!c.hasSessions) return <Navigate to="/my-workouts" replace />
  const next = nextSessions(c.sessions), ids = new Set(next.map(s => s.id))
  const past = c.sessions.filter(s => !ids.has(s.id))
  return <div className="vl-page"><h1>Расписание</h1><div className="vl-grid">
    <Card className="vl-c7" title="Ближайшие тренировки" icon={CalendarDays}>
      {next.length ? <ul className="vl-list vl-sched">{next.map(s => <li key={s.id}><span>{dayName(sessionDay(s))}<small>{s.duration_minutes} мин{RESPONSE[s.client_response] ? ` · ${RESPONSE[s.client_response]}` : ''}</small></span><b>{sessionTime(s)}</b></li>)}</ul>
        : <p className="vl-empty">Новых тренировок в расписании нет. Договоритесь с тренером о дате, и она появится здесь.</p>}
      {next.length > 0 && <p className="vl-mute">{c.client.telegram_chat_id ? 'Подтвердить или перенести тренировку можно в Telegram-боте.' : 'Нужно перенести? Напишите тренеру.'}</p>}
    </Card>
    <Card className="vl-c5" title="Прошедшие" icon={History}>
      {past.length ? <ul className="vl-list">{past.slice(0, limit).map(s => <li key={s.id}><span>{fmtDay(sessionDay(s), { weekday: 'short', day: 'numeric', month: 'long' })}<small>{sessionTime(s)}</small></span><em data-s={s.status}>{s.status === 'planned' ? 'ждёт отметки' : SESSION_STATUS_LABELS[s.status]?.toLowerCase()}</em></li>)}</ul>
        : <p className="vl-empty">Прошедших тренировок пока нет.</p>}
      {past.length > limit && <button className="vl-link" onClick={() => setLimit(l => l + 20)}>Показать ещё</button>}
    </Card>
  </div></div>
}
