// src/components/programs/parseProgram.js
//
// Разбор тренировочного плана из текста. Работает построчно:
//
//   👉🏻День 1                    → новый тренировочный день
//   ❌Грудь❌                     → группа мышц (попадает в название дня)
//   • Жим гантелей / Подтягивания → упражнение (маркер • не обязателен)
//   Сгибания + разгибания         → суперсет: два упражнения
//   Разминка 17,5/20 на 10/8      → разминочные подходы (вес/вес на повт/повт)
//   Отказ                         → следующие подходы — в отказ
//   Около отказ за 2/3 повтора    → следующие подходы — около отказа
//   Без разминки                  → заметка к упражнению
//   35 х 17,11  /  35 на 17,11    → один подход на 35 кг, повторы по сериям: 17, 11
//                                   (попадают в журнал повторов подхода)
//   12,5х12,15                    → дробный вес через запятую
//   1-17,9                        → свой вес: номер подхода и повторы
//   45/55х9/10,10/10              → суперсет: подходы через запятую, «/» делит упражнения
//   45/55х11,12/                  → суперсет, один подход: 11 повт. на 45, 12 на 55
//   Свой вес х9                   → свой вес
//
// Можно писать и в одну строку: «Разминка 10/15 на 10/8 Отказ 30х7,8 25х10».

const DAY_MAP = {
  'понедельник': 1, 'вторник': 2, 'среда': 3, 'четверг': 4,
  'пятница': 5, 'суббота': 6, 'воскресенье': 7,
}

const NUM = String.raw`\d+(?:[.,]\d+)?`

const toNum = s => {
  if (s == null) return null
  const t = String(s).trim().replace(',', '.')
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

const toInt = s => {
  const n = parseInt(String(s ?? '').trim(), 10)
  return Number.isFinite(n) ? n : null
}

const capitalize = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s

// Эмодзи и декоративные символы — мешают распознаванию
function clean(line) {
  return line
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, ' ')
    .replace(/[×xXХ]/g, 'х')
    .replace(/\s+/g, ' ')
    .trim()
}

const isMuscleHeader = raw => /❌/.test(raw)

// Ключевые слова, которые делят строку на сегменты
const KEYWORD = /(разминка|около\s*отказа?|отказ|без\s+разминки)/gi

/**
 * Подходы «вес х повторы» внутри куска текста.
 * Возвращает [{ weights: [..], rounds: [[r1, r2..], ..] }]
 * weights — по одному на упражнение суперсета; rounds — по одному на подход.
 */
function parseWeightReps(text) {
  const entries = []
  const re = new RegExp(String.raw`(свой\s*вес|${NUM}(?:\s*\/\s*${NUM})*)\s*(?:х|на(?=\s*[\d,]))`, 'gi')
  const matches = [...text.matchAll(re)]
  matches.forEach((m, i) => {
    const repsStart = m.index + m[0].length
    const repsEnd = i + 1 < matches.length ? matches[i + 1].index : text.length
    const repsText = text.slice(repsStart, repsEnd).trim()

    const weights = /свой/i.test(m[1])
      ? [null]
      : m[1].split('/').map(toNum)

    let rounds
    if (weights.length > 1 && /\/\s*$/.test(repsText) && !/\/./.test(repsText.replace(/\/\s*$/, ''))) {
      // «45/55х11,12/» — один подход суперсета: повторы через запятую идут
      // по упражнениям (11 — к 45 кг, 12 — к 55 кг), «/» в конце закрывает подход
      rounds = [repsText.replace(/\/\s*$/, '').split(',').map(toInt)]
    } else {
      // «45/55х9/10,10/10» — подходы через запятую, внутри подхода «/» делит упражнения
      rounds = repsText
        .split(',')
        .map(r => r.trim())
        .filter(r => r !== '' && /\d/.test(r))
        .map(r => r.split('/').map(toInt))
    }

    if (rounds.length) entries.push({ weights, rounds })
  })
  return entries
}

