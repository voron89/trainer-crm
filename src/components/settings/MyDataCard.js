// src/components/settings/MyDataCard.js
//
// «Мои данные» для тренера сети:
//   • переключатели — что видит владелец (profiles.owner_visibility, миграция 10;
//     владелец получает данные только через owner_network(), которая их учитывает)
//   • что владелец не видит никогда
//   • журнал просмотров владельца (owner_access_log, миграция 09)
import { useState, useEffect } from 'react'
import { format } from 'date-fns'
import { ru } from 'date-fns/locale'
import { EyeOff, ShieldCheck, Archive } from 'lucide-react'
import { supabase } from '../../lib/supabase'

const ACTIONS = {
  stats: 'смотрел вашу статистику',
  clients: 'открывал список ваших клиентов',
  client_card: 'открывал карточку клиента в архиве',
  export: 'выгружал базу клиентов в Excel',
}

const OPTIONS = [
  { key: 'stats', label: 'Статистика', hint: 'Доход, аренда зала, число клиентов и тренировок — без имён' },
  { key: 'clients', label: 'Список клиентов', hint: 'Имя, статус, тип клиента' },
  { key: 'contacts', label: 'Контакты клиентов', hint: 'Телефон и email', needs: 'clients' },
  { key: 'notes', label: 'Цели и заметки', hint: 'Цель, заметки, дата рождения', needs: 'clients' },
  { key: 'payments', label: 'Оплаты по клиентам', hint: 'Кто сколько заплатил', needs: 'clients' },
  { key: 'schedule', label: 'Тренировки по клиентам', hint: 'Сколько проведено, когда следующая', needs: 'clients' },
  { key: 'programs', label: 'Программы', hint: 'Названия программ клиентов', needs: 'clients' },
]

const NOT_SEES = [
  'Ваш пароль и пароли клиентов',
  'Ссылку привязки вашего Telegram-бота',
  'Чат с клиентами — его видите только вы и сам клиент',
]

const DEFAULT_VIS = Object.fromEntries(OPTIONS.map(o => [o.key, true]))

export default function MyDataCard({ userId }) {
  const [vis, setVis] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [log, setLog] = useState(null)
  const [names, setNames] = useState({})

  useEffect(() => {
    if (!userId) return
    Promise.all([
      supabase.from('profiles').select('owner_visibility').eq('id', userId).maybeSingle(),
      supabase.from('owner_access_log').select('id, action, client_id, created_at')
        .eq('trainer_id', userId).order('created_at', { ascending: false }).limit(50),
      supabase.from('clients').select('id, full_name').eq('trainer_id', userId),
    ]).then(([p, l, c]) => {
      setVis({ ...DEFAULT_VIS, ...(p.data?.owner_visibility || {}) })
      setLog(l.data || [])
      setNames(Object.fromEntries((c.data || []).map(x => [x.id, x.full_name])))
    })
  }, [userId])

  async function toggle(key) {
    const next = { ...vis, [key]: !vis[key] }
    const prev = vis
    setVis(next); setSaving(true); setSaveError('')
    const { error } = await supabase.from('profiles').update({ owner_visibility: next }).eq('id', userId)
    setSaving(false)
    if (error) { setVis(prev); setSaveError('Не сохранилось: ' + error.message) }
  }

  const label = { fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 }

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <ShieldCheck size={18} color="var(--accent, var(--primary))" />
        <div style={{ fontWeight: 600, fontSize: 15 }}>Мои данные</div>
      </div>

      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, marginBottom: 14 }}>
        Другие тренеры вас и ваших клиентов не видят. Владелец сети видит только то,
        что вы разрешите ниже, и только для просмотра: изменить или удалить что-либо он не может.
      </p>

      <div style={label}>Что видит владелец</div>
      {!vis ? (
        <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>Загрузка…</div>
      ) : (
        <div style={{ marginBottom: 6 }}>
          {OPTIONS.map(o => {
            const off = o.needs && !vis[o.needs]
            return (
              <label key={o.key} style={{
                display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0',
                borderTop: '1px solid var(--border)', opacity: off ? 0.45 : 1, cursor: off ? 'default' : 'pointer',
              }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14 }}>{o.label}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{off ? 'Сначала откройте список клиентов' : o.hint}</div>
                </div>
                <input type="checkbox" checked={!!vis[o.key] && !off} disabled={off || saving}
                  onChange={() => toggle(o.key)} style={{ width: 20, height: 20, accentColor: 'var(--accent, var(--primary))' }} />
              </label>
            )
          })}
        </div>
      )}
      {saveError && <div style={{ fontSize: 12, color: 'var(--danger)', marginBottom: 8 }}>{saveError}</div>}
      <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, marginBottom: 14 }}>
        Меняется сразу. Выключенное владелец перестаёт видеть в разделе «Тренеры».
      </p>

      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, lineHeight: 1.5, padding: '10px 12px', borderRadius: 8, background: 'var(--bg-secondary, rgba(255,255,255,0.04))', marginBottom: 16 }}>
        <Archive size={15} color="var(--text-secondary)" style={{ flexShrink: 0, marginTop: 2 }} />
        <span style={{ color: 'var(--text-secondary)' }}>
          Владелец хранит резервную копию базы клиентов сети (клиенты, оплаты, расписание, программы).
          Она видна ему всегда, независимо от настроек выше, и сохраняется, если вы удалите клиента или аккаунт.
          Каждое открытие копии записывается в журнал ниже.
        </span>
      </div>

      <div style={label}>Владелец не видит никогда</div>
      <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 16px' }}>
        {NOT_SEES.map(t => (
          <li key={t} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, lineHeight: 1.5, padding: '3px 0' }}>
            <EyeOff size={14} color="var(--success, #22c55e)" style={{ flexShrink: 0, marginTop: 3 }} />
            <span style={{ color: 'var(--text-secondary)' }}>{t}</span>
          </li>
        ))}
      </ul>

      <div style={label}>Журнал просмотров владельца</div>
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
