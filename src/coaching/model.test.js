// Журнал тренировки должен читаться теми же правилами, что и отчёты в CRM и боте
import { parseReport, exerciseSummary } from '../lib/parseReport'
import { musclesOf, planSets, records, exerciseHistory, sessionToText, streak, toNum, upcoming, weekStart, weekday, lastResult, nextInTurn, paidUntil, activeDays, nextSessions, packageBalance, programHistory, sessionWeek } from './model'

const set = (mode, weight, reps, done = true) => ({ mode, weight, reps, done })

test('журнал → текст → разбор без потерь', () => {
  const text = sessionToText({
    name: 'Спина и бицепс', note: 'Тянуло поясницу,\n5 на 10 не пошло',
    exercises: [
      { name: 'Тяга верхнего блока', sets: [set('warmup', '25', '12'), set('warmup', '30', '10'), set('failure', '37,5', '10'), set('failure', '37.5', '9'), set('near_failure', '35', '8'), set('failure', '40', '5', false)] },
      { name: 'Подтягивания', sets: [set('failure', '', '8')] },
      { name: 'Не сделано', sets: [set('failure', '10', '', false)] },
    ],
  }, 58)
  const [day, ...rest] = parseReport(text)
  expect(rest).toHaveLength(0)
  expect(day.label).toBe('День Спина и бицепс')
  expect(day.exercises.map(e => e.name)).toEqual(['Тяга верхнего блока', 'Подтягивания'])
  const [a, b] = day.exercises
  expect(a.warmup).toEqual([{ weight: 25, reps: 12 }, { weight: 30, reps: 10 }])
  expect(a.sets).toEqual([{ weight: 37.5, reps: [10, 9], mode: 'failure' }, { weight: 35, reps: [8], mode: 'near_failure' }])
  expect(b.sets).toEqual([{ weight: 0, reps: [8], mode: 'failure' }])
  expect(b.unparsed.join()).toContain('58 мин')
  expect(exerciseSummary(a).volume).toBe(Math.round(37.5 * 19 + 35 * 8))
})

test('мышцы по названиям', () => {
  const first = n => musclesOf(n)[0]
  expect(first('Жим ногами')).toBe('quads')
  expect(first('Жим гантелей лёжа')).toBe('chest')
  expect(first('Жим стоя')).toBe('delts')
  expect(first('Румынская тяга')).toBe('hams')
  expect(first('Тяга верхнего блока')).toBe('back')
  expect(first('Сгибание ног лёжа')).toBe('hams')
  expect(first('Сгибание рук со штангой')).toBe('biceps')
  expect(first('Разгибание рук на блоке')).toBe('triceps')
  expect(first('Разгибание ног')).toBe('quads')
  expect(first('Ягодичный мост')).toBe('glutes')
  expect(first('Подъём на носки')).toBe('calves')
  expect(first('Подъём ног в висе')).toBe('abs')
  expect(first('Розгинання ніг')).toBe('quads')
})

test('подходы программы: журнал повторов раскрывается в серии', () => {
  const sets = planSets({ exercise_sets: [
    { set_type: 'failure', planned_weight: 35, actual_reps_log: [17, 11], order_index: 1 },
    { set_type: 'warmup', planned_weight: 20, planned_reps: 10, order_index: 0 },
    { set_type: 'failure', planned_weight: 30, is_active: false },
  ] })
  expect(sets.map(s => [s.mode, s.weight, s.hint])).toEqual([['warmup', '20', 10], ['failure', '35', 17], ['failure', '35', 11]])
})

test('даты, серия, расписание', () => {
  expect(weekday('2026-12-17')).toBe(4)
  expect(weekStart('2026-12-20')).toBe('2026-12-14')
  const days = new Set(['2026-12-16', '2026-12-15', '2026-12-13'])
  expect(streak(days, '2026-12-17')).toBe(2)
  const w = [{ id: 'a', day_of_week: 4 }, { id: 'b', day_of_week: 1 }]
  expect(upcoming(w, [], '2026-12-17', 3).map(x => x.day)).toEqual(['2026-12-17', '2026-12-21', '2026-12-24'])
  expect(upcoming(w, [{ kind: 'workout', report_date: '2026-12-17' }], '2026-12-17', 1)[0].day).toBe('2026-12-21')
})

