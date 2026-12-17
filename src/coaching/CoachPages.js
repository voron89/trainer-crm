// src/coaching/CoachPages.js — отчёты с ответами тренера и оплата
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CreditCard, Dumbbell, FileText, Salad, Send, Trash2 } from 'lucide-react'
import { useCoaching, usePhotoUrls } from './store'
import { Card } from './Shell'
import WorkoutReportView from '../components/reports/WorkoutReportView'
import { parseReport } from '../lib/parseReport'
import { Meter } from './charts'
import { diffDays, fmtDay, num, packageBalance, paidUntil, plural, today } from './model'

export function ReportsPage() {
  const c = useCoaching()
  const [filter, setFilter] = useState('all')
  const [limit, setLimit] = useState(12)
  const [paste, setPaste] = useState(false)
  const [zoom, setZoom] = useState(null)
  const list = c.reports.filter(r => filter === 'all' || (filter === 'answer' ? r.trainer_comment : r.kind === filter))
  const shown = list.slice(0, limit)
  const urls = usePhotoUrls(shown.flatMap(r => r.photos || []))
  return <div className="vl-page">
    <div className="vl-titlebar"><h1>Отчёты</h1><button className="vl-btn ghost" onClick={() => setPaste(p => !p)}><FileText size={16} /> Вставить текстом</button></div>
    {paste && <PasteReport onDone={() => setPaste(false)} />}
    <div className="vl-seg wide">{[['all', 'Все'], ['answer', 'С ответом'], ['workout', 'Тренировки'], ['nutrition', 'Питание']].map(([v, l]) => <button key={v} aria-pressed={filter === v} onClick={() => setFilter(v)}>{l}</button>)}</div>
    {!list.length && <Card><p className="vl-empty">Здесь пока пусто. Отчёт о тренировке уйдёт сам, когда закончите её в журнале, а фото еды — из раздела <Link to="/my-nutrition">«Питание»</Link>.</p></Card>}
    <div className="vl-feed">{shown.map(r => <ReportItem key={r.id} r={r} urls={urls} onZoom={setZoom} older={c.reports.filter(x => x.kind === 'workout' && x.id !== r.id && x.created_at < r.created_at)} />)}</div>
    {list.length > limit && <button className="vl-btn ghost" onClick={() => setLimit(l => l + 12)}>Показать ещё</button>}
    {zoom && <div className="vl-zoom" onClick={() => setZoom(null)}><img src={zoom} alt="" /></div>}
  </div>
}

function ReportItem({ r, urls, older, onZoom }) {
  const c = useCoaching()
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState(false)
  const names = r.kind === 'workout' ? parseReport(r.text).flatMap(d => d.exercises.map(e => e.name)) : []
  const remove = async () => { try { await c.deleteReport(r); c.notify('Отчёт удалён') } catch (e) { c.notify('Не получилось удалить') } }
  return <Card>
    <header><h2><span className="vl-ico">{r.kind === 'workout' ? <Dumbbell size={16} /> : <Salad size={16} />}</span><span>{r.kind === 'workout' ? 'Тренировка' : 'Питание'}<small>{fmtDay(r.report_date, { day: 'numeric', month: 'long', weekday: 'short' })}{r.source === 'bot' ? ', из Telegram' : ''}</small></span></h2><small>{r.seen_at ? 'тренер посмотрел' : 'ждёт просмотра'}</small></header>
    {r.photos?.length > 0 && <div className="vl-photos">{r.photos.map(p => <button key={p} onClick={() => urls[p] && onZoom(urls[p])} aria-label="Открыть фото"><img src={urls[p]} alt="Фото из отчёта" loading="lazy" /></button>)}</div>}
    {r.kind === 'nutrition' && r.text && <p>{r.text}</p>}
    {r.kind === 'workout' && (open ? <WorkoutReportView report={r} older={older} /> : <p className="vl-mute">{names.join(', ') || r.text?.slice(0, 160)}</p>)}
    {r.trainer_comment && <p className="vl-answer"><b>Тренер</b>{r.trainer_comment}</p>}
    <footer>{r.kind === 'workout' && <button className="vl-link" onClick={() => setOpen(o => !o)}>{open ? 'Свернуть' : 'Подходы и сравнение'}</button>}
      {ask ? <><button className="vl-link danger" onClick={remove}>Удалить отчёт</button><button className="vl-link mute" onClick={() => setAsk(false)}>Оставить</button></> : <button className="vl-link mute" onClick={() => setAsk(true)} aria-label="Удалить отчёт"><Trash2 size={15} /></button>}</footer>
  </Card>
}

