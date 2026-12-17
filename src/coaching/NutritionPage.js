// src/coaching/NutritionPage.js — питание: КБЖУ, вода, неделя, фото еды
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Droplets, ImagePlus, Minus, Pencil, Plus, Salad, Send, X } from 'lucide-react'
import { useCoaching, usePhotoUrls } from './store'
import { Card } from './Shell'
import { MACROS } from './HomePage'
import { Bars, Donut, Meter } from './charts'
import { GLASS, WD, addDays, fmtDay, num, today, weekday } from './model'

export default function NutritionPage() {
  const c = useCoaching()
  const now = today()
  const [day, setDay] = useState(now)
  const byDay = new Map(c.daily.map(d => [d.day, d]))
  const t = byDay.get(day) || {}, T = c.targets
  const week = Array.from({ length: 7 }, (_, i) => addDays(now, i - 6))
  // сегодняшний день ещё не закончен — в счёт «в плане» не идёт
  const logged = week.slice(0, -1).map(d => byDay.get(d)?.kcal).filter(Boolean)
  const inPlan = T.kcal ? logged.filter(k => Math.abs(k - T.kcal) <= T.kcal * 0.1).length : null
  const glasses = Math.round((t.water_ml || 0) / GLASS), goalG = Math.round(T.water_ml / GLASS)
  const report = c.reports.find(r => r.kind === 'nutrition' && r.report_date === day)

  async function water(n) {
    try { await c.saveDaily(day, { water_ml: Math.max(0, n) * GLASS }) } catch (e) { c.notify(c.dailyReady ? 'Не сохранилось, проверьте интернет' : 'Дневник ещё не включён') }
  }
  return <div className="vl-page">
    <div className="vl-titlebar"><h1>Питание</h1>
      <div className="vl-stepper"><button onClick={() => setDay(addDays(day, -1))} aria-label="Предыдущий день"><ChevronLeft size={18} /></button><b>{day === now ? 'Сегодня' : fmtDay(day, { day: 'numeric', month: 'short', weekday: 'short' })}</b><button disabled={day >= now} onClick={() => setDay(addDays(day, 1))} aria-label="Следующий день"><ChevronRight size={18} /></button></div></div>
    <div className="vl-grid">
      <Card className="vl-c7" title="КБЖУ за день" icon={Salad} right={<button className="vl-link" onClick={() => c.openSheet(day)}><Pencil size={14} /> {t.kcal == null ? 'Внести' : 'Изменить'}</button>}>
        <div className="vl-macro">
          <Donut key={day} size={190} parts={MACROS.map(x => ({ label: x.label, color: x.color, value: (t[x.k] || 0) * x.kcal }))}><b>{num(t.kcal)}</b><small>{T.kcal ? `из ${num(T.kcal)} ккал` : 'ккал'}</small></Donut>
          <div>{MACROS.map(x => <div key={x.k}><p><i style={{ background: x.color }} />{x.label}<b>{num(t[x.k])}</b>{T[x.k] ? ` / ${num(T[x.k])}` : ''} г</p>
            <span className="vl-meter"><i style={{ width: `${T[x.k] ? Math.min(100, (t[x.k] || 0) / T[x.k] * 100) : t[x.k] ? 100 : 0}%`, background: x.color }} /></span></div>)}
            {T.kcal ? (t.kcal != null && <p className="vl-mute">{t.kcal <= T.kcal ? `Осталось ${num(T.kcal - t.kcal)} ккал` : `Сверх цели на ${num(t.kcal - T.kcal)} ккал`}</p>) : <p className="vl-mute">Тренер ещё не задал цель по калориям.</p>}</div>
        </div>
      </Card>
      <Card className="vl-c5" title="Вода" icon={Droplets} right={<small>стакан {GLASS} мл</small>}>
        <p className="vl-big">{num(glasses * GLASS / 1000, 2)}<u>из {num(T.water_ml / 1000, 1)} л</u></p>
        <div className="vl-glasses">{Array.from({ length: Math.max(goalG, glasses) }, (_, i) => <button key={i} aria-label={`${i + 1} стакан`} aria-pressed={i < glasses} onClick={() => water(i + 1 === glasses ? i : i + 1)}><i /></button>)}</div>
        <div className="vl-row"><button className="vl-icon-btn" onClick={() => water(glasses - 1)} disabled={!glasses} aria-label="Убрать стакан"><Minus size={18} /></button><Meter value={glasses / goalG} label="Вода" /><button className="vl-icon-btn" onClick={() => water(glasses + 1)} aria-label="Добавить стакан"><Plus size={18} /></button></div>
      </Card>
      <Card className="vl-c5" title="Калории за неделю" right={inPlan != null && <small>в плане {inPlan} из {logged.length}</small>}>
        <Bars data={week.map(d => ({ label: WD[weekday(d)], title: fmtDay(d), value: byDay.get(d)?.kcal }))} goal={T.kcal} unit=" ккал" height={150} />
      </Card>
      <PhotoReport key={day} day={day} report={report} />
    </div>
  </div>
}

function PhotoReport({ day, report }) {
  const c = useCoaching()
  const [files, setFiles] = useState([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const input = useRef(null)
  const urls = usePhotoUrls(report?.photos || [])
  const previews = useMemo(() => files.map(f => URL.createObjectURL(f)), [files])
  useEffect(() => () => previews.forEach(u => URL.revokeObjectURL(u)), [previews])
  async function send() {
    setError(''); setBusy('Загружаю…')
    try {
      await c.addNutrition(day, files, text.trim(), (i, n) => setBusy(`Загружаю ${i} из ${n}…`))
      setFiles([]); setText(''); c.notify('Фото у тренера')
    } catch (e) { setError('Не отправилось: ' + (e.message || e)) }
    setBusy('')
  }
  return <Card className="vl-c7" title="Фото еды и FatSecret" icon={ImagePlus} right={report && <small>{report.seen_at ? 'тренер посмотрел' : 'ждёт просмотра'}</small>}>
    <div className="vl-photos">
      {(report?.photos || []).map(p => <img key={p} src={urls[p]} alt="Фото еды" />)}
      {previews.map((u, i) => <span key={u}><img src={u} alt="Готово к отправке" /><button onClick={() => setFiles(f => f.filter((_, j) => j !== i))} aria-label="Убрать фото"><X size={14} /></button></span>)}
      <button className="add" onClick={() => input.current.click()}><ImagePlus size={22} />Добавить фото</button>
      <input ref={input} id="food-files" type="file" accept="image/*" multiple hidden onChange={e => { setFiles(f => [...f, ...Array.from(e.target.files || [])].slice(0, 20)); e.target.value = '' }} />
    </div>
    {files.length > 0 && <><textarea id="food-note" rows={2} value={text} onChange={e => setText(e.target.value)} placeholder="Комментарий: самочувствие, срывы, вопросы" />
      <button className="vl-btn" onClick={send} disabled={!!busy}><Send size={16} /> {busy || 'Отправить тренеру'}</button></>}
    {error && <p className="vl-err" role="alert">{error}</p>}
    {report?.text && <p className="vl-mute">{report.text}</p>}
    {report?.trainer_comment && <p className="vl-answer"><b>Тренер</b>{report.trainer_comment}</p>}
  </Card>
}
