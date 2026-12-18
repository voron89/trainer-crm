import { activeSets, counters, extraRow, newSession, planLog } from './sessionModel'

const ex = {
  id: 'e', name: 'Бабочка', exercise_sets: [
    { id: 'b', set_type: 'failure', planned_weight: 75, actual_reps_log: [12, 10], set_number: 1, is_active: true },
    { id: 'old', set_type: 'failure', planned_weight: 60, actual_reps_log: [15], set_number: 1, is_active: false },
    { id: 'w', set_type: 'warmup', planned_weight: 40, actual_reps_log: [], set_number: 1, is_active: true },
  ],
}

test('строки — активные подходы, разминка первой, подсказка — последние повторы', () => {
  const s = newSession({ id: 'd', name: 'День', exercises: [ex] })
  const rows = s.exercises[0].rows
  expect(rows.map(r => [r.mode, r.weight, r.hint])).toEqual([['warmup', '40', null], ['failure', '75', 10]])
  expect(activeSets(ex).map(x => x.id)).toEqual(['w', 'b'])
})

test('тот же вес — дописать повторы в подход', () => {
  const s = newSession({ id: 'd', exercises: [ex] }), e = s.exercises[0]
  const p = planLog(e, e.rows[1], 11)
  expect(p).toMatchObject({ kind: 'append', at: 2, log: [12, 10, 11] })
  expect(p.set.id).toBe('b')
})

test('сменили вес у подхода — новый подход вместо старого', () => {
  const s = newSession({ id: 'd', exercises: [ex] }), e = s.exercises[0]
  expect(planLog(e, { ...e.rows[1], weight: '77,5' }, 9)).toMatchObject({ kind: 'replace', weight: 77.5, reps: 9, old: { id: 'b' } })
})

test('лишний подход на том же весе дописывается, на новом весе — добавляется', () => {
  const s = newSession({ id: 'd', exercises: [ex] }), e = s.exercises[0]
  const r = extraRow(e)
  expect(r).toMatchObject({ mode: 'failure', weight: '75', ref: 'b', hint: 10 })
  expect(planLog(e, { ...r, ref: null }, 8).kind).toBe('append')
  expect(planLog(e, { ...r, ref: null, weight: '80' }, 6)).toMatchObject({ kind: 'insert', weight: 80, number: 2 })
})

test('упражнение без подходов получает пустую строку; объём без разминки', () => {
  const s = newSession({ id: 'd', exercises: [ex, { id: 'p', name: 'Планка', exercise_sets: [] }] })
  expect(s.exercises[1].rows).toHaveLength(1)
  s.exercises[0].rows = s.exercises[0].rows.map(r => ({ ...r, done: true, reps: '10' }))
  expect(counters(s)).toEqual({ total: 3, done: 2, volume: 750 })
})

test('черновик берёт свежие подходы из программы, отметки остаются', () => {
  const { refresh } = require('./sessionModel')
  const s = newSession({ id: 'd', exercises: [ex] })
  s.exercises[0].rows[1] = { ...s.exercises[0].rows[1], done: true, reps: '11' }
  const fresh = { ...ex, exercise_sets: ex.exercise_sets.map(x => (x.id === 'b' ? { ...x, actual_reps_log: [12, 10, 11, 9] } : x)) }
  const r = refresh(s, { exercises: [fresh] })
  expect(r.exercises[0].sets.find(x => x.id === 'b').log).toEqual([12, 10, 11, 9])
  expect(r.exercises[0].rows[1]).toMatchObject({ done: true, reps: '11', ref: 'b' })
})
