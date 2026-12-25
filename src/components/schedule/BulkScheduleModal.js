// src/components/schedule/BulkScheduleModal.js
//
// Серия тренировок: выбираешь дни недели и время, на сколько недель —
// и тренировки разом попадают в расписание. Перед сохранением показывает
// список дат и помечает пересечения с уже занятым временем.
import { useState, useMemo, useEffect } from 'react'
import { X, Check, AlertTriangle } from 'lucide-react'
import { format, addDays, startOfDay } from 'date-fns'
import { ru } from 'date-fns/locale'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'

// getDay(): 0 — воскресенье. Показываем неделю с понедельника.
const WEEKDAYS = [
  { day: 1, label: 'Пн' }, { day: 2, label: 'Вт' }, { day: 3, label: 'Ср' },
  { day: 4, label: 'Чт' }, { day: 5, label: 'Пт' }, { day: 6, label: 'Сб' },
  { day: 0, label: 'Вс' },
]
const WEEK_OPTIONS = [1, 2, 4, 8, 12]
const COUNT_OPTIONS = [4, 8, 12, 16]
const MAX_COUNT = 60

function atLocalTime(date, time) {
  const [hh, mm] = time.split(':').map(Number)
  // Локальное время устройства → ISO с поясом (как в остальном расписании)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hh, mm, 0)
}

