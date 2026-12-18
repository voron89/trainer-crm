// Тренировка с клиентом: тренер отмечает подходы на телефоне, как клиент в
// своём кабинете. Каждый отмеченный подход сразу пишется в программу клиента.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Check, Info, Plus, Timer, Trash2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { ls, ACCENTS } from '../../coaching/store'
import { counters, extraRow, newSession, planLog, refresh, toW, wStr } from './sessionModel'
import '../../coaching/coaching.css'
import './session.css'

const REST = 90
const MODE = { warmup: 'Разминка', failure: 'Отказ', near_failure: 'Около отказа' }
const key = id => `trainer-session-${id}`
const today = () => new Date().toLocaleDateString('en-CA')
const fmt = v => Number(v || 0).toLocaleString('ru-RU', { maximumFractionDigits: 1 })
const sets = () => supabase.from('exercise_sets')

async function must(q) {
  const { data, error } = await q
  if (error) throw error
  return data
}

export default function TrainerSession({ workout, clientName, onClose }) {
  const [s, setS] = useState(() => {
    const saved = ls.get(key(workout.id))
    return saved && saved.date === today() ? refresh(saved, workout) : newSession(workout, clientName)
  })
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [rest, setRest] = useState(null)
  const [now, setNow] = useState(Date.now())
  const { total, done, volume } = counters(s)

  // Черновик в телефоне: экран погас или вкладка перезагрузилась — отметки на месте
  useEffect(() => { if (done) ls.set(key(workout.id), s) }, [s, done, workout.id])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t) }, [])
  useEffect(() => { if (rest && now >= rest) { setRest(null); navigator.vibrate?.([120, 60, 120]) } }, [now, rest])
  useEffect(() => {
    const esc = e => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const editEx = (ei, fn) => setS(x => ({ ...x, exercises: x.exercises.map((e, i) => (i === ei ? fn(e) : e)) }))
  const editRow = (ei, ri, p) => editEx(ei, e => ({ ...e, rows: e.rows.map((r, j) => (j === ri ? { ...r, ...p } : r)) }))
  const swapSet = (e, id, next, ref = next?.id ?? null) => ({
    ...e,
    sets: next ? (e.sets.some(x => x.id === id) ? e.sets.map(x => (x.id === id ? next : x)) : [...e.sets, next]) : e.sets.filter(x => x.id !== id),
    rows: e.rows.map(r => (r.ref === id ? { ...r, ref } : r)),
  })

  async function mark(ei, ri) {
    const ex = s.exercises[ei], r = ex.rows[ri]
    const reps = Math.round(toW(r.reps) ?? r.hint ?? 0)
    if (!reps) { document.getElementById(`ts-reps-${ei}-${ri}`)?.focus(); return }
    setBusy(r.key); setError('')
    try {
      const p = planLog(ex, r, reps), w = toW(r.weight)
      let next = ex, undo
      if (p.kind === 'append') {
        await must(sets().update({ actual_reps_log: p.log }).eq('id', p.set.id))
        next = swapSet(ex, p.set.id, { ...p.set, log: p.log })
        undo = { kind: 'append', id: p.set.id, at: p.at }
      } else {
        const fresh = await must(sets().insert({
          exercise_id: ex.id, set_type: r.mode, planned_weight: w, is_active: true, actual_reps_log: [reps],
          set_number: p.kind === 'replace' ? p.old.number : p.number, order_index: p.kind === 'replace' ? p.old.order : p.order,
        }).select('id').single())
        const made = { id: fresh.id, mode: r.mode, weight: w, log: [reps], number: p.old?.number ?? p.number, order: p.old?.order ?? p.order }
        if (p.kind === 'replace') await must(sets().update({ is_active: false }).eq('id', p.old.id))
        next = p.kind === 'replace' ? swapSet(ex, p.old.id, made) : swapSet(ex, made.id, made)
        undo = p.kind === 'replace' ? { kind: 'replace', id: fresh.id, old: p.old } : { kind: 'insert', id: fresh.id }
      }
      setS(x => ({ ...x, exercises: x.exercises.map((e, i) => (i !== ei ? e : {
        ...next, rows: next.rows.map(y => (y.key !== r.key ? y : { ...y, ref: p.kind === 'append' ? p.set.id : undo.id, reps: String(reps), weight: wStr(w), done: true, undo })),
      })) }))
      setNow(Date.now()); setRest(Date.now() + (r.mode === 'warmup' ? 45 : REST) * 1000)
    } catch (e) { setError('Не сохранилось: ' + (e.message || e) + '. Проверьте интернет и нажмите ещё раз.') }
    setBusy(null)
  }

  async function unmark(ei, ri) {
    const ex = s.exercises[ei], r = ex.rows[ri], u = r.undo
    const set = ex.sets.find(x => x.id === u?.id)
    setBusy(r.key); setError('')
    try {
      let next = ex
      if (set && (u.kind === 'append' || set.log.length > 1)) {
        const at = u.kind === 'append' ? u.at : 0, log = set.log.filter((_, i) => i !== at)
        await must(sets().update({ actual_reps_log: log }).eq('id', set.id))
        next = swapSet(ex, set.id, { ...set, log })
      } else if (set) {
        await must(sets().delete().eq('id', set.id))
        if (u.kind === 'replace') await must(sets().update({ is_active: true }).eq('id', u.old.id))
        next = u.kind === 'replace' ? swapSet(ex, set.id, u.old) : swapSet(ex, set.id, null)
      }
      setS(x => ({ ...x, exercises: x.exercises.map((e, i) => (i !== ei ? e : {
        ...next, rows: next.rows.map(y => (y.key !== r.key ? y : { ...y, done: false, undo: null })),
      })) }))
      setRest(null)
    } catch (e) { setError('Не получилось отменить: ' + (e.message || e)) }
    setBusy(null)
  }

  function finish() { ls.set(key(workout.id), null); onClose() }

  const active = s.exercises.findIndex(e => e.rows.some(r => !r.done))
  const mins = Math.max(0, Math.floor((now - s.startedAt) / 60000))
  const left = rest ? Math.max(0, Math.ceil((rest - now) / 1000)) : 0
  const acc = ACCENTS[0]

  return createPortal(<div className="vl ts" role="dialog" aria-label={`Тренировка: ${s.name}`} style={{ '--acc': acc.a, '--acc2': acc.b, '--acc-ink': acc.ink }}>
    <div className="vl-page vl-session">
      <button className="vl-link" onClick={onClose}><ArrowLeft size={16} /> К программе</button>
      <h1>{s.name}{s.client && <small>{s.client}</small>}</h1>
      <div className="vl-sbar"><span><b>{mins}</b> мин</span><span><b>{done}</b> из {total} подходов</span><span><b>{fmt(volume)}</b> кг поднято</span></div>
      {s.exercises.map((ex, ei) => <section key={ex.id} className={`vl-card vl-ex ${ei === active ? 'now' : ''}`}>
        <header><h2>{ei + 1}. {ex.name}</h2>{ex.rows.every(r => r.done) && <span className="vl-ok"><Check size={15} /> готово</span>}</header>
        {ex.comment && <p className="vl-tipline"><Info size={14} />{ex.comment}</p>}
        {ex.sets.some(x => x.log.length) && <p className="vl-last ts-hist">Раньше: {ex.sets.filter(x => x.log.length).map(x => <span key={x.id}><b>{x.weight == null ? 'свой вес' : `${fmt(x.weight)} кг`}</b> × {x.log.slice(-4).join(', ')}{x.log.length > 4 ? ' …' : ''}</span>)}</p>}
        <div className="vl-sets">
          {ex.rows.map((r, ri) => {
            const n = ex.rows.slice(0, ri + 1).filter(y => y.mode !== 'warmup').length
            return <div key={r.key} className={r.done ? 'done' : ''}>
              <span>{r.mode === 'warmup' ? 'Разм.' : n}<small>{r.mode === 'warmup' ? '' : MODE[r.mode].toLowerCase()}</small></span>
              <label><input inputMode="decimal" autoComplete="off" aria-label={`${ex.name}, подход ${ri + 1}, вес`} value={r.weight} disabled={r.done} placeholder="0" onChange={e => editRow(ei, ri, { weight: e.target.value })} />кг</label>
              <label><input id={`ts-reps-${ei}-${ri}`} inputMode="numeric" autoComplete="off" aria-label={`${ex.name}, подход ${ri + 1}, повторы`} value={r.reps} disabled={r.done} placeholder={r.hint ?? '—'} onChange={e => editRow(ei, ri, { reps: e.target.value.replace(/\D/g, '') })} onKeyDown={e => e.key === 'Enter' && mark(ei, ri)} />раз</label>
              <button aria-pressed={r.done} aria-label={r.done ? 'Отменить подход' : 'Подход сделан'} disabled={busy === r.key} onClick={() => (r.done ? unmark(ei, ri) : mark(ei, ri))}><Check size={20} /></button>
            </div>
          })}
        </div>
        <footer><button className="vl-link" onClick={() => editEx(ei, e => ({ ...e, rows: [...e.rows, extraRow(e)] }))}><Plus size={15} /> Подход</button>
          {ex.rows.length > 1 && !ex.rows[ex.rows.length - 1].done && !ex.rows[ex.rows.length - 1].ref && <button className="vl-link mute" onClick={() => editEx(ei, e => ({ ...e, rows: e.rows.slice(0, -1) }))}><Trash2 size={14} /> Убрать</button>}</footer>
      </section>)}
      {error && <p className="vl-err" role="alert">{error}</p>}
      <div className="vl-finish">
        <p className="vl-mute">Каждый отмеченный подход уже сохранён в программе клиента. Пустое поле «раз» — значит, как в прошлый раз.</p>
        <button className="vl-btn big" onClick={finish}>{done ? `Закончить тренировку · ${done} ${done === 1 ? 'подход' : done < 5 ? 'подхода' : 'подходов'}` : 'Закрыть'}</button>
      </div>
    </div>
    {rest && <div className="vl-rest" role="timer"><i style={{ width: `${left / REST * 100}%` }} /><Timer size={18} /><span>Отдых</span><b>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</b><button onClick={() => setRest(x => x + 30000)}>+30 с</button><button onClick={() => setRest(null)}>Пропустить</button></div>}
  </div>, document.body)
}
