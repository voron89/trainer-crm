// src/coaching/model.js
//
// Чистая логика кабинета клиента: даты, программа, мышцы, подсчёты по
// отчётам. Без запросов и React — поэтому одинаково работает и в демо.
import { parseReport, exerciseSummary, normName } from '../lib/parseReport'

// ── Дни (строки YYYY-MM-DD, по Киеву) ───────────────────────
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })
const utc = day => new Date(day + 'T00:00:00Z')
export const addDays = (day, n) => new Date(utc(day).getTime() + n * 864e5).toISOString().slice(0, 10)
export const diffDays = (a, b) => Math.round((utc(a) - utc(b)) / 864e5)
export const weekday = day => utc(day).getUTCDay() || 7            // 1 = Пн … 7 = Вс
export const weekStart = day => addDays(day, 1 - weekday(day))
export const fmtDay = (day, opts = { day: 'numeric', month: 'long' }) =>
  utc(day).toLocaleDateString('ru-RU', { timeZone: 'UTC', ...opts })
export const WD = ['', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

export const num = (v, digits = 0) =>
  v == null || v === '' || Number.isNaN(Number(v)) ? '—' : Number(v).toLocaleString('ru-RU', { maximumFractionDigits: digits })

export const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10
  return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many
}

// «12,5» и «12.5» → 12.5; пусто → null
export const toNum = v => {
  if (v == null || String(v).trim() === '') return null
  const n = Number(String(v).replace(',', '.').replace(/\s/g, ''))
  return Number.isFinite(n) && n >= 0 ? n : null
}

// Пока тренер не задал цели — только вода, шаги и сон; КБЖУ не выдумываем
export const DEFAULT_TARGETS = { water_ml: 2000, steps: 8000, sleep_h: 8 }
export const GLASS = 250

// ── Мышцы по названию упражнения ────────────────────────────
const RULES = [
  [/жим\S* ног|присед|присід|гакк|гак-|разгибан\S* ног|розгинан\S* ніг|квадрицепс/i, ['quads', 'glutes']],
  [/выпад|випад|болгар|зашаг/i, ['glutes', 'quads']],
  [/ягод|сідни|сіднич|мост|міст|hip|отведени\S* ног|кикбек|кікбек/i, ['glutes']],
  [/румын|румун|мертв|сгибан\S* ног|згинан\S* ніг|бицепс бедра/i, ['hams', 'glutes']],
  [/станов/i, ['hams', 'back', 'glutes']],
  [/голен|икр|литк|носк/i, ['calves']],
  [/груд|бабочк|метелик|сведени\S* рук|кроссовер|отжиман|віджиман|жим\S* (гантел|штанг|лежа|лёжа)|жим лежа|жим лёжа/i, ['chest', 'triceps']],
  [/спин|подтяг|підтяг|тяг\S* (верх|нижн|гориз|вертик|гантел|штанг|блок|к поясу|в наклон|т-)|пуловер|гиперэкст/i, ['back', 'biceps']],
  [/плеч|дельт|жим стоя|жим сидя|махи|разведени\S* (гантел|рук|в наклон)|подбород|протяжк/i, ['delts']],
  [/трицепс|французск|разгибан\S* рук|разгибан\S* на блок|брусь/i, ['triceps']],
  [/бицепс(?! бедра)|біцепс|молот|сгибан\S* рук|сгибан\S* со? (штанг|гантел)/i, ['biceps']],
  [/пресс|прес|планк|скручив|кор(?![а-яё])|подъ[её]м\S* ног/i, ['abs']],
]
export const MUSCLE_LABELS = {
  chest: 'Грудь', back: 'Спина', delts: 'Плечи', biceps: 'Бицепс', triceps: 'Трицепс',
  abs: 'Пресс', quads: 'Квадрицепс', hams: 'Бицепс бедра', glutes: 'Ягодицы', calves: 'Голень',
}
export function musclesOf(name) {
  const hit = RULES.find(([re]) => re.test(name || ''))
  return hit ? hit[1] : []
}
// Мышцы тренировки: основные (первые в правиле) и вспомогательные
export function workoutMuscles(workout) {
  const main = new Set(), light = new Set()
  for (const ex of workout?.exercises || []) {
    const [first, ...rest] = musclesOf(ex.name)
    if (first) main.add(first)
    rest.forEach(m => light.add(m))
  }
  if (!main.size) musclesOf(workout?.name).forEach((m, i) => (i ? light : main).add(m))
  return { main: [...main], light: [...light].filter(m => !main.has(m)) }
}

// ── Программа ───────────────────────────────────────────────
const byOrder = (a, b) => (a.order_index ?? 0) - (b.order_index ?? 0)
export function allWorkouts(programs) {
  return programs.flatMap(p => (p.workouts || []).map(w => ({
    ...w, program: p.name,
    exercises: [...(w.exercises || [])].sort(byOrder),
  }))).sort((a, b) => (a.day_of_week ?? 9) - (b.day_of_week ?? 9) || byOrder(a, b))
}

