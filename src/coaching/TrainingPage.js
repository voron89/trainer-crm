// src/coaching/TrainingPage.js — неделя, программа и живой журнал тренировки
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, BarChart3, CalendarDays, Check, ChevronDown, Dumbbell, Info, Play, Plus, Timer, Trash2 } from 'lucide-react'
import { ls, useCoaching } from './store'
import { Card } from './Shell'
import Body from './Body'
import { Bars } from './charts'
import { dayName } from './SchedulePage'
import { MODE_LABELS, MUSCLE_LABELS, WD, addDays, doneThisWeek, exerciseHistory, fmtDay, lastResult, nextInTurn, nextSessions, num, packageBalance, planSets, plural, sessionDay, sessionTime, sessionToText, sessionWeek, toNum, today, trainedDays, weekStart, weeklyVolume, weekday, workoutMuscles } from './model'

const kg = w => (Number(w) ? `${num(w, 2)} кг` : 'свой вес')
const key = id => `vl-session-${id}`

export default function TrainingPage() {
  const { workouts, reports, client, sessions, payments, hasSessions } = useCoaching()
  const now = today(), start = weekStart(now)
  const [open, setOpen] = useState(() => (workouts.find(w => w.day_of_week === weekday(now)) || workouts[0])?.id)
  const vol = useMemo(() => weeklyVolume(exerciseHistory(reports), 8, now), [reports, now])
  const draft = ls.get(key(client.id)), next = nextSessions(sessions)[0]
  const cur = vol[7].value, prev = vol[6].value
  const { done, plan } = hasSessions ? sessionWeek(reports, sessions, now) : { done: doneThisWeek(reports), plan: workouts.length }
  const trained = trainedDays(reports, sessions), b = packageBalance(client, payments, sessions)
  return <div className="vl-page">
    <h1>Тренировки</h1>
    {draft && <Link className="vl-resume" to="/my-session"><Timer size={18} /><span><b>Тренировка не закончена</b>{draft.name}</span>Продолжить</Link>}
    <div className="vl-grid">
      <Card className="vl-c7" title="Эта неделя" right={<small>{done} из {plan}</small>}>
        <div className="vl-week">{[0, 1, 2, 3, 4, 5, 6].map(i => {
          const d = addDays(start, i), w = workouts.find(x => x.day_of_week === i + 1)
          const ok = trained.has(d), s = sessions.find(x => x.status === 'planned' && sessionDay(x) === d)
          return <button key={i} disabled={!w} className={`${d === now ? 'now' : ''} ${ok ? 'ok' : ''} ${s ? 'ses' : ''}`} onClick={() => setOpen(w.id)}>
            <small>{WD[i + 1]}</small><b>{Number(d.slice(8))}</b><span>{ok ? <Check size={16} /> : s ? <em>{sessionTime(s)}</em> : w && !hasSessions ? <Dumbbell size={16} /> : '·'}</span></button>
        })}</div>
      </Card>
      {hasSessions && !vol.some(v => v.value) ? <Card className="vl-c5" title="Тренировки с тренером" icon={CalendarDays} right={<Link to="/my-schedule">Расписание</Link>}>
        <p className="vl-big">{b.free ? b.used : b.left}<u>{b.free ? 'проведено' : 'осталось в пакете'}</u></p>
        <p className="vl-mute">{next ? `Следующая: ${dayName(sessionDay(next)).toLowerCase()} в ${sessionTime(next)}.` : 'Следующая дата ещё не назначена.'}{b.unpaid ? ` Не оплачено: ${b.unpaid}.` : ''}</p>
      </Card> : <Card className="vl-c5" title="Поднято за неделю" icon={BarChart3}>
        <p className="vl-big">{num(cur / 1000, 1)}<u>тонн</u>{prev > 0 && <em>прошлая {num(prev / 1000, 1)}</em>}</p>
        <Bars height={74} data={vol.map(v => ({ label: fmtDay(v.from, { day: 'numeric', month: 'numeric' }), title: `неделя с ${fmtDay(v.from)}`, value: v.value }))} fmt={v => num(v / 1000, 1)} unit=" т" />
      </Card>}
    </div>
    {!workouts.length && <Card><p className="vl-empty">Тренер ещё не назначил программу. Как только она появится, здесь будут дни, упражнения и рабочие веса.</p></Card>}
    {workouts.map(w => {
      const on = open === w.id, m = workoutMuscles(w)
      return <Card key={w.id} className="vl-day">
        <button className="vl-day-head" aria-expanded={on} onClick={() => setOpen(on ? null : w.id)}>
          <span className="vl-dow">{w.day_of_week ? WD[w.day_of_week] : <Dumbbell size={17} />}</span>
          <span><b>{w.name}</b><small>{w.exercises.length} {plural(w.exercises.length, 'упражнение', 'упражнения', 'упражнений')}{m.main.length ? ' · ' + m.main.map(x => MUSCLE_LABELS[x].toLowerCase()).join(', ') : ''}</small></span><ChevronDown size={18} /></button>
        {on && <div className="vl-day-in">
          <div className="vl-day-body"><Body main={m.main} light={m.light} /><Link className="vl-btn" to={`/my-session?w=${w.id}`}><Play size={16} /> {hasSessions ? 'Записать самому' : 'Начать тренировку'}</Link></div>
          <ol>{w.exercises.map(ex => {
            const last = lastResult(reports, ex.name)
            return <li key={ex.id}><b>{ex.name}</b>
              <p>{['warmup', 'failure', 'near_failure'].map(mode => {
                const sets = (ex.exercise_sets || []).filter(s => s.is_active !== false && s.set_type === mode)
                return sets.length > 0 && <span key={mode} className={mode}>{MODE_LABELS[mode]}: {sets.map(s => `${kg(s.planned_weight)}${s.planned_reps ? ` × ${s.planned_reps}` : s.actual_reps_log?.length ? ` × ${s.actual_reps_log.join(', ')}` : ''}`).join(' · ')}</span>
              })}</p>
              {ex.trainer_comment && <p className="vl-tipline"><Info size={14} />{ex.trainer_comment}</p>}
              {last && <small>В прошлый раз, {fmtDay(last.date)}: {last.sets.map(s => `${num(s.weight, 2)}×${s.reps}`).join(', ')}</small>}</li>
          })}</ol>
        </div>}
      </Card>
    })}
  </div>
}

