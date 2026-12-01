// src/components/settings/MyDataCard.js
//
// «Мои данные» для тренера сети: что видит владелец, чего не видит,
// и журнал просмотров владельца (таблица owner_access_log, миграция 09).
import { useState, useEffect } from 'react'
import { format } from 'date-fns'
import { ru } from 'date-fns/locale'
import { Eye, EyeOff, ShieldCheck } from 'lucide-react'
import { supabase } from '../../lib/supabase'

const ACTIONS = {
  stats: 'смотрел вашу статистику',
  clients: 'открывал список ваших клиентов',
  client_card: 'открывал карточку клиента',
  export: 'выгружал базу клиентов в Excel',
}

const SEES = [
  'Ваших клиентов: имя, контакты, цель, заметки, статус',
  'Оплаты, расписание и программы тренировок',
  'Статистику: доход, аренду зала, проведённые тренировки',
]

const NOT_SEES = [
  'Ваш пароль и пароли клиентов',
  'Ссылку привязки вашего Telegram-бота',
  'Переписку клиентов с ботом — она не хранится',
]

export default function MyDataCard({ userId }) {
  const [log, setLog] = useState(null)
  const [names, setNames] = useState({})

  useEffect(() => {
    if (!userId) return
    Promise.all([
      supabase.from('owner_access_log').select('id, action, client_id, created_at')
        .eq('trainer_id', userId).order('created_at', { ascending: false }).limit(50),
      supabase.from('clients').select('id, full_name').eq('trainer_id', userId),
    ]).then(([l, c]) => {
      setLog(l.data || [])
      setNames(Object.fromEntries((c.data || []).map(x => [x.id, x.full_name])))
    })
  }, [userId])

  const item = (text, ok) => (
    <li key={text} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, lineHeight: 1.5, padding: '3px 0' }}>
      {ok
        ? <Eye size={14} color="var(--text-secondary)" style={{ flexShrink: 0, marginTop: 3 }} />
        : <EyeOff size={14} color="var(--success, #22c55e)" style={{ flexShrink: 0, marginTop: 3 }} />}
      <span style={{ color: 'var(--text-secondary)' }}>{text}</span>
    </li>
  )

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <ShieldCheck size={18} color="var(--accent, var(--primary))" />
        <div style={{ fontWeight: 600, fontSize: 15 }}>Мои данные</div>
      </div>

      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, marginBottom: 12 }}>
        Другие тренеры вас и ваших клиентов не видят. Владелец сети видит ваши данные
        только для просмотра: изменить или удалить что-либо он не может.
      </p>

      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>Владелец видит</div>
      <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 12px' }}>{SEES.map(t => item(t, true))}</ul>

      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>Владелец не видит</div>
      <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 16px' }}>{NOT_SEES.map(t => item(t, false))}</ul>

      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 }}>Журнал просмотров владельца</div>
      {!log ? (
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Загрузка…</div>
      ) : log.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Владелец пока не открывал ваши данные.</div>
      ) : (
        <div style={{ maxHeight: 260, overflowY: 'auto' }}>
          {log.map(r => (
            <div key={r.id} style={{ display: 'flex', gap: 10, fontSize: 13, padding: '6px 0', borderTop: '1px solid var(--border)' }}>
              <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                {format(new Date(r.created_at), 'd MMM, HH:mm', { locale: ru })}
              </span>
              <span style={{ color: 'var(--text-secondary)' }}>
                {ACTIONS[r.action] || r.action}
                {r.client_id && <> — {names[r.client_id] || 'клиент удалён'}</>}
              </span>
            </div>
          ))}
        </div>
      )}
      <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10, lineHeight: 1.5 }}>
        Журнал пишется автоматически при каждом просмотре. Из приложения изменить
        или удалить записи нельзя, в том числе владельцу.
      </p>
    </div>
  )
}
