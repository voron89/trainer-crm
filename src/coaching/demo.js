// src/coaching/demo.js
//
// Демо кабинета без сервера: выдуманные клиенты (ведение и зал), данные только в памяти.
// Включается сборкой с REACT_APP_DEMO=1, в рабочую сборку не попадает.
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom'
import '../styles/global.css'
import { CoachingProvider, useCoaching } from './store'
import Shell, { MorePage } from './Shell'
import HomePage from './HomePage'
import TrainingPage, { SessionPage } from './TrainingPage'
import NutritionPage from './NutritionPage'
import HealthPage from './HealthPage'
import ProgressPage from './ProgressPage'
import SchedulePage from './SchedulePage'
import { PaymentsPage, ReportsPage } from './CoachPages'
import ChatPage from './ChatPage'
import { addDays, sessionToText, today, weekday } from './model'

const ID = 'demo-client'
let seed = 11
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const between = (a, b) => a + rnd() * (b - a)

const now = today()
const PLAN = [
  ['День 1. Ноги и ягодицы', 0, [
    ['Приседания со штангой', 'Спина нейтральная, колени по линии носков', 42.5, 9, [20, 30]],
    ['Румынская тяга', 'Штанга скользит по бедру', 45, 10, [30]],
    ['Ягодичный мост', 'Пауза секунду наверху', 70, 11, [40]],
    ['Сгибание ног лёжа', '', 25, 11, []],
  ]],
  ['День 2. Спина и бицепс', 2, [
    ['Тяга верхнего блока', 'Лопатки вниз, не тянем бицепсом', 37.5, 10, [25]],
    ['Тяга гантели в наклоне', '', 14, 10, []],
    ['Гиперэкстензия', 'Без рывка, поясница не переразгибается', 10, 12, []],
    ['Сгибание рук с гантелями', '', 7, 11, []],
  ]],
  ['День 3. Грудь, плечи, трицепс', 4, [
    ['Жим гантелей лёжа', 'Скамья 15 градусов', 14, 10, [8]],
    ['Махи гантелями в стороны', 'Локоть чуть согнут', 5, 13, []],
    ['Разгибание рук на блоке', '', 17.5, 12, []],
    ['Скручивания на пресс', '', 0, 16, []],
  ]],
]
// Первый день программы всегда «сегодня» — чтобы демо открывалось на тренировке
const dow = shift => weekday(addDays(now, shift))
const programs = [{
  id: 'p1', name: 'Рекомпозиция, 3 дня', is_active: true,
  workouts: PLAN.map(([name, shift, exs], wi) => ({
    id: `w${wi}`, name, day_of_week: dow(shift), order_index: wi,
    exercises: exs.map(([n, comment, weight, reps, warm], ei) => ({
      id: `e${wi}${ei}`, name: n, order_index: ei, trainer_comment: comment,
      exercise_sets: [
        ...warm.map((w, i) => ({ id: `s${wi}${ei}w${i}`, set_type: 'warmup', planned_weight: w, planned_reps: 10, set_number: i + 1, order_index: i, is_active: true, actual_reps_log: [] })),
        ...[0, 1, 2].map(i => ({ id: `s${wi}${ei}${i}`, set_type: i === 2 ? 'near_failure' : 'failure', planned_weight: weight, planned_reps: reps, set_number: i + 1, order_index: 5 + i, is_active: true, actual_reps_log: [] })),
      ],
    })),
  })),
}]

