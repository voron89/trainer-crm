// src/coaching/Shell.js — каркас кабинета: меню, шапка, форма «Внести день»
import { useEffect, useRef, useState } from 'react'
import { NavLink, Link, useLocation } from 'react-router-dom'
import { CalendarDays, MessageCircle, HeartPulse, LayoutGrid, Dumbbell, Salad, TrendingUp, MessageSquareText, CreditCard, Settings, Plus, Palette, Flame, X, Check, ChevronRight } from 'lucide-react'
import { ACCENTS, useCoaching } from './store'
import { WD, activeDays, addDays, fmtDay, kcalFrom, plural, streak, toNum, today, weekStart, weekday } from './model'
import '../components/chat/chat.css'
import './coaching.css'

const NAV = [
  { to: '/my-home', label: 'Главная', icon: LayoutGrid },
  { to: '/my-workouts', label: 'Тренировки', short: 'План', icon: Dumbbell },
  { to: '/my-nutrition', label: 'Питание', icon: Salad },
  { to: '/my-stats', label: 'Прогресс', icon: TrendingUp },
  { to: '/my-chat', label: 'Чат', icon: MessageCircle },
  { to: '/my-schedule', label: 'Расписание', icon: CalendarDays, sessions: true },
  { to: '/my-reports', label: 'Отчёты', icon: MessageSquareText },
  { to: '/my-payments', label: 'Оплата', icon: CreditCard },
  { to: '/my-health', label: 'Здоровье', icon: HeartPulse },
  { to: '/settings', label: 'Профиль', icon: Settings },
]

// Расписание есть только у тех, кто занимается с тренером по записи; в демо нет профиля
const navFor = c => NAV.filter(n => !(c.demo && n.to === '/settings') && !(n.sessions && !c.hasSessions))

export function Card({ title, icon: Icon, right, children, className = '', ...rest }) {
  return <section className={`vl-card ${className}`} {...rest}>
    {title && <header><h2>{Icon && <span className="vl-ico"><Icon size={16} /></span>}{title}</h2>{right}</header>}
    {children}
  </section>
}

