// supabase/functions/_shared/schedule-text.ts
//
// «Иванов 8 тренировок пн чт 19:00 с 4 января» → клиент, дни, время, даты.
// Чистая логика без базы и Telegram, тесты — src/lib/scheduleText.test.js.
// Правило: чего нет в тексте, того не додумываем, а спрашиваем.

const SERIES_TZ = 'Europe/Kyiv'
export const MAX_SERIES = 60
export const MAX_SERIES_MONTHS = 12
export const DEFAULT_SERIES_DURATION = 60

export type SeriesRequest = {
  name: string
  days: { day: number; time: string | null }[] // day: 0 — воскресенье, как getDay()
  count: number | null
  weeks: number | null
  start: string | null // YYYY-MM-DD по Киеву
  duration: number | null
}
export type SeriesField = 'name' | 'days' | 'time' | 'count'

// ── Словари (русский и украинский) ───────────────────────────

const L = '(?<![\\p{L}\\d])' // граница слова: \b в JavaScript не знает кириллицу
const R = '(?![\\p{L}\\d])'
const rx = (s: string, flags = 'u') => new RegExp(s, flags)

const DAY_FORMS: [number, string][] = [
  [1, "пн|понедельник|понедельника|понедельникам|понеділок|понеділка|понеділкам|понеділках"],
  [2, "вт|вторник|вторника|вторникам|вівторок|вівторка|вівторкам|вівторках"],
  [3, "ср|среда|среду|среды|средам|середа|середу|середи|середам|середах"],
  [4, "чт|четверг|четверга|четвергам|четвер|четверга|четвергам|четвергах"],
  [5, "пт|пятница|пятницу|пятницы|пятницам|п'ятниця|п'ятницю|п'ятниці|п'ятницям|п'ятницях"],
  [6, "сб|суббота|субботу|субботы|субботам|субота|суботу|суботи|суботам|суботах"],
  [0, "вс|вск|нд|воскресенье|воскресенья|воскресеньям|неділя|неділю|неділі|неділям|неділях"],
]
const DAY_OF = new Map(DAY_FORMS.flatMap(([d, forms]) => forms.split('|').map(f => [f, d] as [string, number])))
const DAY_ANY = [...DAY_OF.keys()].sort((a, b) => b.length - a.length).join('|')
const DAY_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']

const MONTHS = [
  'янв(?:ар[ьяе])?|січ(?:ень|ня|ні)?', 'фев(?:р|рал[ьяе])?|лют(?:ий|ого)?', 'мар(?:т|та|те)?|бер(?:езень|езня)?',
  'апр(?:ел[ьяе])?|квіт(?:ень|ня)?', 'ма[йяе]|трав(?:ень|ня)?', 'июн[ьяе]?|черв(?:ень|ня)?',
  'июл[ьяе]?|лип(?:ень|ня)?', 'авг(?:уст|уста)?|серп(?:ень|ня)?', 'сен(?:т|тябр[ьяе])?|вер(?:есень|есня)?',
  'окт(?:ябр[ьяе])?|жовт(?:ень|ня)?', 'ноя(?:бр[ьяе])?|лист(?:опад|опада)?', 'дек(?:абр[ьяе])?|груд(?:ень|ня)?',
]

const NUMBERS: Record<string, number> = {
  один: 1, одну: 1, одна: 1, одно: 1, два: 2, две: 2, дві: 2, три: 3, четыре: 4, чотири: 4, пять: 5, "п'ять": 5,
  шесть: 6, шість: 6, семь: 7, сім: 7, восемь: 8, вісім: 8, девять: 9, "дев'ять": 9, десять: 10,
  двенадцать: 12, дванадцять: 12, пятнадцать: 15, "п'ятнадцять": 15, шестнадцать: 16, шістнадцять: 16,
  двадцать: 20, двадцять: 20, тридцать: 30, тридцять: 30,
}
const NUM = `(\\d{1,3}|${Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join('|')})`
const toNum = (s: string) => NUMBERS[s] ?? Number(s)