const COMMENTS = [
  'Присед вырос, техника держится. В следующий раз добавь 2,5 кг только на первом подходе, остальные оставь как есть.',
  'Хорошая работа. На тяге не спеши вниз: три секунды на опускание.',
  'Белка не хватает второй день. Добавь творог или омлет на завтрак, остальное не трогай.',
]
const reports = []
for (let week = 1; week <= 10; week++) PLAN.forEach(([name, shift, exs], wi) => {
  if (week > 2 && rnd() < 0.1) return
  const date = addDays(now, shift - week * 7)
  const back = weight => (weight ? Math.max(1, Math.round((weight * (1 - 0.022 * (week - 1))) * 2) / 2) : 0)
  reports.push({
    id: `r${week}${wi}`, client_id: ID, kind: 'workout', report_date: date, created_at: `${date}T18:20:00Z`, photos: [], source: week % 3 ? 'app' : 'bot',
    seen_at: `${date}T20:00:00Z`, comment_at: `${date}T20:10:00Z`, trainer_comment: week === 1 && wi === 2 ? COMMENTS[0] : (week + wi) % 5 === 0 ? COMMENTS[1] : null,
    text: sessionToText({ name, note: '', exercises: exs.map(([n, , weight, reps]) => ({ name: n, sets: [0, 1, 2].map(i => ({ mode: i === 2 ? 'near_failure' : 'failure', weight: back(weight), reps: reps - i + (rnd() > 0.6 ? 1 : 0), done: true })) })) }, 0),
  })
})

// Картинки-заглушки вместо личных фото
const pic = (label, a, b) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="400" height="500" fill="url(#g)"/><g fill="#0006"><circle cx="200" cy="130" r="42"/><path d="M122 216q78-46 156 0l-14 112q-6 40-4 172H140q2-132-4-172z"/></g><text x="200" y="470" fill="#fff" font-family="sans-serif" font-size="22" font-weight="700" text-anchor="middle">${label}</text></svg>`)
const plate = (label, a, b) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><rect width="300" height="300" fill="#3A322D"/><circle cx="150" cy="140" r="104" fill="#F4EEE8"/><circle cx="150" cy="140" r="78" fill="#E6DDD4"/><path d="M150 140V66a74 74 0 0 1 64 111z" fill="${a}"/><path d="M150 140l64 37a74 74 0 0 1-128 0z" fill="${b}"/><path d="M150 140L86 177a74 74 0 0 1 64-111z" fill="#7FA650"/><text x="150" y="280" fill="#fff" font-family="sans-serif" font-size="20" font-weight="700" text-anchor="middle">${label}</text></svg>`)
const photoMap = {
  ph1: pic('Пример фото', '#8C7567', '#463A33'), ph2: pic('Пример фото', '#A07A62', '#54402F'), ph3: pic('Пример фото', '#C98462', '#6A3F2B'),
  f1: plate('Завтрак', '#E9B949', '#C9794C'), f2: plate('Обед', '#B5643F', '#E8D3A0'), f3: plate('Ужин', '#E58F6F', '#D9C28B'),
}
;[1, 2, 4].forEach((ago, i) => {
  const date = addDays(now, -ago)
  reports.push({ id: `n${ago}`, client_id: ID, kind: 'nutrition', report_date: date, created_at: `${date}T19:00:00Z`, photos: ['f1', 'f2', 'f3'].slice(0, 3 - (i % 2)), source: 'app', text: i ? '' : 'Вечером очень хотелось сладкого, съела яблоко.', seen_at: i ? `${date}T20:00:00Z` : null, trainer_comment: i === 1 ? COMMENTS[2] : null, comment_at: `${date}T20:05:00Z` })
})

const daily = []
for (let ago = 83; ago >= 0; ago--) {
  const day = addDays(now, -ago)
  if (ago > 12 && rnd() < 0.16) continue
  const k = 1 - ago / 83, tod = ago === 0
  const protein = Math.round(tod ? 84 : between(98, 132)), fat = Math.round(tod ? 41 : between(48, 64)), carbs = Math.round(tod ? 122 : between(150, 205))
  const row = {
    client_id: ID, day, protein, fat, carbs, kcal: protein * 4 + carbs * 4 + fat * 9, water_ml: 250 * Math.round(tod ? 5 : between(5, 9)),
    steps: Math.round(tod ? 6840 : between(5600, 11800)), sleep_h: Math.round(between(6.2, 8.4) * 10) / 10, energy: tod ? 4 : Math.round(between(2.6, 5)),
    weight: ago % 2 === 0 ? Math.round((71.4 - 5.1 * k + between(-0.35, 0.35)) * 10) / 10 : null, photos: [],
  }
  if (ago % 21 === 0) Object.assign(row, { waist: Math.round((80 - 6.5 * k) * 10) / 10, chest: Math.round((93 - 1.5 * k) * 10) / 10, hips: Math.round((104 - 4.5 * k) * 10) / 10 })
  daily.push(row)
}
const at = ago => daily.reduce((a, d) => (Math.abs(new Date(d.day) - new Date(addDays(now, -ago))) < Math.abs(new Date(a.day) - new Date(addDays(now, -ago))) ? d : a))
at(80).photos = ['ph1']; at(40).photos = ['ph2']; at(3).photos = ['ph3']