function PasteReport({ onDone }) {
  const c = useCoaching()
  const [text, setText] = useState('')
  const [date, setDate] = useState(today())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const n = useMemo(() => parseReport(text).reduce((a, d) => a + d.exercises.length, 0), [text])
  async function send() {
    setBusy(true); setError('')
    try { await c.addWorkout(date, text.trim()); c.notify('Отчёт отправлен тренеру'); onDone() } catch (e) { setError('Не отправилось: ' + (e.message || e)); setBusy(false) }
  }
  return <Card title="Тренировка текстом" right={<input type="date" id="paste-date" aria-label="Дата тренировки" value={date} max={today()} onChange={e => setDate(e.target.value || today())} />}>
    <textarea id="paste-text" rows={8} value={text} onChange={e => setText(e.target.value)} placeholder={'👉🏻День 1\n\n📌Жим гантелей лёжа\nОтказ\n32х10,9,9'} />
    {text.trim() && <p className="vl-mute">{n ? `Вижу ${n} ${plural(n, 'упражнение', 'упражнения', 'упражнений')}, можно отправлять.` : 'Пока не вижу упражнений: отметьте каждое 📌 и пишите «вес х повторы».'}</p>}
    {error && <p className="vl-err" role="alert">{error}</p>}
    <button className="vl-btn" disabled={busy || !text.trim()} onClick={send}><Send size={16} /> {busy ? 'Отправляю…' : 'Отправить'}</button>
  </Card>
}

export function PaymentsPage() {
  const { payments, client, sessions, hasSessions } = useCoaching()
  const until = paidUntil(payments), left = until ? diffDays(until, today()) : null
  const free = client.free_of_charge
  return <div className="vl-page"><h1>{hasSessions ? 'Оплата' : 'Оплата ведения'}</h1><div className="vl-grid">
    {hasSessions ? <PackageCard {...packageBalance(client, payments, sessions)} /> : <Card className="vl-c5" title="Статус" icon={CreditCard}>
      <p className="vl-big">{free ? 'Без оплаты' : until ? (left >= 0 ? fmtDay(until) : 'Закончилось') : 'Нет оплаты'}</p>
      <p className="vl-mute">{free ? 'Тренер ведёт вас бесплатно.' : !until ? 'Как только тренер отметит оплату, здесь появится дата.' : left >= 0 ? `Ведение оплачено. ${left === 0 ? 'Сегодня последний день.' : `Осталось ${left} ${plural(left, 'день', 'дня', 'дней')}.`}` : `Оплаченный период закончился ${fmtDay(until)}. Напишите тренеру, чтобы продлить.`}</p>
    </Card>}
    <Card className="vl-c7" title="История"><ul className="vl-list">{payments.map(p => <li key={p.id}><span>{p.period_start && p.period_end ? `${fmtDay(p.period_start, { day: 'numeric', month: 'short' })} — ${fmtDay(p.period_end, { day: 'numeric', month: 'short' })}` : p.package_size ? `${p.package_size} ${plural(p.package_size, 'тренировка', 'тренировки', 'тренировок')}` : 'Ведение'}<small>{fmtDay(p.payment_date, { day: 'numeric', month: 'long', year: 'numeric' })}</small></span><b>{num(p.amount)} грн</b><em>{p.status === 'paid' ? 'оплачено' : p.status === 'overdue' ? 'просрочено' : 'ожидает'}</em></li>)}</ul>
      {!payments.length && <p className="vl-empty">Оплат пока нет.</p>}</Card>
  </div></div>
}

const trainings = n => `${n} ${plural(n, 'тренировка', 'тренировки', 'тренировок')}`
function PackageCard({ bought, used, left, unpaid, free, low }) {
  return <Card className="vl-c5" title={free ? 'Статус' : 'Осталось тренировок'} icon={CreditCard}>
    <p className="vl-big">{free ? 'Без оплаты' : left}{!free && bought > 0 && <u>из {bought}</u>}</p>
    {!free && bought > 0 && <Meter value={left / bought} label="Остаток тренировок" />}
    {unpaid > 0 && <p className="vl-note"><b>Не оплачено: {trainings(unpaid)}.</b> Новая оплата сначала закроет их.</p>}
    <p className="vl-mute">{free ? `Тренер занимается с вами бесплатно. Проведено: ${trainings(used)}.`
      : !bought && !used ? 'Как только тренер отметит оплату, здесь появится остаток.'
      : `Проведено всего: ${trainings(used)}.${low && !unpaid ? ' Пора продлить, напишите тренеру.' : ''}`}</p>
  </Card>
}