const FILLER = new Set((
  'для клиент клиента клиенту клиентка клиентке клієнт клієнта клієнту клієнтка клієнтці запиши записать запись запис записати ' +
  'добавь добавить додай додати поставь поставить постав поставити серия серию серія серію тренировка тренировку тренировки ' +
  'тренировок тренування тренувань занятие занятия заняття пожалуйста будь ласка в во у на по с со з із зі и і й та а о об ' +
  'каждый каждую каждое кожен кожну кожний кожного начиная починаючи время час неделю недели тиждень года год року р г ' +
  'числа время часов вечера утра дня'
).split(/\s+/))

export const normText = (s: unknown) => String(s ?? '').toLowerCase()
  .replace(/ё/g, 'е').replace(/[’ʼ`´‘]/g, "'").replace(/[–—−]/g, '-').replace(/\s+/g, ' ').trim()

// ── Даты по Киеву ────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0')
const kyivParts = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: SERIES_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
}).formatToParts(d).map(p => [p.type, p.value]))
const kyivDay = (d: Date) => { const p = kyivParts(d); return `${p.year}-${p.month}-${p.day}` }

// Дни считаем как даты календаря в UTC-полночь — перевод часов на них не влияет
const dayMs = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`)
const shiftDay = (ymd: string, n: number) => new Date(dayMs(ymd) + n * 86400_000).toISOString().slice(0, 10)
const weekday = (ymd: string) => new Date(dayMs(ymd)).getUTCDay()

/** Киевские дата и время → момент в UTC. Серия на 19:00 остаётся на 19:00 после перевода часов */
export function kyivToUtc(ymd: string, time: string) {
  const want = Date.parse(`${ymd}T${time}:00Z`)
  let t = want
  for (let i = 0; i < 2; i++) {
    const p = kyivParts(new Date(t))
    t += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute)
  }
  return new Date(t)
}

export function slotLabel(iso: string) {
  const p = kyivParts(new Date(iso))
  return `${DAY_SHORT[weekday(`${p.year}-${p.month}-${p.day}`)]} ${p.day}.${p.month} ${pad(+p.hour % 24)}:${p.minute}`
}

// ── Разбор ───────────────────────────────────────────────────

/**
 * expect — что бот спросил последним: тогда голое число или слово — это ответ на вопрос.
 * problem — текст понят, но выполнить нельзя; показываем тренеру как есть.
 */