const sorted = () => [...reports].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
const wait = v => new Promise(r => setTimeout(() => r(v), 250))
const period = (from, to) => ({ period_start: addDays(now, from), period_end: addDays(now, to), payment_date: addDays(now, from), status: 'paid', amount: 4000 })
let healthLink = { created_at: addDays(now, -20), last_sync_at: new Date(Date.now() - 40 * 60e3).toISOString() }
// Клиент зала: расписание, пакет и веса, которые тренер записал в программу
let gym = false
const at2 = (ago, h) => { const d = new Date(Date.now() - ago * 864e5); d.setHours(h, 0, 0, 0); return d.toISOString() }
const sessions = [
  ...[-1, -3, -6].map((ago, i) => ({ id: `n${i}`, scheduled_at: at2(ago, 18), duration_minutes: 60, status: 'planned', client_response: i ? null : 'confirmed' })),
  ...[1, 4, 6, 8, 11, 13, 15, 18, 20].map((ago, i) => ({ id: `d${i}`, scheduled_at: at2(ago, 18), duration_minutes: 60, status: i === 4 ? 'missed' : 'completed' })),
]
const gymPrograms = programs.map(p => ({ ...p, workouts: p.workouts.map(w => ({ ...w, exercises: w.exercises.map(ex => ({ ...ex, exercise_sets: ex.exercise_sets.flatMap(s => (s.set_type !== 'failure' || s.set_number !== 1 ? [{ ...s, set_number: s.set_number + 1 }]
  : [3, 2, 1, 0].map(k => ({ ...s, id: `${s.id}k${k}`, is_active: k === 0, planned_weight: Math.round(s.planned_weight * (1 - 0.06 * k) * 2) / 2, actual_reps_log: [s.planned_reps, s.planned_reps - 1], created_at: at2(5 + k * 14, 18) })))) })) })) }))