// Ближайшие тренировки по дням недели программы: [{ day, workout }]
export function upcoming(workouts, reports, from = today(), count = 4) {
  const withDay = workouts.filter(w => w.day_of_week)
  const doneToday = reports.some(r => r.kind === 'workout' && r.report_date === from)
  const out = []
  for (let i = doneToday ? 1 : 0; i < 14 && out.length < count; i++) {
    const day = addDays(from, i)
    withDay.filter(w => w.day_of_week === weekday(day)).forEach(workout => out.push({ day, workout }))
  }
  return out.slice(0, count)
}

// Дни недели не проставлены — предлагаем следующую после последней сделанной
const bare = t => normName(String(t || '').replace(/^\s*день\s+(?!\d)/i, ''))
export function nextInTurn(workouts, reports) {
  const last = reports.find(r => r.kind === 'workout')
  const label = last && parseReport(last.text).pop()?.label
  const i = label ? workouts.findIndex(w => bare(w.name) === bare(label)) : -1
  return workouts.length ? workouts[(i + 1) % workouts.length] : undefined
}

// Подходы программы → строки журнала. Один подход программы с журналом
// повторов «17, 11» — это две серии на этом весе.
const w2s = w => String(w ?? 0).replace('.', ',')
export function planSets(ex) {
  const order = { warmup: 0, failure: 1, near_failure: 2 }
  return (ex.exercise_sets || []).filter(s => s.is_active !== false)
    .sort((a, b) => (order[a.set_type] ?? 1) - (order[b.set_type] ?? 1) || byOrder(a, b) || (a.set_number || 0) - (b.set_number || 0))
    .flatMap(s => {
      const log = s.actual_reps_log || []
      return Array.from({ length: Math.max(1, log.length) }, (_, i) => ({
        mode: s.set_type || 'failure',
        weight: s.planned_weight == null ? '' : w2s(Number(s.planned_weight)),
        hint: log[i] ?? s.planned_reps ?? null,
        reps: '', done: false,
      }))
    })
}
export const MODE_LABELS = { warmup: 'Разминка', failure: 'Отказ', near_failure: 'Около отказа' }

// ── Отчёты о тренировках ────────────────────────────────────
// Что было в прошлый раз на упражнении. reports — от новых к старым.
export function lastResult(reports, name) {
  const key = normName(name)
  for (const r of reports) {
    if (r.kind !== 'workout') continue
    const days = parseReport(r.text)
    for (let d = days.length - 1; d >= 0; d--) {
      const ex = days[d].exercises.find(e => e.key === key && e.sets.length)
      if (ex) return { date: r.report_date, sets: ex.sets.flatMap(s => s.reps.map(reps => ({ weight: s.weight ?? 0, reps }))) }
    }
  }
  return null
}

// Журнал тренировки → текст отчёта в том же формате, что понимают CRM и бот
export function sessionToText(session, minutes) {
  const title = /день/i.test(session.name) ? session.name : `День ${session.name}`
  const out = [`👉🏻${title}`]
  for (const ex of session.exercises) {
    const done = ex.sets.filter(s => s.done && Number(s.reps) > 0).map(s => ({ mode: s.mode, weight: toNum(s.weight) ?? 0, reps: Math.round(Number(s.reps)) }))
    if (!done.length) continue
    out.push('', `📌${ex.name}`)
    const warm = done.filter(s => s.mode === 'warmup')
    if (warm.length) out.push(`Разминка ${warm.map(s => w2s(s.weight)).join('/')} на ${warm.map(s => s.reps).join('/')}`)
    for (const mode of ['failure', 'near_failure']) {
      const sets = done.filter(s => s.mode === mode)
      if (!sets.length) continue
      out.push(MODE_LABELS[mode])
      const groups = []
      sets.forEach(s => {
        const g = groups[groups.length - 1]
        if (g && g.weight === s.weight) g.reps.push(s.reps)
        else groups.push({ weight: s.weight, reps: [s.reps] })
      })
      groups.forEach(g => out.push(`${w2s(g.weight)}х${g.reps.join(',')}`))
    }
  }
  const note = [minutes > 4 ? `${minutes} мин` : '', (session.note || '').replace(/\s*\n\s*/g, '; ').trim()].filter(Boolean).join('. ')
  if (note) out.push('', `Заметка: ${note}`)
  return out.join('\n')
}

// Все выполненные упражнения по датам: [{ date, key, name, top, topReps, volume, … }]
export function exerciseHistory(reports) {
  const out = []
  for (const r of reports) {
    if (r.kind !== 'workout') continue
    parseReport(r.text).forEach(d => d.exercises.forEach(e => {
      const s = exerciseSummary(e)
      if (s) out.push({ date: r.report_date, key: e.key, name: e.name, ...s })
    }))
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1))
}