export default function Shell({ children }) {
  const c = useCoaching()
  const { pathname } = useLocation()
  const main = useRef(null)
  useEffect(() => { window.scrollTo(0, 0) }, [pathname])
  const nav = navFor(c)
  const style = { '--acc': c.accent.a, '--acc2': c.accent.b, '--acc-ink': c.accent.ink }
  return (
    <div className="vl" style={style}>
      <nav className="vl-side" aria-label="Разделы">
        <Logo />
        <div className="vl-nav">{nav.map(({ to, label, icon: Icon }) => <NavLink key={to} to={to}><Icon size={18} />{label}{to === '/my-chat' && <Unread />}</NavLink>)}</div>
        <Streak />
      </nav>
      <div className="vl-main" ref={main}>
        <div className="vl-top">
          <span className="vl-only-m"><Logo /></span>
          <span className="vl-date">{fmtDay(today(), { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <Link to="/my-chat" className="vl-icon-btn vl-chat-btn" aria-label={c.unread ? `Чат с тренером, новых: ${c.unread}` : 'Чат с тренером'}><MessageCircle size={18} /><Unread /></Link>
          <Accent />
          <button className="vl-btn" onClick={() => c.openSheet()}><Plus size={17} /> Внести день</button>
        </div>
        {children}
        {c.demo && <p className="vl-demo">Демо: клиентка и все цифры выдуманы, изменения живут до перезагрузки.</p>}
      </div>
      <nav className="vl-tabs" aria-label="Разделы">
        {nav.slice(0, 2).map(tab)}
        <button onClick={() => c.openSheet()} className="vl-fab" aria-label="Внести данные за день"><Plus size={24} /></button>
        {nav.slice(2, 4).map(tab)}
        <NavLink to="/my-more" className={['/my-chat', '/my-schedule', '/my-reports', '/my-payments', '/my-health', '/settings'].includes(pathname) ? 'active' : undefined}><MessageSquareText size={21} /><span>Тренер</span></NavLink>
      </nav>
      {c.sheet && <DaySheet key={c.sheet} day={c.sheet} />}
      <div className="vl-toast" role="status">{c.toast && <span><Check size={16} />{c.toast}</span>}</div>
    </div>
  )
}
const tab = ({ to, label, short, icon: Icon }) => <NavLink key={to} to={to}><Icon size={21} /><span>{short || label}</span></NavLink>

function Unread() {
  const { unread } = useCoaching()
  return unread > 0 ? <span className="ch-badge">{unread > 99 ? '99+' : unread}</span> : null
}

function Logo() {
  return <Link to="/my-home" className="vl-logo"><i />VORONOVSKIY<span>LAB</span></Link>
}

// На телефоне разделы, не поместившиеся в нижнюю панель
export function MorePage() {
  const c = useCoaching()
  return <div className="vl-page">
    <h1>Тренер и аккаунт</h1>
    <Card className="vl-more">{navFor(c).slice(4).map(({ to, label, icon: Icon }) =>
      <Link key={to} to={to}><span className="vl-ico"><Icon size={17} /></span>{label}{to === '/my-chat' && <Unread />}<ChevronRight size={17} /></Link>)}</Card>
    <Streak />
  </div>
}

export function Streak() {
  const { daily, reports, sessions } = useCoaching()
  const days = activeDays(daily, reports, sessions), n = streak(days), start = weekStart(today())
  return <div className="vl-streak">
    <small>Серия без пропусков</small>
    <p><Flame size={20} /><b>{n}</b> {plural(n, 'день', 'дня', 'дней')}</p>
    <div>{[0, 1, 2, 3, 4, 5, 6].map(i => {
      const d = addDays(start, i)
      return <span key={i} className={days.has(d) ? 'on' : ''} aria-label={`${WD[i + 1]}: ${days.has(d) ? 'есть запись' : 'нет записи'}`}>{WD[i + 1]}<i /></span>
    })}</div>
  </div>
}

function Accent() {
  const { accent, setAccent } = useCoaching()
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  useEffect(() => {
    if (!open) return
    const off = e => { if (e.key === 'Escape' || (e.type === 'pointerdown' && !box.current?.contains(e.target))) setOpen(false) }
    document.addEventListener('pointerdown', off); document.addEventListener('keydown', off)
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', off) }
  }, [open])
  return <div className="vl-accent" ref={box}>
    <button className="vl-icon-btn" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-label="Цвет кабинета"><Palette size={18} /></button>
    {open && <div className="vl-pop"><small>Цвет кабинета</small><div>{ACCENTS.map(a =>
      <button key={a.id} style={{ background: a.a, color: a.ink }} aria-label={a.label} aria-pressed={a.id === accent.id} onClick={() => setAccent(a.id)}>{a.id === accent.id && <Check size={16} />}</button>)}</div></div>}
  </div>
}

const ENERGY = ['Без сил', 'Слабо', 'Норма', 'Бодро', 'Отлично']

function DaySheet({ day: first }) {
  const c = useCoaching()
  const [day, setDay] = useState(first)
  return <div className="vl-sheet" onPointerDown={e => e.target === e.currentTarget && c.closeSheet()}>
    <DayForm key={day} day={day} setDay={setDay} />
  </div>
}

function DayForm({ day, setDay }) {
  const c = useCoaching()
  const row = c.daily.find(d => d.day === day) || {}
  const s = v => (v == null ? '' : String(v).replace('.', ','))
  const [f, setF] = useState(() => ({
    weight: s(row.weight), sleep_h: s(row.sleep_h), steps: s(row.steps), energy: row.energy ?? null,
    water: s(row.water_ml == null ? null : row.water_ml / 1000),
    kcal: s(row.kcal), protein: s(row.protein), fat: s(row.fat), carbs: s(row.carbs),
    waist: s(row.waist), chest: s(row.chest), hips: s(row.hips),
  }))
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const box = useRef(null)
  useEffect(() => {
    box.current?.focus()
    const esc = e => e.key === 'Escape' && c.closeSheet()
    document.addEventListener('keydown', esc); document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = '' }
  }, [])
  const auto = kcalFrom({ protein: toNum(f.protein), fat: toNum(f.fat), carbs: toNum(f.carbs) })

  async function save(e) {
    e.preventDefault()
    setBusy(true); setError('')
    const water = toNum(f.water)
    const int = v => (v == null ? null : Math.round(v))
    try {
      await c.saveDaily(day, {
        weight: toNum(f.weight), sleep_h: toNum(f.sleep_h), steps: int(toNum(f.steps)), energy: f.energy,
        water_ml: water == null ? null : Math.round(water * 1000),
        kcal: int(toNum(f.kcal) ?? auto), protein: toNum(f.protein), fat: toNum(f.fat), carbs: toNum(f.carbs),
        waist: toNum(f.waist), chest: toNum(f.chest), hips: toNum(f.hips),
      })
      c.notify('День сохранён'); c.closeSheet()
    } catch (err) {
      setError(/check constraint/i.test(err.message || '') ? 'Проверьте числа: какое-то значение выглядит нереальным.' : 'Не сохранилось: ' + (err.message || err))
      setBusy(false)
    }
  }
  const field = (k, label, unit, ph = '') => <label key={k}>{label}<span><input id={`day-${k}`} inputMode="decimal" autoComplete="off" value={f[k]} placeholder={ph}
    onChange={e => setF({ ...f, [k]: e.target.value })} /><u>{unit}</u></span></label>
  const ds = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(today(), i - 6))
  return <form className="vl-form" onSubmit={save} ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Внести данные за день">
    <header><h2>Внести день</h2><button type="button" className="vl-icon-btn" onClick={c.closeSheet} aria-label="Закрыть"><X size={18} /></button></header>
    <div className="vl-days">{ds.map(d => <button type="button" key={d} aria-pressed={d === day} onClick={() => setDay(d)}><small>{WD[weekday(d)]}</small>{Number(d.slice(8))}</button>)}</div>
    {!c.dailyReady ? <p className="vl-note">Дневник ещё включается на сервере. Напишите тренеру — остальной кабинет уже работает.</p> : <>
      <div className="vl-fields">
        {field('weight', 'Вес', 'кг')}{field('sleep_h', 'Сон', 'ч')}{field('steps', 'Шаги', 'шт')}{field('water', 'Вода', 'л')}
      </div>
      <fieldset><legend>Энергия</legend><div className="vl-energy">{ENERGY.map((l, i) =>
        <button type="button" key={l} aria-pressed={f.energy === i + 1} onClick={() => setF({ ...f, energy: f.energy === i + 1 ? null : i + 1 })}><b>{i + 1}</b>{l}</button>)}</div></fieldset>
      <fieldset><legend>Питание за день — итог из FatSecret</legend>
        <div className="vl-fields">{field('protein', 'Белки', 'г')}{field('fat', 'Жиры', 'г')}{field('carbs', 'Углеводы', 'г')}{field('kcal', 'Калории', 'ккал', auto ? String(auto) : '')}</div></fieldset>
      {more ? <fieldset><legend>Замеры</legend><div className="vl-fields three">{field('waist', 'Талия', 'см')}{field('chest', 'Грудь', 'см')}{field('hips', 'Бёдра', 'см')}</div></fieldset>
        : <button type="button" className="vl-link" onClick={() => setMore(true)}><Plus size={15} /> Добавить замеры</button>}
      {c.healthReady && !c.health?.last_sync_at && <Link className="vl-link" to="/my-health" onClick={c.closeSheet}><HeartPulse size={15} /> Заполнять автоматически из «Здоровья»</Link>}
      {error && <p className="vl-err" role="alert">{error}</p>}
      <button className="vl-btn big" disabled={busy}>{busy ? 'Сохраняю…' : `Сохранить ${day === today() ? 'за сегодня' : fmtDay(day)}`}</button>
    </>}
  </form>
}
