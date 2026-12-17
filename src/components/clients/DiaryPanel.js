// src/components/clients/DiaryPanel.js
//
// Вкладка тренера «Дневник»: цели клиента на онлайн-ведении и что он внёс
// за последние две недели (миграция 14).
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { fmtSync } from '../../coaching/HealthPage'
import { addDays, fmtDay, num, toNum, today } from '../../coaching/model'

const TARGETS = [
  ['kcal', 'Калории', 'ккал'], ['protein', 'Белки', 'г'], ['fat', 'Жиры', 'г'], ['carbs', 'Углеводы', 'г'],
  ['water_ml', 'Вода', 'мл'], ['steps', 'Шаги', 'в день'], ['sleep_h', 'Сон', 'ч'], ['weight', 'Цель по весу', 'кг'],
]
const COLS = [['weight', 'Вес', 1], ['kcal', 'Ккал'], ['protein', 'Б'], ['fat', 'Ж'], ['carbs', 'У'], ['water_ml', 'Вода, мл'], ['steps', 'Шаги'], ['sleep_h', 'Сон', 1], ['energy', 'Энергия']]

export default function DiaryPanel({ clientId }) {
  const [rows, setRows] = useState(null)
  const [health, setHealth] = useState(null)
  const [form, setForm] = useState({})
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const [d, t, h] = await Promise.all([
      supabase.from('client_daily').select('*').eq('client_id', clientId).gte('day', addDays(today(), -13)).order('day', { ascending: false }),
      supabase.from('client_targets').select('*').eq('client_id', clientId).maybeSingle(),
      supabase.from('client_health_links').select('created_at, last_sync_at').eq('client_id', clientId).maybeSingle(),
    ])
    if (d.error || t.error) { setError((d.error || t.error).message); return }
    setHealth(h.data || null)
    setRows(d.data || [])
    setForm(Object.fromEntries(TARGETS.map(([k]) => [k, t.data?.[k] ?? ''])))
  }, [clientId])
  useEffect(() => { load() }, [load])

  async function save() {
    setBusy(true); setMsg(null)
    const patch = Object.fromEntries(TARGETS.map(([k]) => {
      const v = toNum(form[k])
      return [k, v == null ? null : k === 'sleep_h' || k === 'weight' ? v : Math.round(v)]
    }))
    const { error: e } = await supabase.from('client_targets').upsert({ client_id: clientId, ...patch, updated_at: new Date().toISOString() })
    setBusy(false)
    setMsg(e ? { bad: true, text: /check constraint/i.test(e.message) ? 'Какое-то число выглядит нереальным, проверьте' : e.message } : { text: 'Цели сохранены, клиент уже их видит' })
  }

  if (error) return <div className="empty-state"><p>Дневник не загрузился. Если вы ещё не запускали файл sql/14_coaching_dashboard.sql в Supabase, сделайте это один раз.</p><p style={{ fontSize: 12, color: 'var(--text-muted)' }}>{error}</p></div>
  if (!rows) return <div className="loading-spinner"><div className="spinner" /></div>
  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 14 }}>Цели клиента на день</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 12, marginBottom: 14 }}>
          {TARGETS.map(([k, label, unit]) => (
            <label key={k} style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{label}, {unit}
              <input className="form-input" inputMode="decimal" style={{ marginTop: 4, width: '100%' }} value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'Сохраняю…' : 'Сохранить цели'}</button>
          {msg && <span style={{ fontSize: 13, color: msg.bad ? 'var(--danger)' : 'var(--success)' }}>{msg.text}</span>}
        </div>
      </div>
      <div className="card">
        <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Последние 14 дней</h3>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14 }}>{health?.last_sync_at ? `«Здоровье» iPhone подключено, последние данные пришли ${fmtSync(health.last_sync_at)}` : health ? '«Здоровье» iPhone: код получен, данных ещё не было' : '«Здоровье» iPhone не подключено, клиент вносит данные вручную'}</p>
        {!rows.length ? <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>Клиент ещё ничего не внёс.</p> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
              <thead><tr>{['День', ...COLS.map(c => c[1])].map(h => <th key={h} style={{ textAlign: h === 'День' ? 'left' : 'right', padding: '6px 10px', color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>{h}</th>)}</tr></thead>
              <tbody>{rows.map(r => <tr key={r.day} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{fmtDay(r.day, { day: 'numeric', month: 'short', weekday: 'short' })}</td>
                {COLS.map(([k, , dg]) => <td key={k} style={{ textAlign: 'right', padding: '9px 10px' }}>{num(r[k], dg || 0)}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