export function records(history) {
  const map = new Map()
  for (const h of history) {
    const r = map.get(h.key)
    if (!r) { map.set(h.key, { ...h, first: h.top, times: 1 }); continue }
    r.times++
    if (h.top > r.top || (h.top === r.top && h.topReps > r.topReps)) Object.assign(r, { top: h.top, topReps: h.topReps, date: h.date, name: h.name })
  }
  return [...map.values()].filter(r => r.top > 0).sort((a, b) => (b.top - b.first) - (a.top - a.first) || b.top - a.top)
}

export function weeklyVolume(history, weeks = 8, now = today()) {
  const start = weekStart(now)
  return Array.from({ length: weeks }, (_, i) => {
    const from = addDays(start, (i - weeks + 1) * 7), to = addDays(from, 6)
    const list = history.filter(h => h.date >= from && h.date <= to)
    return { from, value: list.reduce((a, h) => a + h.volume, 0) }
  })
}

// Сколько тренировок сделано за неделю: отчёт может содержать несколько дней
export function doneThisWeek(reports, now = today()) {
  const from = weekStart(now)
  return reports.filter(r => r.kind === 'workout' && r.report_date >= from && r.report_date <= now)
    .reduce((a, r) => a + Math.max(1, parseReport(r.text).length), 0)
}

// Дни, когда клиент хоть что-то внёс, и серия подряд.
// Сегодня ещё не закончилось — пустое «сегодня» серию не обрывает.
export function activeDays(daily, reports, sessions = []) {
  const set = new Set([...reports.map(r => r.report_date), ...trainedDays([], sessions)])
  daily.forEach(d => { if (Object.entries(d).some(([k, v]) => !['client_id', 'day', 'updated_at', 'created_at'].includes(k) && v != null && !(Array.isArray(v) && !v.length))) set.add(d.day) })
  return set
}
export function streak(days, now = today()) {
  let d = days.has(now) ? now : addDays(now, -1), n = 0
  while (days.has(d)) { n++; d = addDays(d, -1) }
  return n
}

// До какого числа оплачено ведение
export const paidUntil = payments => payments.filter(p => p.status === 'paid' && p.period_end).map(p => p.period_end).sort().pop() || null

export const kcalFrom = d => (d && (d.protein != null || d.fat != null || d.carbs != null))
  ? Math.round((d.protein || 0) * 4 + (d.carbs || 0) * 4 + (d.fat || 0) * 9) : null

// ── Тренировки по расписанию (зал и онлайн-тренировки) ──────
// День и время — по часам телефона клиента, как и раньше в кабинете
export const sessionDay = s => new Date(s.scheduled_at).toLocaleDateString('en-CA')
export const sessionTime = s => new Date(s.scheduled_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })

// Ближайшие по порядку; та, что идёт прямо сейчас, ещё считается
export const nextSessions = (sessions, now = Date.now()) => sessions
  .filter(s => s.status === 'planned' && new Date(s.scheduled_at).getTime() + (s.duration_minutes || 60) * 6e4 > now)
  .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))

// Дни, когда клиент тренировался: с тренером или сам по журналу
export const trainedDays = (reports, sessions) => new Set([
  ...reports.filter(r => r.kind === 'workout').map(r => r.report_date),
  ...sessions.filter(s => s.status === 'completed').map(sessionDay),
])

// Неделя клиента с расписанием: сделано и всего
export function sessionWeek(reports, sessions, now = today()) {
  const from = weekStart(now), to = addDays(from, 6), inWeek = d => d >= from && d <= to
  const done = [...trainedDays(reports, sessions)].filter(inWeek).length
  return { done, plan: Math.max(done, sessions.filter(s => s.status !== 'cancelled' && inWeek(sessionDay(s))).length) }
}

// Остаток пакета — по тем же правилам, что client_session_balance в базе
export function packageBalance(client, payments, sessions) {
  const bought = payments.filter(p => p.status === 'paid').reduce((a, p) => a + (p.package_size || 0), 0)
  const used = sessions.filter(s => s.status === 'completed').length
  const free = Boolean(client?.free_of_charge)
  const left = Math.max(0, bought - used), unpaid = free ? 0 : Math.max(0, used - bought)
  return { bought, used, left, unpaid, free, low: !free && left <= 2 }
}

// Рабочие веса, которые тренер записал в программу: по дню и упражнению
export function programHistory(programs) {
  const map = new Map()
  programs.forEach(p => (p.workouts || []).forEach(w => (w.exercises || []).forEach(ex => (ex.exercise_sets || []).forEach(s => {
    const weight = Number(s.planned_weight), log = s.actual_reps_log || []
    if (s.set_type === 'warmup' || !weight || !log.length || !s.created_at) return
    const date = new Date(s.created_at).toLocaleDateString('en-CA'), name = normName(ex.name), id = `${date} ${name}`
    const old = map.get(id), reps = Math.max(...log)
    const best = !old || weight > old.top || (weight === old.top && reps > old.topReps)
    map.set(id, { date, key: name, name: ex.name, top: best ? weight : old.top, topReps: best ? reps : old.topReps, volume: (old?.volume || 0) + weight * log.reduce((a, b) => a + b, 0) })
  }))))
  return [...map.values()]
}