const newSession = (w, reports) => ({
  workoutId: w.id, name: w.name, date: today(), startedAt: Date.now(), note: '',
  exercises: w.exercises.map(ex => {
    const last = lastResult(reports, ex.name)
    const sets = planSets(ex)
    return {
      id: ex.id, name: ex.name, comment: ex.trainer_comment || '', last,
      sets: sets.length ? sets : (last?.sets || [{ weight: '', reps: null }, {}, {}]).map(s => ({ mode: 'failure', weight: s.weight == null ? '' : String(s.weight).replace('.', ','), hint: s.reps ?? null, reps: '', done: false })),
    }
  }),
})

const REST = 90

export function SessionPage() {
  const c = useCoaching()
  const { client, workouts, reports } = c
  const nav = useNavigate()
  const [params] = useSearchParams()
  const want = params.get('w')
  const [s, setS] = useState(() => {
    const saved = ls.get(key(client.id))
    if (saved && (!want || saved.workoutId === want || saved.exercises.some(e => e.sets.some(x => x.done)))) return saved
    const w = workouts.find(x => x.id === want) || nextInTurn(workouts, reports)
    return w ? newSession(w, reports) : null
  })
  const [rest, setRest] = useState(null)        // до какого момента отдых
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ask, setAsk] = useState(false)
  const finished = useRef(false)

  // Черновик живёт в телефоне: закрыли вкладку — тренировка не потерялась
  useEffect(() => { if (s && !finished.current && s.exercises.some(e => e.sets.some(x => x.done))) ls.set(key(client.id), s) }, [s, client.id])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t) }, [])
  useEffect(() => { if (rest && now >= rest) { setRest(null); navigator.vibrate?.([120, 60, 120]) } }, [now, rest])

  if (!s) return <div className="vl-page"><Card><p className="vl-empty">Программы пока нет — журнал откроется, когда тренер её назначит.</p></Card></div>

  const patchSet = (ei, si, p) => setS(x => ({ ...x, exercises: x.exercises.map((e, i) => (i !== ei ? e : { ...e, sets: e.sets.map((y, j) => (j !== si ? y : { ...y, ...p })) })) }))
  const patchEx = (ei, fn) => setS(x => ({ ...x, exercises: x.exercises.map((e, i) => (i !== ei ? e : { ...e, sets: fn(e.sets) })) }))
  const all = s.exercises.flatMap(e => e.sets), done = all.filter(x => x.done)
  const volume = done.filter(x => x.mode !== 'warmup').reduce((a, x) => a + (toNum(x.weight) || 0) * Number(x.reps || 0), 0)
  const mins = Math.max(0, Math.floor((now - s.startedAt) / 60000))
  const active = s.exercises.findIndex(e => e.sets.some(x => !x.done))

  function toggle(ei, si) {
    const x = s.exercises[ei].sets[si]
    if (x.done) return patchSet(ei, si, { done: false })
    const reps = toNum(x.reps) ?? x.hint
    if (!reps) { document.getElementById(`reps-${ei}-${si}`)?.focus(); return }
    patchSet(ei, si, { done: true, reps: String(Math.round(reps)), weight: x.weight === '' ? '0' : x.weight })
    setNow(Date.now()); setRest(Date.now() + (x.mode === 'warmup' ? 45 : REST) * 1000)
  }

  async function finish() {
    setBusy(true); setError('')
    try {
      await c.addWorkout(s.date, sessionToText(s, mins > 240 ? 0 : mins))
      finished.current = true; ls.set(key(client.id), null)
      c.notify('Отчёт отправлен тренеру'); nav('/my-reports')
    } catch (e) { setError('Не отправилось: ' + (e.message || e) + '. Тренировка сохранена в телефоне — попробуйте ещё раз.'); setBusy(false) }
  }
  function drop() { finished.current = true; ls.set(key(client.id), null); nav('/my-workouts') }

  const left = rest ? Math.max(0, Math.ceil((rest - now) / 1000)) : 0
  return <div className="vl-page vl-session">
    <Link className="vl-link" to="/my-workouts"><ArrowLeft size={16} /> К программе</Link>
    <h1>{s.name}</h1>
    <div className="vl-sbar"><span><b>{mins}</b> мин</span><span><b>{done.length}</b> из {all.length} подходов</span><span><b>{num(volume)}</b> кг поднято</span></div>
    {s.exercises.map((ex, ei) => <Card key={ex.id} className={`vl-ex ${ei === active ? 'now' : ''}`}>
      <header><h2>{ei + 1}. {ex.name}</h2>{ex.sets.every(x => x.done) && <span className="vl-ok"><Check size={15} /> готово</span>}</header>
      {ex.comment && <p className="vl-tipline"><Info size={14} />{ex.comment}</p>}
      {ex.last && <p className="vl-last">В прошлый раз, {fmtDay(ex.last.date)}: <b>{ex.last.sets.map(x => `${num(x.weight, 2)}×${x.reps}`).join(', ')}</b></p>}
      <div className="vl-sets">
        {ex.sets.map((x, si) => <div key={si} className={x.done ? 'done' : ''}>
          <span>{x.mode === 'warmup' ? 'Разм.' : `${ex.sets.slice(0, si + 1).filter(y => y.mode !== 'warmup').length}`}<small>{x.mode === 'warmup' ? '' : MODE_LABELS[x.mode].toLowerCase()}</small></span>
          <label><input id={`w-${ei}-${si}`} inputMode="decimal" autoComplete="off" aria-label={`${ex.name}, подход ${si + 1}, вес`} value={x.weight} disabled={x.done} placeholder="0" onChange={e => patchSet(ei, si, { weight: e.target.value })} />кг</label>
          <label><input id={`reps-${ei}-${si}`} inputMode="numeric" autoComplete="off" aria-label={`${ex.name}, подход ${si + 1}, повторы`} value={x.reps} disabled={x.done} placeholder={x.hint ?? '—'} onChange={e => patchSet(ei, si, { reps: e.target.value })} />раз</label>
          <button aria-pressed={x.done} aria-label={x.done ? 'Отменить подход' : 'Подход сделан'} onClick={() => toggle(ei, si)}><Check size={20} /></button>
        </div>)}
      </div>
      <footer><button className="vl-link" onClick={() => patchEx(ei, sets => [...sets, { mode: 'failure', hint: null, ...(({ mode, weight, hint }) => ({ mode: mode === 'warmup' ? 'failure' : mode, weight, hint }))(sets[sets.length - 1] || { weight: '' }), reps: '', done: false }])}><Plus size={15} /> Подход</button>
        {ex.sets.length > 1 && !ex.sets[ex.sets.length - 1].done && <button className="vl-link mute" onClick={() => patchEx(ei, sets => sets.slice(0, -1))}><Trash2 size={14} /> Убрать последний</button>}</footer>
    </Card>)}
    <Card title="Заметка тренеру"><textarea id="session-note" rows={2} value={s.note} placeholder="Самочувствие, боль, что было тяжело" onChange={e => setS({ ...s, note: e.target.value })} /></Card>
    {error && <p className="vl-err" role="alert">{error}</p>}
    <div className="vl-finish"><button className="vl-btn big" disabled={busy || !done.length} onClick={finish}>{busy ? 'Отправляю…' : done.length ? 'Закончить и отправить тренеру' : 'Отметьте первый подход'}</button>
      {done.length > 0 && (ask ? <span>Удалить запись этой тренировки? <button className="vl-link" onClick={drop}>Удалить</button><button className="vl-link mute" onClick={() => setAsk(false)}>Оставить</button></span> : <button className="vl-link mute" onClick={() => setAsk(true)}>Отменить тренировку</button>)}</div>
    {rest && <div className="vl-rest" role="timer"><i style={{ width: `${left / REST * 100}%` }} /><Timer size={18} /><span>Отдых</span><b>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</b><button onClick={() => setRest(r => r + 30000)}>+30 с</button><button onClick={() => setRest(null)}>Пропустить</button></div>}
  </div>
}