test('рекорды, прошлый раз, числа, оплата', () => {
  const reports = [
    { kind: 'workout', report_date: '2026-12-10', text: '📌Присед\n45х8,7' },
    { kind: 'workout', report_date: '2026-12-03', text: '📌Присед\n40х10' },
  ]
  expect(lastResult(reports, 'присед')).toEqual({ date: '2026-12-10', sets: [{ weight: 45, reps: 8 }, { weight: 45, reps: 7 }] })
  expect(records(exerciseHistory(reports))[0]).toMatchObject({ top: 45, topReps: 8, first: 40, times: 2 })
  expect([toNum('12,5'), toNum(''), toNum('-1'), toNum('abc')]).toEqual([12.5, null, null, null])
  expect(paidUntil([{ status: 'paid', period_end: '2026-12-01' }, { status: 'pending', period_end: '2027-01-01' }])).toBe('2026-12-01')
})

test('без дней недели тренировки идут по кругу', () => {
  const w = [{ name: 'Верх' }, { name: 'День 2. Ноги' }, { name: 'Спина' }]
  const after = name => [{ kind: 'workout', text: sessionToText({ name, exercises: [{ name: 'Жим', sets: [set('failure', '20', '10')] }] }, 0) }]
  expect(nextInTurn(w, []).name).toBe('Верх')
  expect(nextInTurn(w, after('Верх')).name).toBe('День 2. Ноги')
  expect(nextInTurn(w, after('День 2. Ноги')).name).toBe('Спина')
  expect(nextInTurn(w, after('Спина')).name).toBe('Верх')
})

// ── клиенты зала ──
const ses = (at, status, duration_minutes = 60) => ({ id: at + status, scheduled_at: at, status, duration_minutes })

test('ближайшая тренировка — самая ранняя, а не самая дальняя', () => {
  const now = new Date('2026-12-17T12:00:00').getTime()
  const list = [ses('2026-12-25T10:00:00', 'planned'), ses('2026-12-19T10:00:00', 'planned'), ses('2026-12-18T10:00:00', 'cancelled'), ses('2026-12-17T11:30:00', 'planned'), ses('2026-12-17T10:00:00', 'planned')]
  expect(nextSessions(list, now).map(s => s.scheduled_at)).toEqual(['2026-12-17T11:30:00', '2026-12-19T10:00:00', '2026-12-25T10:00:00'])
})

test('остаток пакета, долг и клиент без оплаты', () => {
  const pays = [{ status: 'paid', package_size: 8 }, { status: 'pending', package_size: 8 }, { status: 'paid', package_size: null }]
  const done = n => Array.from({ length: n }, (_, i) => ses(`2026-11-${10 + i}T10:00:00`, 'completed')).concat(ses('2026-11-01T10:00:00', 'missed'))
  expect(packageBalance({}, pays, done(5))).toEqual({ bought: 8, used: 5, left: 3, unpaid: 0, free: false, low: false })
  expect(packageBalance({}, pays, done(10))).toMatchObject({ left: 0, unpaid: 2, low: true })
  expect(packageBalance({ free_of_charge: true }, [], done(3))).toMatchObject({ unpaid: 0, free: true, low: false })
})

test('неделя и серия считают тренировки из расписания', () => {
  const list = [ses('2026-12-14T10:00:00', 'completed'), ses('2026-12-16T10:00:00', 'missed'), ses('2026-12-18T10:00:00', 'planned'), ses('2026-12-19T10:00:00', 'cancelled'), ses('2026-12-07T10:00:00', 'completed')]
  expect(sessionWeek([], list, '2026-12-17')).toEqual({ done: 1, plan: 3 })
  expect(sessionWeek([{ kind: 'workout', report_date: '2026-12-14' }], list, '2026-12-17').done).toBe(1)
  expect([...activeDays([], [], list)].sort()).toEqual(['2026-12-07', '2026-12-14'])
})

test('рекорды из весов, которые тренер записал в программу', () => {
  const s = (planned_weight, actual_reps_log, created_at, set_type = 'failure') => ({ planned_weight, actual_reps_log, created_at, set_type })
  const programs = [{ workouts: [{ exercises: [{ name: 'Жим лёжа', exercise_sets: [
    s(40, [10, 9], '2026-11-01T10:00:00'), s(45, [8], '2026-12-01T10:00:00'), s(42.5, [9], '2026-12-01T10:05:00'), s(20, [15], '2026-12-01T10:00:00', 'warmup'), s(50, [], '2026-12-10T10:00:00'),
  ] }] }] }]
  const h = programHistory(programs)
  expect(h.map(x => [x.date, x.top, x.topReps])).toEqual([['2026-11-01', 40, 10], ['2026-12-01', 45, 8]])
  expect(records(h)[0]).toMatchObject({ top: 45, first: 40, times: 2 })
})
