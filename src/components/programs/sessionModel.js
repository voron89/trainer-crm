// Тренировка тренера: строки журнала поверх подходов программы.
// Данные те же, что в редакторе: подход = вес, actual_reps_log = записанные
// повторы на этом весе; новый вес = новый подход, старый уходит в историю.

const ORDER = { warmup: 0, failure: 1, near_failure: 2 }

export const toW = v => {
  if (v == null || String(v).trim() === '') return null
  const n = Number(String(v).replace(',', '.').replace(/\s/g, ''))
  return Number.isFinite(n) && n >= 0 ? n : null
}
export const wStr = w => (w == null ? '' : String(w).replace('.', ','))

export function activeSets(ex) {
  return (ex.exercise_sets || []).filter(s => s.is_active !== false)
    .sort((a, b) => (ORDER[a.set_type] ?? 1) - (ORDER[b.set_type] ?? 1) || (a.set_number || 0) - (b.set_number || 0))
    .map(s => ({ id: s.id, mode: s.set_type || 'failure', weight: s.planned_weight == null ? null : Number(s.planned_weight), log: s.actual_reps_log || [], number: s.set_number || 1, order: s.order_index ?? 0 }))
}

let seq = 0
const row = (set, extra = {}) => ({
  key: `r${++seq}`, ref: set.id || null, mode: set.mode, weight: wStr(set.weight),
  hint: set.log?.length ? set.log[set.log.length - 1] : null, history: set.log || [],
  reps: '', done: false, undo: null, ...extra,
})

export function newSession(workout, clientName) {
  const day = new Date().toLocaleDateString('en-CA')
  return {
    workoutId: workout.id, name: workout.name, client: clientName || '', date: day, startedAt: Date.now(),
    exercises: [...(workout.exercises || [])].sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0)).map(ex => {
      const sets = activeSets(ex)
      return { id: ex.id, name: ex.name, comment: ex.trainer_comment || '', sets, rows: sets.length ? sets.map(s => row(s)) : [row({ mode: 'failure', weight: null, log: [] })] }
    }),
  }
}

// Ещё один подход: тот же вес и тип, что у последней строки
export function extraRow(ex) {
  const last = ex.rows[ex.rows.length - 1] || { mode: 'failure', weight: '' }
  const mode = last.mode === 'warmup' ? 'failure' : last.mode
  const same = ex.sets.find(s => s.mode === mode && s.weight === toW(last.weight))
  return row(same || { mode, weight: toW(last.weight), log: [] }, { ref: same?.id || null })
}

// Что записать в базу по нажатию «сделано»
//   append  — тот же вес: дописать повторы в подход
//   replace — у подхода сменился вес: старый в историю, новый с этими повторами
//   insert  — нового веса в программе нет: добавить подход
export function planLog(ex, r, reps) {
  const w = toW(r.weight)
  const own = ex.sets.find(s => s.id === r.ref)
  if (own && own.weight === w) return { kind: 'append', set: own, log: [...own.log, reps], at: own.log.length }
  if (own) return { kind: 'replace', old: own, weight: w, reps }
  const same = ex.sets.find(s => s.mode === r.mode && s.weight === w)
  if (same) return { kind: 'append', set: same, log: [...same.log, reps], at: same.log.length }
  const n = ex.sets.filter(s => s.mode === r.mode).length + 1
  return { kind: 'insert', mode: r.mode, weight: w, reps, number: n, order: ex.sets.length }
}

export function counters(s) {
  const rows = s.exercises.flatMap(e => e.rows), done = rows.filter(r => r.done)
  const volume = done.filter(r => r.mode !== 'warmup').reduce((a, r) => a + (toW(r.weight) || 0) * Number(r.reps || 0), 0)
  return { total: rows.length, done: done.length, volume }
}

// Вернулись к начатой тренировке: отметки оставляем, подходы берём свежие из
// программы — вдруг тренер успел что-то поправить в редакторе
export function refresh(saved, workout) {
  const byId = new Map((workout.exercises || []).map(e => [e.id, e]))
  return {
    ...saved,
    exercises: saved.exercises.filter(e => byId.has(e.id)).map(e => {
      const sets = activeSets(byId.get(e.id)), ids = new Set(sets.map(x => x.id))
      return { ...e, sets, rows: e.rows.map(r => (ids.has(r.ref) ? r : { ...r, ref: null, undo: null })) }
    }),
  }
}
