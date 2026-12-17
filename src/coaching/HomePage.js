// src/coaching/HomePage.js — главная: всё за сегодня на одном экране
import { Link } from 'react-router-dom'
import { Activity, Beef, CalendarDays, ChevronRight, Dumbbell, Footprints, MessageSquareText, Moon, Play, Salad, Scale, Zap } from 'lucide-react'
import { useCoaching } from './store'
import { Card } from './Shell'
import Body from './Body'
import { Bars, Donut, Line, Meter, Rings } from './charts'
import { dayName } from './SchedulePage'
import { MUSCLE_LABELS, WD, addDays, diffDays, doneThisWeek, fmtDay, nextInTurn, nextSessions, num, packageBalance, plural, sessionDay, sessionTime, sessionWeek, today, trainedDays, upcoming, weekday, workoutMuscles } from './model'

// Цвета БЖУ постоянные: не меняются вместе с цветом кабинета
export const MACROS = [
  { k: 'protein', label: 'Белки', color: '#E26943', kcal: 4 },
  { k: 'fat', label: 'Жиры', color: '#3987E5', kcal: 9 },
  { k: 'carbs', label: 'Углеводы', color: '#C98500', kcal: 4 },
]

export default function HomePage() {
  const c = useCoaching()
  const now = today()
  const byDay = new Map(c.daily.map(d => [d.day, d]))
  const t = byDay.get(now) || {}
  const lastOf = k => [...c.daily].reverse().find(d => d[k] != null)
  // По расписанию тренер решает на месте, что делать: день программы показываем,
  // только если он закреплён за этим днём недели
  const next = c.hasSessions
    ? nextSessions(c.sessions).slice(0, 4).map(session => { const day = sessionDay(session); return { day, session, workout: c.workouts.find(w => w.day_of_week === weekday(day)) } })
    : upcoming(c.workouts, c.reports, now, 4)
  const hero = c.hasSessions ? next[0]?.workout : next[0]?.workout || nextInTurn(c.workouts, c.reports)
  const m = workoutMuscles(hero)
  const isToday = next[0]?.day === now
  const doneToday = trainedDays(c.reports, c.sessions).has(now) && !(c.hasSessions && isToday)
  const { done, plan } = c.hasSessions ? sessionWeek(c.reports, c.sessions, now) : { done: doneThisWeek(c.reports), plan: c.workouts.length }
  const pack = packageBalance(c.client, c.payments, c.sessions)
  const hour = new Date().getHours()
  const hi = hour < 5 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер'
  const name = (c.client.full_name || c.profile?.full_name || '').split(' ')[0]
  const weight = lastOf('weight'), sleep = lastOf('sleep_h')
  const week = Array.from({ length: 7 }, (_, i) => addDays(now, i - 6))
  const nights = week.map(d => byDay.get(d)?.sleep_h).filter(Boolean)
  const avg = nights.length ? nights.reduce((a, b) => a + b, 0) / nights.length : null
  const weights = c.daily.filter(d => d.weight != null && d.day >= addDays(now, -42)).map(d => ({ x: diffDays(d.day, now), y: d.weight, title: fmtDay(d.day) }))
  const delta = weights.length > 1 ? weights[weights.length - 1].y - weights[0].y : null
  const comment = c.reports.filter(r => r.trainer_comment).sort((a, b) => ((a.comment_at || a.created_at) < (b.comment_at || b.created_at) ? 1 : -1))[0]
  const T = c.targets
  const fact = (v, goal, unit) => <><b>{num(v)}</b><u>{goal ? `из ${num(goal)}` : ''} {unit}</u></>

  return (
    <div className="vl-page vl-grid">
      <section className="vl-card vl-hero">
        <div className="vl-hero-txt">
          <p>{hi}, {name}</p>
          <h1>{hero || next[0] ? (doneToday ? 'Тренировка сделана' : isToday ? 'Сегодня тренировка' : 'Следующая тренировка') : doneToday ? 'Тренировка сделана' : 'Ваш кабинет готов'}</h1>
          {c.hasSessions ? <p className="vl-hero-sub">{next[0] ? <>{dayName(next[0].day)}, {sessionTime(next[0].session)}{hero && <><br />{hero.name}</>}</> : 'Следующая дата ещё не назначена. Договоритесь с тренером, и она появится здесь.'}</p>
            : hero ? <p className="vl-hero-sub">{hero.name}<br />{!isToday && next[0] ? `${fmtDay(next[0].day, { weekday: 'long' })}, ` : ''}{hero.exercises.length} {plural(hero.exercises.length, 'упражнение', 'упражнения', 'упражнений')}</p>
            : <p className="vl-hero-sub">Тренер готовит программу. Пока можно вносить питание, сон и вес.</p>}
          {c.hasSessions ? <Link className="vl-btn" to="/my-schedule"><CalendarDays size={16} /> Расписание</Link> : hero && <Link className="vl-btn" to={`/my-session?w=${hero.id}`}><Play size={16} /> {isToday || !next[0] ? 'Начать' : 'Начать сейчас'}</Link>}
          <div className="vl-vitals">
            {c.hasSessions && <Vital icon={CalendarDays} label="Осталось" value={pack.free ? '∞' : pack.left} unit="трен." note={pack.unpaid ? `не оплачено ${pack.unpaid}` : pack.free ? 'без оплаты' : pack.low ? 'пора продлить' : 'в пакете'} />}
            <Vital icon={Scale} label="Вес" value={num(weight?.weight, 1)} unit="кг" note={weight ? (weight.day === now ? 'сегодня' : fmtDay(weight.day, { day: 'numeric', month: 'short' })) : 'нет записи'} />
            {!c.hasSessions && <Vital icon={Zap} label="Энергия" value={t.energy ?? '—'} unit="из 5" note={t.energy ? ['без сил', 'слабо', 'норма', 'бодро', 'отлично'][t.energy - 1] : 'не внесено'} />}
            <Vital icon={Moon} label="Сон" value={num(sleep?.sleep_h, 1)} unit="ч" note={sleep ? (sleep.sleep_h >= T.sleep_h ? 'выспались' : sleep.sleep_h >= T.sleep_h - 1.5 ? 'почти норма' : 'маловато') : 'нет записи'} />
          </div>
        </div>
        <div className="vl-hero-body">
          <Body main={m.main} light={m.light} label={c.hasSessions && !hero ? 'Силуэт тела' : `Работают: ${m.main.map(x => MUSCLE_LABELS[x]).join(', ') || 'всё тело'}`} />
          {m.main.length > 0 && <p>{m.main.slice(0, 3).map(x => MUSCLE_LABELS[x]).join(' · ')}</p>}
        </div>
      </section>

      <Card title="Активность" icon={Activity} className="vl-c3" right={<small>сегодня</small>}>
        <Rings size={186} items={[{ label: 'Тренировки', value: plan ? done / plan : 0 }, { label: 'Белок', value: T.protein ? (t.protein || 0) / T.protein : 0 }, { label: 'Шаги', value: (t.steps || 0) / T.steps }]}><Dumbbell size={22} /></Rings>
        <div className="vl-trio">
          <div><Dumbbell size={16} /><span>За неделю</span>{fact(done, plan, '')}</div>
          <div><Beef size={16} /><span>Белок</span>{fact(t.protein, T.protein, 'г')}</div>
          <div><Footprints size={16} /><span>Шаги</span>{fact(t.steps, T.steps, '')}</div>
        </div>
      </Card>

      <Card title="Калории и БЖУ" icon={Salad} className="vl-c3" right={<small>сегодня</small>}>
        <Donut size={186} parts={MACROS.map(x => ({ label: x.label, color: x.color, value: (t[x.k] || 0) * x.kcal }))}><b>{num(t.kcal)}</b><small>{T.kcal ? `из ${num(T.kcal)} ккал` : 'ккал'}</small></Donut>
        <div className="vl-trio">{MACROS.map(x => <div key={x.k}><i style={{ background: x.color }} /><span>{x.label}</span>{fact(t[x.k], T[x.k], 'г')}</div>)}</div>
      </Card>

      <Card title="Сон" icon={Moon} className="vl-c4" right={<small>7 дней</small>}>
        <p className="vl-big">{num(avg, 1)}<u>ч в среднем</u></p>
        <Bars data={week.map(d => ({ label: WD[weekday(d)], title: fmtDay(d), value: byDay.get(d)?.sleep_h }))} goal={T.sleep_h} fmt={v => num(v, 1)} unit=" ч" />
      </Card>

      <Card title="Вес" icon={Scale} className="vl-c4" right={<small>6 недель</small>}>
        <p className="vl-big">{num(weight?.weight, 1)}<u>кг</u>{delta != null && <em>{delta > 0 ? '+' : delta < 0 ? '−' : ''}{num(Math.abs(delta), 1)} кг</em>}</p>
        <Line points={weights} unit=" кг" goal={T.weight} height={146} />
      </Card>

      <Card title="Ближайшие тренировки" icon={Dumbbell} className="vl-c4" right={c.hasSessions ? <Link to="/my-schedule">Всё</Link> : <Link to="/my-workouts">Вся неделя</Link>}>
        {next.length ? <ul className="vl-next">{next.map(({ day, workout, session }, i) => session ? <li key={session.id}><Link to="/my-schedule">
          <span className="vl-ico"><CalendarDays size={16} /></span><span><b>{dayName(day)}</b><small>{workout?.name || `${session.duration_minutes} мин`}</small></span><em>{sessionTime(session)}</em></Link></li>
          : <li key={i}><Link to={`/my-session?w=${workout.id}`}>
          <span className="vl-ico"><Dumbbell size={16} /></span><span><b>{workout.name}</b><small>{workout.exercises.length} {plural(workout.exercises.length, 'упражнение', 'упражнения', 'упражнений')}</small></span>
          <em>{day === now ? 'Сегодня' : day === addDays(now, 1) ? 'Завтра' : fmtDay(day, { weekday: 'short', day: 'numeric' })}</em></Link></li>)}</ul>
          : <p className="vl-empty">{c.hasSessions ? 'В расписании пока пусто.' : 'Дни недели появятся, когда тренер назначит программу.'}</p>}
      </Card>

      <Card title="Шаги за день" icon={Footprints} className="vl-c5">
        <p className="vl-big">{num(t.steps)}<u>из {num(T.steps)}</u><em>{Math.round((t.steps || 0) / T.steps * 100)}%</em></p>
        <Meter value={(t.steps || 0) / T.steps} label="Шаги за день" />
        {t.steps == null && <button className="vl-link" onClick={() => c.openSheet()}>Внести шаги с телефона <ChevronRight size={15} /></button>}
        <p className="vl-mini">{week.map(d => {
          const s = byDay.get(d)?.steps
          return <span key={d} title={`${fmtDay(d)}: ${num(s)}`} className={s >= T.steps ? 'on' : ''}><i style={{ height: Math.round(Math.min(1, (s || 0) / T.steps) * 40) }} />{WD[weekday(d)]}</span>
        })}</p>
      </Card>

      <section className="vl-card vl-coach">
        <small><MessageSquareText size={15} /> {comment ? 'Ответ тренера' : 'Тренер на связи'}</small>
        <blockquote>{comment ? comment.trainer_comment : 'Отправьте первый отчёт: фото еды или тренировку. Тренер посмотрит и ответит здесь.'}</blockquote>
        <footer>{comment && <span>к {comment.kind === 'workout' ? 'тренировке' : 'питанию'} за {fmtDay(comment.report_date)}</span>}
          <Link className="vl-btn ghost" to="/my-reports">{comment ? 'Все ответы' : 'Отправить отчёт'} <ChevronRight size={16} /></Link></footer>
      </section>
    </div>
  )
}

function Vital({ icon: Icon, label, value, unit, note }) {
  return <div><Icon size={17} /><span>{label}</span><p><b>{value}</b>{unit}</p><small>{note}</small></div>
}