export default function BulkScheduleModal({ clients = [], clientId = null, onClose, onDone }) {
  const { profile } = useAuth()
  const [client, setClient] = useState(clientId || '')
  const [days, setDays] = useState({})            // { 1: '10:00', 3: '10:00' }
  const [startDate, setStartDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [mode, setMode] = useState('weeks')       // срок серии: 'weeks' или 'count'
  const [weeks, setWeeks] = useState('4')
  const [count, setCount] = useState('8')
  const [duration, setDuration] = useState('60')
  const [skipped, setSkipped] = useState({})      // даты, с которых сняли галочку
  const [busy, setBusy] = useState([])            // занятые интервалы тренера
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const toggleDay = d => setDays(prev => {
    const next = { ...prev }
    if (d in next) delete next[d]
    else next[d] = Object.values(prev)[0] || '10:00' // время как у уже выбранного дня
    return next
  })

  // Все даты серии
  const slots = useMemo(() => {
    const byCount = mode === 'count'
    const n = Math.min(Number(count) || 0, MAX_COUNT)
    // По количеству идём до нужного числа тренировок, но не дальше года
    const w = byCount ? (n ? 53 : 0) : Math.min(Math.max(Number(weeks) || 0, 0), 52)
    if (!startDate || !w || !Object.keys(days).length) return []
    const [y, m, d] = startDate.split('-').map(Number)
    const start = new Date(y, m - 1, d)
    const now = new Date()
    const out = []
    for (let i = 0; i < w * 7 && !(byCount && out.length >= n); i++) {
      const date = addDays(start, i)
      const time = days[date.getDay()]
      if (!time) continue
      const at = atLocalTime(date, time)
      if (at <= now) continue // прошедшее не добавляем
      out.push({ key: at.toISOString(), at })
    }
    return out
  }, [startDate, mode, weeks, count, days])

  // Занятое время тренера на период серии — для пометки пересечений
  useEffect(() => {
    if (!profile || !slots.length) { setBusy([]); return }
    const from = startOfDay(slots[0].at).toISOString()
    const to = addDays(slots[slots.length - 1].at, 1).toISOString()
    let cancelled = false
    supabase.from('schedule')
      .select('scheduled_at, duration_minutes, clients(full_name)')
      .eq('trainer_id', profile.id)
      .neq('status', 'cancelled')
      .gte('scheduled_at', from)
      .lt('scheduled_at', to)
      .then(({ data }) => { if (!cancelled) setBusy(data || []) })
    return () => { cancelled = true }
  }, [profile, slots])

  const dur = Number(duration) || 60
  const conflictOf = at => {
    const s = at.getTime(), e = s + dur * 60000
    return busy.find(b => {
      const bs = new Date(b.scheduled_at).getTime()
      const be = bs + (b.duration_minutes || 60) * 60000
      return s < be && bs < e
    })
  }

  const chosen = slots.filter(s => !skipped[s.key])

  async function save() {
    setError('')
    if (!client) { setError('Выберите клиента'); return }
    if (!chosen.length) { setError('Нет дат для добавления'); return }
    setSaving(true)
    const rows = chosen.map(s => ({
      client_id: client,
      trainer_id: profile.id,
      scheduled_at: s.at.toISOString(),
      duration_minutes: dur,
      status: 'planned',
    }))
    const { error: err } = await supabase.from('schedule').insert(rows)
    setSaving(false)
    if (err) { setError('Не удалось сохранить: ' + err.message); return }
    onDone?.(rows.length)
    onClose()
  }

  const chip = active => ({
    padding: '6px 0', width: 42, borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer',
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
    background: active ? 'var(--accent)' : 'var(--bg-input)',
    color: active ? '#fff' : 'var(--text-secondary)',
  })

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-header">
          <h2 className="modal-title">Серия тренировок</h2>
          <button className="btn-icon" onClick={onClose}><X size={16} /></button>
        </div>

        {!clientId && (
          <div className="form-group">
            <label className="form-label">Клиент *</label>
            <select className="form-select" value={client} onChange={e => setClient(e.target.value)}>
              <option value="">Выберите клиента</option>
              {clients.map(c => <option key={c.id} value={c.id}>{c.full_name}</option>)}
            </select>
          </div>
        )}

        <div className="form-group">
          <label className="form-label">Дни недели</label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {WEEKDAYS.map(w => (
              <button type="button" key={w.day} style={chip(w.day in days)} onClick={() => toggleDay(w.day)}>
                {w.label}
              </button>
            ))}
          </div>
        </div>

        {Object.keys(days).length > 0 && (
          <div className="form-group">
            <label className="form-label">Время</label>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {WEEKDAYS.filter(w => w.day in days).map(w => (
                <div key={w.day} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 13, color: 'var(--text-secondary)', width: 22 }}>{w.label}</span>
                  <input className="form-input" type="time" value={days[w.day]} style={{ width: 110 }}
                    onChange={e => setDays(prev => ({ ...prev, [w.day]: e.target.value }))} />
                </div>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
          <div className="form-group">
            <label className="form-label">С даты</label>
            <input className="form-input" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
          </div>
          <div className="form-group">
            <div className="form-label" style={{ display: 'flex', gap: 8 }}>
              {[['weeks', 'Недель'], ['count', 'Тренировок']].map(([id, label]) => (
                <button type="button" key={id} aria-pressed={mode === id} onClick={() => setMode(id)}
                  style={{
                    background: 'none', border: 'none', padding: 0, font: 'inherit', cursor: 'pointer',
                    color: mode === id ? 'var(--accent)' : 'inherit', textDecoration: mode === id ? 'none' : 'underline dotted',
                  }}>{label}</button>
              ))}
            </div>
            <input className="form-input" type="text" inputMode="numeric" value={mode === 'count' ? count : weeks}
              aria-label={mode === 'count' ? 'Количество тренировок' : 'Количество недель'}
              onFocus={e => e.target.select()}
              onChange={e => (mode === 'count' ? setCount : setWeeks)(e.target.value.replace(/\D/g, ''))} />
            <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
              {(mode === 'count' ? COUNT_OPTIONS : WEEK_OPTIONS).map(n => (
                <button type="button" key={n} className="btn btn-secondary btn-sm"
                  style={{ padding: '2px 8px', fontSize: 12, opacity: Number(mode === 'count' ? count : weeks) === n ? 1 : 0.6 }}
                  onClick={() => (mode === 'count' ? setCount : setWeeks)(String(n))}>{mode === 'weeks' && n === 4 ? 'месяц' : n}</button>
              ))}
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Длительность, мин</label>
            <input className="form-input" type="text" inputMode="numeric" value={duration}
              onFocus={e => e.target.select()}
              onChange={e => setDuration(e.target.value.replace(/\D/g, ''))} />
          </div>
        </div>

        {/* ── Превью дат ── */}
        {slots.length > 0 && (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, maxHeight: 260, overflowY: 'auto', marginBottom: 12 }}>
            {slots.map(s => {
              const c = conflictOf(s.at)
              const off = !!skipped[s.key]
              return (
                <label key={s.key} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px',
                  borderBottom: '1px solid var(--border)', fontSize: 13, cursor: 'pointer',
                  opacity: off ? 0.45 : 1,
                }}>
                  <input type="checkbox" checked={!off}
                    onChange={() => setSkipped(p => ({ ...p, [s.key]: !p[s.key] }))} />
                  <span style={{ width: 150, textTransform: 'capitalize' }}>
                    {format(s.at, 'EEEEEE, d MMM', { locale: ru })}
                  </span>
                  <span style={{ fontWeight: 600 }}>{format(s.at, 'HH:mm')}</span>
                  {c && (
                    <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4, color: 'var(--warning)', fontSize: 12 }}>
                      <AlertTriangle size={12} /> занято: {c.clients?.full_name || 'тренировка'} {format(new Date(c.scheduled_at), 'HH:mm')}
                    </span>
                  )}
                </label>
              )
            })}
          </div>
        )}

        {error && <div style={{ fontSize: 13, color: 'var(--danger)', marginBottom: 10 }}>{error}</div>}

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Отмена</button>
          <button className="btn btn-primary" onClick={save} disabled={saving || !chosen.length || !client}>
            <Check size={15} /> {saving ? 'Сохраняем...' : `Добавить ${chosen.length || ''} тренировок`.replace('  ', ' ')}
          </button>
        </div>
      </div>
    </div>
  )
}
