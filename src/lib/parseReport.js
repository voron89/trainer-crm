// src/lib/parseReport.js
//
// Разбор текстового отчёта клиента о тренировке:
//
//   👉🏻День 1 понедельник            → новый день
//   📌Жим гантелей лежа (15 градусов) → упражнение, скобки — пометка
//   Разминка 15 на 10                → разминка: вес на повторы
//   Разминка 20/25/30   10/8/6       → разминка: веса / повторы
//   Отказ / Около отказ(а)           → тип следующих подходов
//   32х10,9,9   |  35 на 9,9,7       → вес × повторы, подходы через запятую
//   х65 на 11,10   |  60 х,14        → лишние «х» и запятые не мешают
//   32.50 на 11  |  12,5х12          → дробный вес
//
// Ничего не выбрасывает: строки, которые не удалось понять, попадают в
// exercise.unparsed, чтобы тренер видел их как есть.

const NUM = String.raw`\d+(?:[.,]\d+)?`
const toNum = s => { const n = Number(String(s).replace(',', '.')); return Number.isFinite(n) ? n : null }

function clean(line) {
  return line
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, ' ')
    .replace(/[×xXХ]/g, 'х')
    .replace(/\s+/g, ' ')
    .trim()
}

const isDay = (raw, c) => /^день\s*\d*/i.test(c) || (/👉/.test(raw) && /день/i.test(c))
const SET_RE = new RegExp(String.raw`^(?:х\s*)?(${NUM})\s*(?:кг\s*)?(?:х|на)\s*(.*)$`, 'i')
const WARMUP_RE = new RegExp(String.raw`^(${NUM}(?:\s*\/\s*${NUM})*)\s*(?:на|х)?\s*(\d+(?:\s*\/\s*\d+)*)$`, 'i')

// «10,9,,9» → [10, 9, 9]; пустые и мусорные значения пропускаем
const repsList = s => String(s).split(/[,\s]+/).map(x => x.trim()).filter(x => /^\d+$/.test(x)).map(Number)

export const normName = s => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-zа-яёіїєґ0-9 ]/gi, ' ').replace(/\s+/g, ' ').trim()

export function parseReport(text) {
  const days = []
  let day = null
  let ex = null
  let mode = 'work'

  // Если клиент отмечает упражнения 📌, строки без 📌 — это заметки, а не упражнения
  const hasPins = /📌/.test(String(text ?? ''))

  const ensureDay = () => {
    if (!day) { day = { label: '', exercises: [] }; days.push(day) }
    return day
  }

  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const c = clean(raw)
    if (!c) continue

    if (isDay(raw, c)) {
      day = { label: c.replace(/^день/i, 'День'), exercises: [] }
      days.push(day)
      ex = null
      continue
    }

    // Ключевые слова в начале строки
    let rest = c
    const kw = rest.match(/^(разминка|около\s*отказа?|отказ)(?=[\s:.,]|$)[:\s]*/i)
    if (kw) {
      const k = kw[1].toLowerCase()
      rest = rest.slice(kw[0].length).trim()
      if (k.startsWith('разминка')) {
        if (ex) {
          const m = rest.match(WARMUP_RE)
          if (m) {
            const ws = m[1].split('/').map(toNum)
            const rs = m[2].split('/').map(Number)
            ws.forEach((w, i) => ex.warmup.push({ weight: w, reps: rs[i] ?? rs[rs.length - 1] ?? null }))
          } else if (rest) ex.unparsed.push(raw.trim())
        }
        continue
      }
      mode = k.startsWith('около') ? 'near_failure' : 'failure'
      if (!rest) continue
    }

    const m = rest.match(SET_RE)
    if (m && ex) {
      const weight = toNum(m[1])
      const reps = repsList(m[2])
      if (reps.length) ex.sets.push({ weight, reps, mode })
      else ex.unparsed.push(raw.trim())
      continue
    }

    if (/^без\s+разминки/i.test(rest)) { if (ex) ex.note = [ex.note, 'без разминки'].filter(Boolean).join('; '); continue }

    // Строка с буквами без подходов — новое упражнение
    if (/[a-zа-яёіїєґ]{3,}/i.test(rest) && !/^\d/.test(rest) && (!hasPins || /📌/.test(raw))) {
      const note = (c.match(/\((.*?)\)/) || [])[1]?.trim() || ''
      const name = c.replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim()
      ex = { name, key: normName(name), note, warmup: [], sets: [], unparsed: [] }
      ensureDay().exercises.push(ex)
      mode = 'work'
      continue
    }

    if (ex) ex.unparsed.push(raw.trim())
  }

  return days.filter(d => d.exercises.length)
}

// Сводка по упражнению: лучший вес, повторы на нём, объём, всего повторов
export function exerciseSummary(ex) {
  const sets = ex.sets.flatMap(s => s.reps.map(r => ({ weight: s.weight ?? 0, reps: r })))
  if (!sets.length) return null
  const top = Math.max(...sets.map(s => s.weight))
  return {
    top,
    topReps: Math.max(...sets.filter(s => s.weight === top).map(s => s.reps)),
    volume: Math.round(sets.reduce((a, s) => a + s.weight * s.reps, 0)),
    reps: sets.reduce((a, s) => a + s.reps, 0),
    sets: sets.length,
  }
}

/**
 * Сравнение с прошлым разом. reports — отчёты клиента от новых к старым
 * ({ id, text, created_at }). Для каждого упражнения отчёта ищется то же
 * упражнение раньше: сначала в предыдущих днях этого отчёта, потом в
 * более старых отчётах.
 * Возвращает Map: `${dayIndex}:${exIndex}` → { prev, cur, date }
 */
export function compareWithPrevious(report, olderReports) {
  const days = parseReport(report.text)
  const history = []   // [{ key, summary, label }] от новых к старым
  for (const r of olderReports) {
    const ds = parseReport(r.text)
    for (let d = ds.length - 1; d >= 0; d--) {
      for (const e of ds[d].exercises) {
        const s = exerciseSummary(e)
        if (s) history.push({ key: e.key, summary: s, label: ds[d].label, date: r.created_at })
      }
    }
  }

  const result = new Map()
  days.forEach((day, di) => {
    day.exercises.forEach((e, ei) => {
      const cur = exerciseSummary(e)
      if (!cur) return
      // Ранее в этом же отчёте
      let prev = null
      for (let d = di - 1; d >= 0 && !prev; d--) {
        const same = days[d].exercises.find(x => x.key === e.key)
        const s = same && exerciseSummary(same)
        if (s) prev = { summary: s, label: days[d].label, date: report.created_at }
      }
      if (!prev) {
        const h = history.find(x => x.key === e.key)
        if (h) prev = { summary: h.summary, label: h.label, date: h.date }
      }
      result.set(`${di}:${ei}`, { cur, prev })
    })
  })
  return { days, compare: result }
}

// Похоже ли сообщение на отчёт о тренировке (для бота — та же логика на сервере)
export function looksLikeWorkout(text) {
  const t = String(text ?? '')
  const setLines = t.split(/\n/).filter(l => SET_RE.test(clean(l).replace(/^(отказ|около\s*отказа?)\s*/i, ''))).length
  return (/📌/.test(t) && setLines >= 1) || setLines >= 3
}