// «17,5/20 на 10/8» или «20 на 8»
function parseWarmup(text) {
  // «на» можно не писать: «Разминка 20/25/30   10/8/6»
  const m = text.match(new RegExp(String.raw`(${NUM}(?:\s*\/\s*${NUM})*)\s*(?:на\s*|х\s*|\s)\s*(\d+(?:\s*\/\s*\d+)*)`, 'i'))
  if (!m) return []
  const weights = m[1].split('/').map(toNum)
  const reps = m[2].split('/').map(toInt)
  return weights.map((w, i) => ({ weight: w, reps: reps[i] ?? null }))
}

export function parseProgram(text) {
  const workouts = []
  let day = null          // текущий день
  let group = []          // упражнения текущего блока (больше одного — суперсет)
  let mode = 'failure'    // тип следующих подходов

  const newDay = (num, rest) => {
    const lower = rest.toLowerCase()
    let dayOfWeek = num >= 1 && num <= 7 ? num : null
    for (const [name, n] of Object.entries(DAY_MAP)) {
      if (lower.includes(name)) { dayOfWeek = n; break }
    }
    day = { num, label: rest.trim(), day_of_week: dayOfWeek, muscles: [], exercises: [] }
    workouts.push(day)
    group = []
    mode = 'failure'
  }

  const newExercise = rawName => {
    if (!day) newDay(workouts.length + 1, '')
    const name = rawName.replace(/[:\s]+$/, '').trim()
    const parts = name.split(/\s*\+\s*/).filter(Boolean)
    group = parts.map(p => ({
      name: capitalize(p),
      notes: parts.length > 1 ? [`Суперсет: ${parts.map(capitalize).join(' + ')}`] : [],
      sets: [],
    }))
    group.forEach(ex => day.exercises.push(ex))
    mode = 'failure'
  }

  const addNote = note => group.forEach(ex => { if (!ex.notes.includes(note)) ex.notes.push(note) })

  // Одна запись «вес х повторы,повторы» = один подход с этим весом;
  // повторы через запятую — серии, они идут в журнал повторов (actual_reps_log)
  const addSets = (entries, type) => {
    if (!group.length) return
    for (const { weights, rounds } of entries) {
      group.forEach((ex, i) => {
        if (group.length > 1 && weights.length === 1 && i > 0) return
        // Суперсет: i-й вес и i-е повторы в каждой серии. Одиночное упражнение: первый вес.
        const weight = weights.length > 1 ? (weights[i] ?? null) : weights[0]
        const log = rounds.map(r => (group.length > 1 ? r[i] : r[0])).filter(n => n != null)
        ex.sets.push({ weight, reps: null, reps_log: log, set_type: type })
      })
    }
  }

  // Сегмент после ключевого слова (или вся строка без ключевых слов)
  const handleSegment = (keyword, body) => {
    const kw = (keyword || '').toLowerCase()
    if (kw.startsWith('разминка')) {
      parseWarmup(body).forEach(s => group.forEach((ex, i) => {
        if (i === 0 || group.length === 1) ex.sets.push({ ...s, reps_log: s.reps != null ? [s.reps] : [], set_type: 'warmup' })
      }))
      return
    }
    if (kw.startsWith('около')) {
      mode = 'near_failure'
      const note = body.replace(new RegExp(String.raw`(свой\s*вес|${NUM}(?:\s*\/\s*${NUM})*)\s*х.*$`, 'i'), '').trim()
      addNote(note ? `Около отказа ${note}` : 'Около отказа')
    } else if (kw.startsWith('отказ')) {
      mode = 'failure'
    } else if (kw.startsWith('без')) {
      addNote('Без разминки')
    }
    addSets(parseWeightReps(body), mode)
  }

  // 📌 — тоже маркер упражнения; эмодзи потом вычищаются, поэтому меняем заранее
  const rawLines = text.split('\n').map(l => l.replace(/📌/g, '•'))

  // «День 2 Среда • Выпады» — день и упражнение в одной строке
  const lines = []
  for (const raw of rawLines) {
    const m = clean(raw).match(/^(день\s*\d+[^•*·]*)([•*·].*)$/i)
    if (m) { lines.push(m[1]); lines.push(m[2]) } else lines.push(raw)
  }

  const hasSetData = l => /\d|разминка|отказ|без\s+разминки|свой\s*вес/i.test(clean(l))
  const nextNonEmpty = i => {
    for (let j = i + 1; j < lines.length; j++) if (clean(lines[j])) return lines[j]
    return ''
  }

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li]
    const line = clean(raw)
    if (!line) continue

    // ── День ─────────────────────────────────────────────────
    const dayMatch = line.match(/^день\s*(\d+)\s*(.*)$/i)
    if (dayMatch) { newDay(parseInt(dayMatch[1], 10), dayMatch[2]); continue }

    // ── Группа мышц ──────────────────────────────────────────
    if (isMuscleHeader(raw)) {
      if (day) {
        const m = capitalize(line.replace(/[•*·]/g, '').trim().toLowerCase())
        if (m && !day.muscles.includes(m)) day.muscles.push(m)
      }
      group = []
      continue
    }

    // «х65 на 11,10» — лишний «х» перед весом
    let body = line.replace(/^[•*·\-–]\s*/, '').replace(/^х\s*(?=\d)/i, '')

    // ── Свой вес с номером серии: «1-17,9» ──────────────────
    const bw = body.match(/^\d+\s*[-–]\s*(\d+(?:\s*,\s*\d+)*)$/)
    if (bw && group.length) {
      group[0].sets.push({ weight: null, reps: null, reps_log: bw[1].split(',').map(toInt).filter(n => n != null), set_type: mode })
      continue
    }

    // ── Название упражнения (с данными в той же строке или без) ──
    const firstData = body.search(new RegExp(String.raw`разминка|около\s*отказ|отказ|без\s+разминки|свой\s*вес|${NUM}(?:\s*\/\s*${NUM})*\s*(?:х|на\s*[\d,])`, 'i'))
    const hasMarker = /^[•*·\-–]/.test(line)
    if (firstData !== 0 && (hasMarker || !/\d/.test(body) || firstData > 0)) {
      const colon = body.indexOf(':')
      const nameEnd = colon !== -1 && (firstData === -1 || colon < firstData) ? colon : (firstData === -1 ? body.length : firstData)
      const name = body.slice(0, nameEnd).trim()
      // Строка без маркера и без данных — упражнение, только если за ней идут подходы.
      // Иначе это заметка к текущему упражнению («Линейный», «Тяжёлый»).
      if (!hasMarker && firstData === -1 && !hasSetData(nextNonEmpty(li))) {
        if (group.length) addNote(capitalize(name.replace(/:$/, '')))
        continue
      }
      if (name && /[а-яёa-z]/i.test(name)) {
        newExercise(name)
        body = body.slice(colon !== -1 && nameEnd === colon ? colon + 1 : nameEnd).trim()
        if (!body) continue
      }
    }

    // ── Подходы и ключевые слова ─────────────────────────────
    const parts = body.split(KEYWORD)
    // parts: [до, ключ1, после1, ключ2, после2, ...]
    if (parts[0].trim()) handleSegment(null, parts[0])
    for (let i = 1; i < parts.length; i += 2) handleSegment(parts[i], parts[i + 1] || '')
  }

  const DAY_NAMES = { 1: 'Понедельник', 2: 'Вторник', 3: 'Среда', 4: 'Четверг', 5: 'Пятница', 6: 'Суббота', 7: 'Воскресенье' }

  return workouts
    .filter(w => w.exercises.length)
    .map((w, i) => ({
      name: `День ${w.num} — ${w.label ? capitalize(w.label) : (w.muscles.join(', ') || DAY_NAMES[w.day_of_week] || '')}`.replace(/ — $/, ''),
      day_of_week: w.day_of_week,
      order_index: i,
      exercises: w.exercises.map(ex => ({
        name: ex.name,
        comment: ex.notes.join('. '),
        sets: ex.sets,
      })),
    }))
}

export default parseProgram
