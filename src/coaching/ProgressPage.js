// src/coaching/ProgressPage.js — вес, замеры, рекорды, фото до/после
import { useMemo, useRef, useState } from 'react'
import { Camera, CalendarCheck, Ruler, Scale, Trophy } from 'lucide-react'
import { useCoaching, usePhotoUrls } from './store'
import { Card } from './Shell'
import { Line } from './charts'
import { activeDays, addDays, diffDays, exerciseHistory, fmtDay, num, plural, programHistory, records, today, trainedDays, weekStart } from './model'

const RANGES = [[30, '30 дней'], [90, '3 месяца'], [365, 'Год']]
const sign = (v, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}`

export default function ProgressPage() {
  const c = useCoaching()
  const now = today()
  const [range, setRange] = useState(90)
  const pts = (k, days) => c.daily.filter(d => d[k] != null && d.day >= addDays(now, -days)).map(d => ({ x: diffDays(d.day, now), y: d[k], title: fmtDay(d.day) }))
  const w = pts('weight', range), first = w[0]?.y, last = w[w.length - 1]?.y
  const goal = c.targets.weight
  // В зале веса записывает тренер в программе, на ведении — сам клиент в отчётах
  const history = useMemo(() => [...exerciseHistory(c.reports), ...(c.hasSessions ? programHistory(c.programs) : [])].sort((a, b) => (a.date < b.date ? -1 : 1)), [c.reports, c.programs, c.hasSessions])
  const recs = useMemo(() => records(history), [history])
  const [ex, setEx] = useState(null)
  const sel = recs.find(r => r.key === ex) || recs[0]
  const exPts = sel ? [...new Map(history.filter(h => h.key === sel.key).map(h => [h.date, h])).values()].map(h => ({ x: diffDays(h.date, now), y: h.top, title: `${fmtDay(h.date)} × ${h.topReps}` })) : []
  return <div className="vl-page">
    <h1>Прогресс</h1>
    <div className="vl-grid">
      <Card className="vl-c8" title="Вес" icon={Scale} right={<div className="vl-seg">{RANGES.map(([v, l]) => <button key={v} aria-pressed={range === v} onClick={() => setRange(v)}>{l}</button>)}</div>}>
        <p className="vl-big">{num(last, 1)}<u>кг</u>{w.length > 1 && <em>{sign(last - first)} кг</em>}{goal && last != null && <small>{Math.abs(last - goal) < 0.3 ? 'цель достигнута' : `до цели ${num(goal, 1)} кг осталось ${num(Math.abs(last - goal), 1)}`}</small>}</p>
        <Line points={w} unit=" кг" goal={goal} height={210} />
      </Card>
      <Card className="vl-c4" title="Замеры" icon={Ruler} right={<button className="vl-link" onClick={() => c.openSheet()}>Внести</button>}>
        <ul className="vl-list">{[['waist', 'Талия'], ['chest', 'Грудь'], ['hips', 'Бёдра']].map(([k, l]) => {
          const p = pts(k, 365), a = p[0], b = p[p.length - 1]
          return <li key={k}><span>{l}<small>{b ? b.title : 'ещё не измеряли'}</small></span><b>{num(b?.y, 1)}{b ? ' см' : ''}</b><em>{p.length > 1 ? `${sign(b.y - a.y)} см` : ''}</em></li>
        })}</ul>
      </Card>
      <Card className="vl-c5" title="Рекорды" icon={Trophy} right={<small>лучший вес</small>}>
        {recs.length ? <ul className="vl-list pick">{recs.slice(0, 6).map(r => <li key={r.key}><button aria-pressed={r.key === sel.key} onClick={() => setEx(r.key)}><span>{r.name}<small>{fmtDay(r.date)}</small></span><b>{num(r.top, 2)} × {r.topReps}</b><em>{r.top > r.first ? `+${num(r.top - r.first, 2)} кг` : ''}</em></button></li>)}</ul>
          : <p className="vl-empty">{c.hasSessions ? 'Рекорды появятся, когда тренер запишет рабочие веса и повторы.' : 'Рекорды появятся после первой тренировки из журнала.'}</p>}
      </Card>
      <Card className="vl-c7" title={sel ? sel.name : 'Рост рабочих весов'} right={sel && <small>{sel.times} {c.hasSessions ? plural(sel.times, 'запись', 'записи', 'записей') : plural(sel.times, 'тренировка', 'тренировки', 'тренировок')}</small>}><Line points={exPts} unit=" кг" height={320} /></Card>
      <Heat />
      <Photos />
    </div>
  </div>
}

// 12 недель: насколько полно заполнен каждый день
function Heat() {
  const c = useCoaching()
  const now = today(), start = addDays(weekStart(now), -11 * 7)
  const days = activeDays(c.daily, c.reports, c.sessions), trained = trainedDays(c.reports, c.sessions)
  const by = new Map(c.daily.map(d => [d.day, d]))
  const level = d => {
    if (!days.has(d)) return 0
    const r = by.get(d) || {}, rep = trained.has(d)
    return Math.min(4, 1 + (rep ? 2 : 0) + (r.kcal ? 1 : 0) + (r.steps >= c.targets.steps ? 1 : 0))
  }
  const list = Array.from({ length: 84 }, (_, i) => addDays(start, i)).filter(d => d <= now)
  const n = list.filter(d => days.has(d)).length
  return <Card className="vl-c5" title="Регулярность" icon={CalendarCheck} right={<small>12 недель</small>}>
    <p className="vl-big">{n}<u>{plural(n, 'день', 'дня', 'дней')} с записями из {list.length}</u></p>
    <div className="vl-heat" role="img" aria-label={`${n} дней с записями из ${list.length}`}>{list.map(d => <i key={d} data-l={level(d)} title={`${fmtDay(d)}: ${days.has(d) ? 'есть записи' : 'пусто'}`} />)}</div>
    <p className="vl-mute">Ярче — день с тренировкой, питанием и шагами.</p>
  </Card>
}

function Photos() {
  const c = useCoaching()
  const days = c.daily.filter(d => d.photos?.length)
  const urls = usePhotoUrls(days.flatMap(d => d.photos))
  const [a, setA] = useState(null), [b, setB] = useState(null)
  const [busy, setBusy] = useState(false)
  const input = useRef(null)
  const before = days.find(d => d.day === a) || days[0], after = days.find(d => d.day === b) || days[days.length - 1]
  async function add(e) {
    const files = Array.from(e.target.files || []).slice(0, 4); e.target.value = ''
    if (!files.length) return
    setBusy(true)
    try {
      const day = today(), paths = await c.upload(files)
      await c.saveDaily(day, { photos: [...(c.daily.find(d => d.day === day)?.photos || []), ...paths] })
      setB(null); c.notify('Фото добавлено')
    } catch (err) { c.notify(c.dailyReady ? 'Фото не загрузилось, попробуйте ещё раз' : 'Дневник ещё не включён') }
    setBusy(false)
  }
  const side = (d, set, label) => <figure><img src={urls[d.photos[0]]} alt={`${label}, ${fmtDay(d.day)}`} />
    <figcaption>{label}<select id={`photo-${label}`} aria-label={`${label}: дата`} value={d.day} onChange={e => set(e.target.value)}>{days.map(x => <option key={x.day} value={x.day}>{fmtDay(x.day, { day: 'numeric', month: 'short' })}{x.weight ? ` · ${num(x.weight, 1)} кг` : ''}</option>)}</select></figcaption></figure>
  return <Card className="vl-c7" title="Фото до и после" icon={Camera} right={<button className="vl-link" disabled={busy} onClick={() => input.current.click()}>{busy ? 'Загружаю…' : 'Добавить фото'}</button>}>
    <input ref={input} id="progress-files" type="file" accept="image/*" multiple hidden onChange={add} />
    {days.length > 1 ? <div className="vl-ba">{side(before, setA, 'До')}{side(after, setB, 'После')}</div>
      : <p className="vl-empty">{days.length ? 'Первое фото есть. Добавьте следующее через 2–4 недели — увидите разницу рядом.' : 'Сделайте первое фото сегодня: тот же свет, та же поза раз в 2–4 недели.'} Видите только вы и тренер.</p>}
  </Card>
}