export function parseSeries(source: string, now = new Date(), expect: SeriesField[] = []) {
  const today = kyivDay(now)
  const req: SeriesRequest = { name: '', days: [], count: null, weeks: null, start: null, duration: null }
  let problem = ''
  const fail = (m: string) => { problem ||= m }
  let text = ` ${normText(source)} `

  // Вырезает все совпадения, для каждого вызывает fn; строка из fn встаёт на место найденного
  const take = (pattern: string, fn: (...m: string[]) => string | void) => {
    text = text.replace(rx(pattern, 'gu'), (...a) => ` ${fn(...a.slice(0, -2).map((x: any) => (typeof x === 'string' ? x : ''))) ?? ''} `)
  }
  const setDuration = (min: number) => {
    if (min < 15 || min > 240) fail('Длительность должна быть от 15 до 240 минут.')
    else req.duration = min
  }
  const clock = (h: number, m: number) => {
    if (h > 23 || m > 59) { fail(`Не понял время ${h}:${pad(m)}.`); return '' }
    return `@${pad(h)}:${pad(m)}`
  }

  // 19:00-20:30 — время и длительность сразу
  take(`(?<![\\d:.])(\\d{1,2}):(\\d{2})\\s*-\\s*(\\d{1,2}):(\\d{2})(?![\\d:])`, (_, h1, m1, h2, m2) => {
    setDuration(+h2 * 60 + +m2 - +h1 * 60 - +m1)
    return clock(+h1, +m1)
  })

  // Длительность: «по 90 мин», «по 1,5 часа». «В 19 часов» — это время, его разберём ниже
  take(`${L}(?:по\\s+)?(\\d{2,3})\\s*(?:мин|минут|минуты|хв|хвилин|хвилини)${R}\\.?`, (_, n) => setDuration(+n))
  take(`${L}(?:по\\s+)?(?:полтора часа|півтори години)${R}`, () => setDuration(90))
  take(`${L}по\\s+(?:часу|годині)${R}`, () => setDuration(60))
  take(`${L}(?:(по|в|о|об)\\s+)?(\\d)(?:[.,](\\d))?\\s*(?:час|часа|часов|ч|година|години|годин|год)${R}(?!\\s*(?:утра|вечера|дня|ранку|вечора))`, (all, pre, h, half) => {
    if (pre && pre !== 'по') return all
    if (pre === 'по' || half || +h <= 3) return setDuration(Math.round((+h + Number(`0.${half || 0}`)) * 60))
    return all
  })

  // «2 раза в неделю» — не срок серии, а частота: её и так задают дни
  take(`${L}(?:${NUM}\\s+)?раз(?:а|и|ів)?\\s+(?:в|на)\\s+(?:неделю|тиждень)${R}`, () => {})

  // Дата начала
  const setStart = (pre: string, y: number | null, m: number, d: number, raw: string) => {
    if (/^(?:по|до)$/.test(pre)) return fail('Дату окончания я не разбираю. Напиши, сколько тренировок или недель.')
    const build = (year: number) => `${year}-${pad(m)}-${pad(d)}`
    const valid = (s: string) => !Number.isNaN(dayMs(s)) && new Date(dayMs(s)).toISOString().slice(0, 10) === s
    let date = build(y ?? +today.slice(0, 4))
    // Дата без года, которая уже прошла, — это следующий год
    if (y == null && date < today) date = build(+today.slice(0, 4) + 1)
    if (!valid(date)) return fail(`Нет такой даты: ${raw.trim()}.`)
    if (date < today) return fail(`Дата ${raw.trim()} уже прошла.`)
    if (req.start && req.start !== date) return fail('Вижу две даты. Напиши одну дату начала и сколько тренировок.')
    req.start = date
  }
  const FROM = '(?:(с|со|з|із|зі|от|від|по|до)\\s+)?'
  MONTHS.forEach((forms, i) => take(`${L}${FROM}(\\d{1,2})(?:-?го)?\\s+(?:${forms})${R}\\.?(?:\\s+(20\\d{2}))?`,
    (raw, pre, d, y) => setStart(pre, y ? +y : null, i + 1, +d, raw)))
  take(`(?<![\\p{L}\\d:.])${FROM}(\\d{1,2})[./](\\d{1,2})(?:[./](20\\d{2}|\\d{2}))?(?![\\d:])`, (raw, pre, a, b, y) => {
    // «10.30» и «19.00» — время через точку: такого месяца не бывает
    if (!y && (+b < 1 || +b > 12) && b.length === 2 && !pre) return clock(+a, +b)
    if (+b < 1 || +b > 12) return fail(`Не понял дату ${raw.trim()}.`)
    setStart(pre, y ? (y.length === 2 ? 2000 + +y : +y) : null, +b, +a, raw)
  })
  const setRelative = (n: number) => { if (!req.start) req.start = shiftDay(today, n) }
  take(`${L}(?:с|со|з|із|від|от)\\s+(?:сегодня|сегодняшнего дня|сьогодні)${R}`, () => setRelative(0))
  take(`${L}(?:с|со|з|із|від|от)\\s+(?:завтра|завтрашнего дня)${R}`, () => setRelative(1))
  take(`${L}(?:с|со|з|із|від|от)\\s+(?:послезавтра|післязавтра)${R}`, () => setRelative(2))
  take(`${L}(?:с|со|з|із|від|от)\\s+(?:следующей недели|наступного тижня)${R}`, () => setRelative((8 - weekday(today)) % 7 || 7))
  take(`${L}(?:с|со|з|із|від|от)\\s+(?:(?:следующего|следующей|наступного|наступної)\\s+)?(понедельника|понеділка|вторника|вівторка|среды|середи|четверга|пятницы|п'ятниці|субботы|суботи|воскресенья|неділі)${R}`,
    (_, d) => setRelative((DAY_OF.get(d)! - weekday(today) + 7) % 7 || 7))

  // Срок: недели, месяц (как в CRM — 4 недели), количество тренировок
  const setWeeks = (n: number) => { req.weeks = n }
  take(`${L}(?:на\\s+)?${NUM}\\s*(?:недель|недели|неделю|неделя|нед|тижнів|тижні|тиждень|тиж)${R}\\.?`, (_, n) => setWeeks(toNum(n)))
  take(`${L}на\\s+(?:неделю|тиждень)${R}`, () => setWeeks(1))
  take(`${L}(?:на\\s+)?${NUM}\\s*(?:месяцев|месяца|месяц|мес|місяців|місяці|місяць|міс)${R}\\.?`, (_, n) => setWeeks(toNum(n) * 4))
  take(`${L}на\\s+(?:месяц|місяць)${R}`, () => setWeeks(4))
  take(`${L}${NUM}\\s*(?:трен|тр|тренировок|тренировки|тренировка|тренировку|тренування|тренувань|занятий|занятия|занятие|занять|заняття|раз|раза|разів|рази)${R}\\.?`,
    (_, n) => { req.count = toNum(n) })

  // Время: 19:00, 19-00, «в 19», «19 часов», «в 7 вечера»
  const partOfDay = (h: number, part: string) => (/^(?:вечера|вечора|дня)$/.test(part) && h < 12 ? h + 12 : h)
  const PART = '(?:\\s+(утра|вечера|дня|ранку|вечора))?'
  take(`(?<![\\d:@.])(\\d{1,2})(?::|-)(\\d{2})(?![\\d:])${PART}`, (_, h, m, part) => clock(partOfDay(+h, part), +m))
  take(`${L}(?:в|о|об)\\s+(\\d{1,2})(?:\\s*(?:часов|часа|час|ч|годині|годин|год))?${PART}${R}`, (_, h, part) => clock(partOfDay(+h, part), 0))
  take(`${L}(\\d{1,2})\\s*(?:часов|часа|час|ч|годині|годин|год)${PART}${R}`, (_, h, part) => clock(partOfDay(+h, part), 0))
  take(`${L}(\\d{1,2})\\s+(утра|вечера|дня|ранку|вечора)${R}`, (_, h, part) => clock(partOfDay(+h, part), 0))

  // «пн-чт» — это два дня или четыре? Не гадаем
  const range = text.match(rx(`${L}(${DAY_ANY})\\s*-\\s*(${DAY_ANY})${R}`))
  if (range) fail(`Не понял «${range[0].trim()}»: это два дня или все подряд? Перечисли дни через пробел.`)

  // Дни и время по порядку: «пн чт 19:00», «пн 19:00 чт 18:00», «19:00 пн чт»
  const words = text.split(/[\s,;/+()«»"!?]+/).map(w => w.replace(/^[.-]+|[.-]+$/g, '')).filter(Boolean)
  // Фамилия Середа и подобные: первое слово — полный день недели, а другого имени в тексте нет
  const isName = (w: string) => /\p{L}/u.test(w) && !DAY_OF.has(w) && !FILLER.has(w)
  if (words.length > 1 && !expect.length && DAY_OF.has(words[0]) && words[0].length > 3
    && !words.some(isName) && words.slice(1).some(w => DAY_OF.has(w))) req.name = words.shift()!

  const seq = words.filter(w => DAY_OF.has(w) || w.startsWith('@'))
  const times = [...new Set(seq.filter(w => w.startsWith('@')))]
  const dayTime = new Map<number, string | null>()
  const put = (d: number, t: string | null) => {
    if (dayTime.get(d) && t && dayTime.get(d) !== t) fail(`Два времени в один день (${DAY_SHORT[d]}). Напиши их отдельными сообщениями.`)
    dayTime.set(d, t ?? dayTime.get(d) ?? null)
  }
  if (times.length <= 1) {
    for (const w of seq) if (DAY_OF.has(w)) put(DAY_OF.get(w)!, times[0]?.slice(1) ?? null)
  } else {
    // Если начали со времени, то оно относится к дням после него
    const order = seq[0].startsWith('@') ? [...seq].reverse() : seq
    let waiting: number[] = []
    for (const w of order) {
      if (DAY_OF.has(w)) waiting.push(DAY_OF.get(w)!)
      else {
        if (!waiting.length) fail('Не понял, какое время к какому дню. Напиши так: пн 19:00 чт 18:00.')
        waiting.forEach(d => put(d, w.slice(1)))
        waiting = []
      }
    }
    waiting.forEach(d => put(d, null))
  }

  // Остались имя и то, что не поняли
  const rest = words.filter(w => !DAY_OF.has(w) && !w.startsWith('@') && !FILLER.has(w))
  const numbers = rest.filter(w => /^\d+$/.test(w))
  let looseTime = times.length === 1 ? times[0].slice(1) : null // время без дней — ответ на вопрос «во сколько?»
  if (numbers.length === 1 && rest.length === 1) {
    const n = +numbers[0]
    if (expect.includes('count') && req.count == null && req.weeks == null) { req.count = n; numbers.pop() }
    else if (expect.includes('time') && !times.length && n < 24) { looseTime = `${pad(n)}:00`; numbers.pop() }
  }
  if (!req.name) req.name = rest.filter(w => /\p{L}/u.test(w)).join(' ')
  // Порядок дней — как в неделе с понедельника
  req.days = [...dayTime].map(([day, time]) => ({ day, time: time ?? (dayTime.size && times.length <= 1 ? looseTime : null) }))
    .sort((a, b) => (a.day || 7) - (b.day || 7))

  const signals = [req.days.length > 0, times.length > 0, req.count != null || req.weeks != null].filter(Boolean).length
  return {
    req, problem, looseTime,
    unknown: numbers.join(', '),
    // Похоже ли сообщение на просьбу поставить тренировки, а не на обычный текст
    isCommand: signals >= 2 || (req.count != null && /трен|занят|занять/.test(normText(source))),
  }
}

/** Дополнить запрос ответом на вопрос: уже понятое не меняем */
export function mergeSeries(base: SeriesRequest, answer: ReturnType<typeof parseSeries>): SeriesRequest {
  const a = answer.req
  const days = (base.days.length ? base.days : a.days)
    .map(d => ({ day: d.day, time: d.time ?? a.days.find(x => x.day === d.day)?.time ?? answer.looseTime }))
  const counted = base.count != null || base.weeks != null
  return {
    name: base.name || a.name,
    days,
    count: counted ? base.count : a.count,
    weeks: counted ? base.weeks : a.weeks,
    start: base.start ?? a.start,
    duration: base.duration ?? a.duration,
  }
}

export function missingFields(r: SeriesRequest): SeriesField[] {
  const out: SeriesField[] = []
  if (!r.name) out.push('name')
  if (!r.days.length) out.push('days')
  if (!r.days.length || r.days.some(d => !d.time)) out.push('time')
  if (r.count == null && r.weeks == null) out.push('count')
  return out
}

// ── Даты серии ───────────────────────────────────────────────

/** Все тренировки серии. problem — почему построить нельзя */
export function planSeries(r: SeriesRequest, now = new Date()): { slots: string[]; problem: string } {
  const none = (problem: string) => ({ slots: [], problem })
  const today = kyivDay(now)
  if (r.count === 0 || r.weeks === 0) return none('Нужна хотя бы одна тренировка.')
  if ((r.count ?? 0) > MAX_SERIES) return none(`За один раз можно добавить не больше ${MAX_SERIES} тренировок.`)

  const from = r.start && r.start > today ? r.start : today
  const [y, m, d] = today.split('-').map(Number)
  const limit = new Date(Date.UTC(y, m - 1 + MAX_SERIES_MONTHS, d)).toISOString().slice(0, 10)
  const tooFar = `Можно планировать не дальше чем на ${MAX_SERIES_MONTHS} месяцев вперёд.`
  if (from > limit) return none(tooFar)

  const byDay = new Map(r.days.map(x => [x.day, x.time!]))
  const slots: string[] = []
  // Недели считаем от даты начала, а если её нет — от первой подходящей тренировки
  let end = r.weeks != null && from !== today ? shiftDay(from, r.weeks * 7) : null
  const enough = () => r.weeks == null && slots.length >= r.count!
  for (let day = from; !enough() && (!end || day < end); day = shiftDay(day, 1)) {
    if (day > limit) return none(tooFar)
    const time = byDay.get(weekday(day))
    if (!time) continue
    const at = kyivToUtc(day, time)
    if (at <= now) continue
    if (r.weeks != null && !end) end = shiftDay(day, r.weeks * 7)
    slots.push(at.toISOString())
  }
  if (slots.length > MAX_SERIES) return none(`Получается ${slots.length} тренировок, а за один раз можно добавить не больше ${MAX_SERIES}.`)
  if (r.count != null && r.weeks != null && slots.length !== r.count) {
    return none(`${r.weeks} нед. по этим дням — это ${slots.length} тр., а не ${r.count}. Напиши что-то одно: количество или недели.`)
  }
  return { slots, problem: '' }
}

export const describeDays = (r: SeriesRequest) => {
  const same = new Set(r.days.map(d => d.time)).size === 1
  return same
    ? `${r.days.map(d => DAY_SHORT[d.day]).join(' ')}${r.days[0].time ? ` ${r.days[0].time}` : ''}`
    : r.days.map(d => `${DAY_SHORT[d.day]} ${d.time ?? '?'}`).join(', ')
}

// ── Поиск клиента ────────────────────────────────────────────

const nameWords = (s: string) => normText(s).split(/[^\p{L}\d'-]+/u).filter(Boolean)
// «Иванова», «Иванову», «Анну» → основа без падежного окончания
const stem = (w: string) => (w.length > 3 ? w.replace(/(?:ого|ому|ой|ою|ей|ею|ым|им|ом|ем|ам|ям|а|я|у|ю|ы|и|і|е|є|о|й|ь)$/u, '') : w)

function editDistance(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = row
  }
  return prev[b.length]
}

/** Совпадения по имени и фамилии в любом порядке; если их нет — до 3 похожих */
export function searchClients<T extends { full_name: string }>(clients: T[], query: string): { found: T[]; similar: T[] } {
  const asked = nameWords(query)
  if (!asked.length) return { found: [], similar: [] }
  // Каждое слово запроса должно найти своё слово в имени
  const match = (eq: (q: string, w: string) => boolean) => clients.filter(c => {
    const left = nameWords(c.full_name)
    return asked.every(q => { const i = left.findIndex(w => eq(q, w)); if (i < 0) return false; left.splice(i, 1); return true })
  })
  for (const eq of [
    (q: string, w: string) => q === w,
    (q: string, w: string) => (q.length === 1 ? w.startsWith(q) : q === w || (stem(q).length > 1 && stem(q) === stem(w))),
  ]) {
    const found = match(eq)
    if (found.length) return { found, similar: [] }
  }
  const similar = clients.map(c => {
    const words = nameWords(c.full_name)
    const best = asked.map(q => Math.min(...words.map(w => (w.startsWith(q) || q.startsWith(w) ? 0.3 : editDistance(q, w) / Math.max(q.length, w.length)))))
    return { c, score: Math.min(...best) + best.reduce((s, x) => s + x, 0) / 100 }
  }).filter(x => x.score <= 0.42).sort((a, b) => a.score - b.score).slice(0, 3).map(x => x.c)
  return { found: [], similar }
}