// Чат: тренер «отвечает» сам через пару секунд
let n = 0
const msg = (sender, body, ago, rest) => ({ id: `m${n++}`, sender, body, photos: [], source: 'app', created_at: new Date(Date.now() - ago * 60e3).toISOString(), read_at: 'да', ...rest })
const chat = [
  msg('client', 'Здравствуйте! После приседаний тянет переднюю поверхность бедра. Это нормально?', 1585),
  msg('trainer', 'Да, это обычная крепатура после роста веса. Если боль острая или в колене, сразу напиши.', 1560),
  msg('client', 'Поняла, боли в колене нет. Вот мой обед, хватает белка?', 190, { photos: ['f2'], source: 'bot' }),
  msg('trainer', 'Порция хорошая. Добавь вечером творог, и норма на день закрыта.', 45, { read_at: null }),
]
const demoChat = {
  list: async before => (before ? [] : chat.map(m => ({ ...m }))),
  async send(body, files) {
    const m = msg('client', body, 0, { read_at: null, photos: files.length ? await demoApi.upload(ID, files) : [] })
    chat.push(m)
    setTimeout(() => { m.read_at = 'да' }, 2000)
    setTimeout(() => chat.push(msg('trainer', 'Это демо, тренер здесь не настоящий. В кабинете ваше сообщение придёт тренеру сразу.', 0, { read_at: null })), 4000)
    return wait({ ...m })
  },
  read: async () => chat.forEach(m => { if (m.sender === 'trainer') m.read_at = 'да' }),
  signedUrls: async paths => Object.fromEntries(paths.map(p => [p, photoMap[p]])),
}
const demoApi = {
  demo: true,
  findClient: async () => ({ id: ID, full_name: 'Марина Пример', client_type: gym ? 'gym' : 'online_coaching' }),
  load: async () => ({
    programs: gym ? gymPrograms : programs, reports: sorted().filter(r => !gym || r.kind !== 'workout'), sessions: gym ? sessions : [], daily, dailyReady: true, health: healthLink, healthReady: true,
    payments: gym ? [{ id: 1, package_size: 12, amount: 6000, status: 'paid', payment_date: addDays(now, -21) }] : [{ id: 1, ...period(-12, 18) }, { id: 2, ...period(-42, -13) }, { id: 3, ...period(-72, -43) }],
    targets: { kcal: 1750, protein: 120, fat: 58, carbs: 187, water_ml: 2000, steps: 9000, sleep_h: 8, weight: 64 },
  }),
  reports: async () => sorted(),
  saveDaily: () => wait(),
  health: async () => ({ health: healthLink, daily }),
  async connectHealth() { healthLink = { created_at: new Date().toISOString(), last_sync_at: null }; return wait('VL-demo-primer-koda') },
  async disconnectHealth() { healthLink = null; await wait() },
  async addWorkout(id, date, text) { reports.push({ id: `x${Date.now()}`, client_id: ID, kind: 'workout', report_date: date, text, photos: [], source: 'app', created_at: new Date().toISOString() }); await wait() },
  async addNutrition(id, date, paths, text) {
    const r = reports.find(x => x.kind === 'nutrition' && x.report_date === date)
    if (r) { r.photos = [...r.photos, ...paths]; r.text = [r.text, text].filter(Boolean).join('\n') } else reports.push({ id: `x${Date.now()}`, client_id: ID, kind: 'nutrition', report_date: date, text, photos: paths, source: 'app', created_at: new Date().toISOString() })
    await wait()
  },
  async deleteReport(r) { reports.splice(reports.findIndex(x => x.id === r.id), 1) },
  upload: async (id, files) => files.map((f, i) => { const k = `u${Date.now()}${i}`; photoMap[k] = URL.createObjectURL(f); return k }),
  signedUrls: async paths => Object.fromEntries(paths.map(p => [p, photoMap[p]])),
  chat: () => demoChat,
  unread: async () => chat.filter(m => m.sender === 'trainer' && !m.read_at).length,
}
const PROFILE = { id: 'demo', role: 'client', full_name: 'Марина Пример' }

function Screens() {
  const c = useCoaching()
  if (!c.client) return null
  const pick = v => { gym = v; c.reload() }
  return <Shell><div className="vl-seg vl-demo-kind" role="group" aria-label="Чей кабинет показать">{[[false, 'Онлайн-ведение'], [true, 'Клиент зала']].map(([v, l]) => <button key={l} aria-pressed={c.hasSessions === v} onClick={() => pick(v)}>{l}</button>)}</div><Routes>
    <Route path="/my-home" element={<HomePage />} /><Route path="/my-workouts" element={<TrainingPage />} /><Route path="/my-session" element={<SessionPage />} />
    <Route path="/my-nutrition" element={<NutritionPage />} /><Route path="/my-stats" element={<ProgressPage />} /><Route path="/my-reports" element={<ReportsPage />} />
    <Route path="/my-schedule" element={<SchedulePage />} /><Route path="/my-chat" element={<ChatPage />} /><Route path="/my-payments" element={<PaymentsPage />} /><Route path="/my-health" element={<HealthPage />} /><Route path="/my-more" element={<MorePage />} /><Route path="*" element={<Navigate to="/my-home" replace />} />
  </Routes></Shell>
}
export default function DemoApp() {
  return <CoachingProvider api={demoApi} profile={PROFILE}><MemoryRouter initialEntries={['/my-home']}><Screens /></MemoryRouter></CoachingProvider>
}
