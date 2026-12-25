// tg-bot — однофайловая сборка для редактора Supabase
// Исходники: supabase/functions/tg-bot/index.ts + tg-bot/series.ts + _shared/schedule-text.ts + _shared/telegram.ts

// supabase/functions/_shared/telegram.ts
//
// Общее для tg-bot и tg-cron: вызовы Bot API, время по Киеву,
// тексты сообщений.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0'

const TZ = 'Europe/Kyiv'

const TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? ''

const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { autoRefreshToken: false, persistSession: false } },
)

// ── Bot API ──────────────────────────────────────────────────

async function tg(method: string, body: Record<string, unknown>) {
  if (!TOKEN) {
    console.error('TELEGRAM_BOT_TOKEN не задан')
    return null
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    if (!data.ok) console.error(`tg ${method}:`, data.description)
    return data
  } catch (e) {
    console.error(`tg ${method} failed:`, e)
    return null
  }
}

/**
 * Секрет вебхука выводится из токена бота — отдельно вводить его не нужно.
 * Telegram присылает его в заголовке каждого апдейта, чужой POST его не знает.
 */
async function webhookSecret() {
  const data = new TextEncoder().encode(`tg-webhook:${TOKEN}`)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('')
}

const botConfigured = () => !!TOKEN

/** Скачать файл, присланный боту (фото отчёта). Токен не покидает этот модуль. */
async function downloadTgFile(fileId: string) {
  const f = await tg('getFile', { file_id: fileId })
  const path = f?.result?.file_path
  if (!path) return null
  const res = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${path}`)
  if (!res.ok) return null
  const ext = (path.split('.').pop() || 'jpg').toLowerCase()
  return { bytes: new Uint8Array(await res.arrayBuffer()), ext: ['jpg', 'jpeg', 'png', 'webp'].includes(ext) ? ext : 'jpg' }
}

const send = (chatId: string | number, text: string, extra: Record<string, unknown> = {}) =>
  tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...extra })

/** Имена клиентов приходят из базы — без экранирования «<» сломает HTML-разметку */
const esc = (s: unknown) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// ── Время по Киеву ───────────────────────────────────────────
// Deno в Edge Functions работает в UTC. Без явного timeZone
// время в сообщениях уезжает на 2–3 часа.

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })

const fmtDate = (d: Date) =>
  d.toLocaleDateString('ru-RU', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' })

/** Текущий час по Киеву, 0–23 */
function kyivHour(now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(now)) % 24
}

/** Границы суток по Киеву в UTC. offsetDays: 0 — сегодня, 1 — завтра */
function kyivDayRange(offsetDays = 0, now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(now).map(x => [x.type, x.value]),
  )
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second)
  const offsetMs = asUtc - Math.floor(now.getTime() / 1000) * 1000 // сдвиг Киева от UTC
  const startUtc = Date.UTC(+p.year, +p.month - 1, +p.day + offsetDays) - offsetMs
  return { start: new Date(startUtc), end: new Date(startUtc + 24 * 3600 * 1000) }
}

// ── Тексты ───────────────────────────────────────────────────

const RESPONSE_ICON: Record<string, string> = {
  confirmed: '✅',
  reschedule: '🔁',
  cancelled: '❌',
}

/** Список тренировок тренера на день с отметками ответов клиентов */
async function buildDayDigest(trainerId: string, offsetDays = 0) {
  const { start, end } = kyivDayRange(offsetDays)

  const { data: sessions } = await admin
    .from('schedule')
    .select('id, scheduled_at, duration_minutes, client_response, clients(full_name, telegram_chat_id, client_type, status)')
    .eq('trainer_id', trainerId)
    .eq('status', 'planned')
    .gte('scheduled_at', start.toISOString())
    .lt('scheduled_at', end.toISOString())
    .order('scheduled_at')
    .then((r: any) => ({ data: (r.data ?? []).filter((s: any) => s.clients?.status === 'active') }))
  // Клиенты на паузе и завершившие в сводку не попадают

  const title = offsetDays === 0 ? 'Сегодня' : 'Завтра'
  const day = fmtDate(new Date(start.getTime() + 12 * 3600 * 1000))

  if (!sessions?.length) {
    return { count: 0, text: `📅 <b>${title}</b>, ${day}\n\nТренировок нет` }
  }

  let text = `📅 <b>${title}</b>, ${day} · ${sessions.length} тр.\n\n`
  let waiting = 0
  for (const s of sessions as any[]) {
    const linked = !!s.clients?.telegram_chat_id
    const icon = s.client_response
      ? RESPONSE_ICON[s.client_response]
      : linked ? '⏳' : '🔕'
    if (!s.client_response) waiting++
    const online = s.clients?.client_type === 'online_training' ? ' 💻' : ''
    text += `${icon} <b>${fmtTime(s.scheduled_at)}</b> — ${esc(s.clients?.full_name)}${online} (${s.duration_minutes} мин)\n`
  }
  text += `\n✅ подтвердил · ⏳ ждём ответа · 🔁 просит перенос · ❌ отменил · 🔕 нет в боте · 💻 онлайн`
  return { count: sessions.length, waiting, text }
}

// Пороги «требует внимания» — те же, что в CRM: src/lib/attention.js
const LOW_BALANCE_LIMIT = 2
const COACHING_DAYS_LIMIT = 5

/**
 * Онлайн-ведение, которое закончилось или заканчивается в ближайшие 5 дней.
 * Для утренней сводки тренеру.
 */
async function coachingAlerts(trainerId: string) {
  const { data: clients } = await admin
    .from('clients')
    .select('id, full_name')
    .eq('trainer_id', trainerId)
    .eq('client_type', 'online_coaching')
    .eq('status', 'active')
    .eq('free_of_charge', false)
  if (!clients?.length) return ''

  const { data: pays } = await admin
    .from('payments')
    .select('client_id, period_end')
    .in('client_id', clients.map((c: any) => c.id))
    .eq('status', 'paid')
    .not('period_end', 'is', null)

  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ })
  const lines: string[] = []
  for (const c of clients) {
    const until = (pays ?? []).filter((p: any) => p.client_id === c.id).map((p: any) => p.period_end).sort().pop()
    const days = until ? Math.round((Date.parse(until) - Date.parse(today)) / 86400000) : null
    if (days != null && days > COACHING_DAYS_LIMIT) continue
    const [y, m, d] = (until ?? '').split('-')
    const label = days == null ? 'не оплачено'
      : days < 0 ? `закончилось ${d}.${m}`
      : days === 0 ? 'сегодня последний день'
      : `до ${d}.${m} (${days} дн.)`
    lines.push(`• ${esc(c.full_name)} — ${label}`)
  }
  return lines.length ? `💻 <b>Онлайн-ведение заканчивается</b>\n${lines.join('\n')}` : ''
}

function reminderKeyboard(scheduleId: string) {
  return {
    inline_keyboard: [[
      { text: '✅ Буду', callback_data: `r:${scheduleId}:confirmed` },
      { text: '🔁 Перенести', callback_data: `r:${scheduleId}:reschedule` },
      { text: '❌ Отменить', callback_data: `r:${scheduleId}:cancelled` },
    ]],
  }
}

// ── Отчёты клиентов (миграция 11) ────────────────────────────

const CRM_URL = (Deno.env.get('CRM_PUBLIC_URL') ?? 'https://voronovskiy-lab-crm.vercel.app').replace(/\/+$/, '')

const REPORT_KIND: Record<string, { label: string; emoji: string }> = {
  nutrition: { label: 'отчёт по питанию', emoji: '🍽' },
  workout: { label: 'отчёт по тренировке', emoji: '🏋️' },
}

const fmtDay = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('ru-RU', { timeZone: TZ, day: 'numeric', month: 'long' })
}

/** Сколько дней и упражнений в тексте отчёта о тренировке (для подписи) */
function workoutStats(text: string) {
  const lines = String(text ?? '').split(/\n/)
  const days = lines.filter(l => /день\s*\d/i.test(l)).length
  const exercises = lines.filter(l => /📌/.test(l)).length
  return { days, exercises }
}

/**
 * Уведомить тренера о новом отчёте. Отметка trainer_notified_at ставится
 * до отправки — повторный вызов (бот + плановый запуск) не продублирует.
 * renotifyAfterMin: для фото, дописанных к уже известному отчёту, —
 * напомнить не чаще раза в N минут.
 */
async function notifyTrainerReport(reportId: string, opts: { renotifyAfterMin?: number } = {}) {
  let q = admin.from('client_reports').update({ trainer_notified_at: new Date().toISOString() }).eq('id', reportId)
  q = opts.renotifyAfterMin
    ? q.or(`trainer_notified_at.is.null,trainer_notified_at.lt.${new Date(Date.now() - opts.renotifyAfterMin * 60000).toISOString()}`)
    : q.is('trainer_notified_at', null)
  const { data } = await q.select('id, kind, photos, text, report_date, trainer_id, client_id, clients(full_name, status)') as { data: any[] | null }
  const r = data?.[0]
  if (!r || r.clients?.status !== 'active') return false

  const { data: t } = await admin.from('profiles').select('telegram_chat_id, notify_telegram').eq('id', r.trainer_id).single()
  if (!t?.telegram_chat_id || t.notify_telegram === false) return false

  const k = REPORT_KIND[r.kind] ?? REPORT_KIND.workout
  let detail = ''
  if (r.kind === 'nutrition') detail = `${r.photos?.length ?? 0} фото`
  else {
    const s = workoutStats(r.text)
    detail = [s.days > 1 ? `${s.days} дн.` : '', s.exercises ? `${s.exercises} упражн.` : ''].filter(Boolean).join(', ')
  }
  const res = await send(t.telegram_chat_id,
    `${k.emoji} <b>${esc(r.clients?.full_name)}</b> — ${k.label} за ${fmtDay(r.report_date)}` +
    (detail ? ` (${detail})` : '') + `\n${CRM_URL}/clients/${r.client_id}?tab=reports`,
    { disable_web_page_preview: true })
  return !!res?.ok
}

/** Комментарий тренера — клиенту в бот */
async function deliverReportComment(reportId: string) {
  const { data } = await admin.from('client_reports')
    .update({ comment_sent_at: new Date().toISOString() })
    .eq('id', reportId).is('comment_sent_at', null).not('comment_at', 'is', null)
    .select('kind, report_date, trainer_comment, clients(telegram_chat_id)') as { data: any[] | null }
  const r = data?.[0]
  const chat = r?.clients?.telegram_chat_id
  if (!r || !chat || !r.trainer_comment) return false
  const k = REPORT_KIND[r.kind] ?? REPORT_KIND.workout
  const res = await send(chat,
    `💬 <b>Тренер ответил</b> на ${k.label} за ${fmtDay(r.report_date)}:\n\n${esc(r.trainer_comment)}`)
  if (res?.error_code === 403) await admin.from('clients').update({ telegram_chat_id: null }).eq('telegram_chat_id', chat)
  return !!res?.ok
}

// ── Чат тренера с клиентом (миграция 16) ─────────────────────

/** Ссылка на чат в CRM. По ней же бот узнаёт клиента, когда тренер отвечает на уведомление */
const chatLink = (clientId: string) => `${CRM_URL}/clients/${clientId}?tab=chat`

/**
 * Сообщить собеседнику в Telegram о непрочитанных сообщениях чата.
 * Несколько сообщений подряд приходят одним уведомлением. Отметка notified_at
 * ставится до отправки — параллельный запуск не продублирует.
 * minAgeSec: дать время прочитать в открытом чате и не дёргать зря.
 */
async function deliverChat(opts: { minAgeSec?: number; clientId?: string } = {}) {
  let q = admin.from('chat_messages').select('id, client_id, sender, body, photos')
    .is('notified_at', null).is('read_at', null)
    .gte('created_at', new Date(Date.now() - 3 * 86400_000).toISOString())
    .lte('created_at', new Date(Date.now() - (opts.minAgeSec ?? 0) * 1000).toISOString())
  if (opts.clientId) q = q.eq('client_id', opts.clientId)
  const { data: fresh, error } = await q.order('created_at').limit(200) as { data: any[] | null; error: any }
  if (error) { console.error('chat:', error.message); return 0 }

  const groups = new Map<string, any[]>()
  for (const m of fresh ?? []) {
    const key = `${m.client_id}:${m.sender}`
    groups.set(key, [...(groups.get(key) ?? []), m])
  }

  let sent = 0
  for (const group of groups.values()) {
    const { data: claimed } = await admin.from('chat_messages')
      .update({ notified_at: new Date().toISOString() })
      .in('id', group.map(m => m.id)).is('notified_at', null).is('read_at', null)
      .select('id') as { data: any[] | null }
    const ids = (claimed ?? []).map(r => r.id)
    const msgs = group.filter(m => ids.includes(m.id))
    if (!msgs.length) continue

    const { data: c } = await admin.from('clients')
      .select('id, full_name, trainer_id, telegram_chat_id, profile_id').eq('id', msgs[0].client_id).single()
    if (!c) continue
    const toTrainer = msgs[0].sender === 'client'
    let chat = c.telegram_chat_id
    if (toTrainer) {
      const { data: t } = await admin.from('profiles').select('telegram_chat_id, notify_telegram').eq('id', c.trainer_id).single()
      chat = t?.notify_telegram === false ? null : t?.telegram_chat_id
    }
    if (!chat) continue

    const text = msgs.map(m => m.body).filter(Boolean).join('\n\n')
    const photos = msgs.reduce((n, m) => n + (m.photos?.length ?? 0), 0)
    const body = [text.length > 3000 ? `${text.slice(0, 3000)}…` : text, photos ? `📷 Фото: ${photos}` : ''].filter(Boolean).join('\n')
    const res = await send(chat, toTrainer
      ? `💬 <b>${esc(c.full_name)}</b>:\n${esc(body)}\n\n${chatLink(c.id)}`
      : `💬 <b>Тренер</b>:\n${esc(body)}\n\nОтветить можно прямо здесь${c.profile_id ? ` или в кабинете: ${CRM_URL}/my-chat` : ''}`,
      { disable_web_page_preview: true })
    if (res?.ok) sent++
    else if (!res || res.error_code === 429 || res.error_code >= 500) {
      // Telegram временно недоступен — следующий плановый запуск повторит
      await admin.from('chat_messages').update({ notified_at: null }).in('id', ids)
    } else if (res.error_code === 403 && !toTrainer) {
      await admin.from('clients').update({ telegram_chat_id: null }).eq('telegram_chat_id', chat)
    }
  }
  return sent
}

// ════════════════════════════════════════════════════════════

// supabase/functions/_shared/schedule-text.ts
//
// «Иванов 8 тренировок пн чт 19:00 с 4 января» → клиент, дни, время, даты.
// Чистая логика без базы и Telegram, тесты — src/lib/scheduleText.test.js.
// Правило: чего нет в тексте, того не додумываем, а спрашиваем.

const SERIES_TZ = 'Europe/Kyiv'
const MAX_SERIES = 60
const MAX_SERIES_MONTHS = 12
const DEFAULT_SERIES_DURATION = 60

type SeriesRequest = {
  name: string
  days: { day: number; time: string | null }[] // day: 0 — воскресенье, как getDay()
  count: number | null
  weeks: number | null
  start: string | null // YYYY-MM-DD по Киеву
  duration: number | null
}
type SeriesField = 'name' | 'days' | 'time' | 'count'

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

const normText = (s: unknown) => String(s ?? '').toLowerCase()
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
function kyivToUtc(ymd: string, time: string) {
  const want = Date.parse(`${ymd}T${time}:00Z`)
  let t = want
  for (let i = 0; i < 2; i++) {
    const p = kyivParts(new Date(t))
    t += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute)
  }
  return new Date(t)
}

function slotLabel(iso: string) {
  const p = kyivParts(new Date(iso))
  return `${DAY_SHORT[weekday(`${p.year}-${p.month}-${p.day}`)]} ${p.day}.${p.month} ${pad(+p.hour % 24)}:${p.minute}`
}

// ── Разбор ───────────────────────────────────────────────────

/**
 * expect — что бот спросил последним: тогда голое число или слово — это ответ на вопрос.
 * problem — текст понят, но выполнить нельзя; показываем тренеру как есть.
 */
function parseSeries(source: string, now = new Date(), expect: SeriesField[] = []) {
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
function mergeSeries(base: SeriesRequest, answer: ReturnType<typeof parseSeries>): SeriesRequest {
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

function missingFields(r: SeriesRequest): SeriesField[] {
  const out: SeriesField[] = []
  if (!r.name) out.push('name')
  if (!r.days.length) out.push('days')
  if (!r.days.length || r.days.some(d => !d.time)) out.push('time')
  if (r.count == null && r.weeks == null) out.push('count')
  return out
}

// ── Даты серии ───────────────────────────────────────────────

/** Все тренировки серии. problem — почему построить нельзя */
function planSeries(r: SeriesRequest, now = new Date()): { slots: string[]; problem: string } {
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

const describeDays = (r: SeriesRequest) => {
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
function searchClients<T extends { full_name: string }>(clients: T[], query: string): { found: T[]; similar: T[] } {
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

// ════════════════════════════════════════════════════════════

// supabase/functions/tg-bot/series.ts
//
// Расписание через бота: «Иванов 8 тренировок пн чт 19:00 с 4 января».
// Сообщение → черновик в bot_drafts → кнопки → apply_schedule_draft() в базе.
// До нажатия кнопки в расписание ничего не пишется (миграция 19).


const SERIES_HELP =
  'Чтобы поставить тренировки, напиши клиента, дни, время и количество:\n' +
  '<code>Иванов 8 тренировок пн чт 19:00 с 4 января</code>\n' +
  '<code>Петрова 2 недели вт 18:00 пт 10:30</code>\n' +
  '<code>Анна 4 тренировки ср 9:00 по 90 мин</code>\n' +
  'Можно надиктовать через микрофон на клавиатуре телефона. Сначала покажу даты и пересечения, добавлю после твоего «да».'

type SeriesDraft = {
  step: 'ask' | 'pick' | 'pause' | 'confirm'
  req: SeriesRequest
  missing?: SeriesField[]
  candidates?: { id: string; name: string }[]
  client_id?: string
  client_name?: string
  duration?: number
  slots?: string[]
  conflicts?: string[]
}
type SeriesView = { draft: SeriesDraft | null; text: string; buttons?: (id: string) => any[][] }

const ASK_TTL_MS = 3600_000 // на уточняющий вопрос ждём ответ час, потом сообщение — снова обычное
const QUESTION: Record<SeriesField, string> = {
  name: 'Кого записать?',
  days: 'По каким дням недели?',
  time: 'Во сколько?',
  count: 'Сколько тренировок или на сколько недель?',
}

const pluralSessions = (n: number) => {
  const a = n % 100, b = n % 10
  return a > 10 && a < 20 ? 'тренировок' : b === 1 ? 'тренировка' : b > 1 && b < 5 ? 'тренировки' : 'тренировок'
}
const refusal = (text: string): SeriesView => ({ draft: null, text })

// ── Что показать тренеру ─────────────────────────────────────

/** Следующий шаг: вопрос, выбор клиента, отказ или готовый черновик */
async function nextStep(trainerId: string, req: SeriesRequest, picked?: { id: string; pauseOk?: boolean }): Promise<SeriesView> {
  const missing = missingFields(req)
  if (missing.length) {
    const known = [esc(req.name), req.days.length ? describeDays(req) : '',
      req.count != null ? `${req.count} ${pluralSessions(req.count)}` : req.weeks != null ? `${req.weeks} нед.` : ''].filter(Boolean)
    // Один вопрос за раз: про время без дней не спрашиваем отдельно
    const ask = missing.includes('days') && missing.includes('time') ? 'По каким дням и во сколько?' : QUESTION[missing[0]]
    return {
      draft: { step: 'ask', req, missing },
      text: `${known.length ? `Понял: ${known.join(', ')}.\n` : ''}${ask}`,
      buttons: id => [[{ text: 'Отмена', callback_data: `d:${id}:no` }]],
    }
  }

  // Даты проверяем до поиска клиента: незачем выбирать человека для невозможной серии
  const plan = planSeries(req)
  if (plan.problem) return refusal(plan.problem)

  const { data: clients, error } = await admin.from('clients')
    .select('id, full_name, status, client_type')
    .eq('trainer_id', trainerId).neq('status', 'self').order('full_name') as { data: any[] | null; error: any }
  if (error || !clients) throw new Error(`clients: ${error?.message}`)

  let client = picked && clients.find(c => c.id === picked.id)
  if (picked && !client) return refusal('Этого клиента больше нет в списке.')
  if (!client) {
    const { found, similar } = searchClients(clients, req.name)
    // Завершившие и ведение не мешают найти того, кому тренировки ставят
    const fit = found.filter(c => c.status !== 'finished' && c.client_type !== 'online_coaching')
    const options = fit.length ? fit : found
    if (options.length === 1) client = options[0]
    else {
      const list = (options.length ? options : similar).slice(0, 8)
      const candidates = list.map(c => ({ id: c.id, name: c.full_name }))
      const head = options.length ? `«${esc(req.name)}» — таких клиентов несколько. Кого записать?`
        : `Не нашёл клиента «${esc(req.name)}».${list.length ? ' Может быть, это он?' : ''}`
      return {
        draft: { step: 'pick', req: { ...req, name: '' }, missing: ['name'], candidates },
        text: `${head}${options.length > list.length ? `\nПоказал первых ${list.length}.` : ''}${options.length && options.length <= list.length ? '' : '\nМожно написать имя и фамилию ещё раз.'}`,
        buttons: id => [...candidates.map((c, i) => [{ text: c.name.slice(0, 60), callback_data: `d:${id}:c${i}` }]),
          [{ text: 'Отмена', callback_data: `d:${id}:no` }]],
      }
    }
  }

  const name = esc(client.full_name)
  if (client.status === 'finished') return refusal(`${name} — в статусе «Завершил». Сначала верни клиента в активные: ${CRM_URL}/clients/${client.id}`)
  if (client.client_type === 'online_coaching') return refusal(`${name} на онлайн-ведении: у ведения нет тренировок в расписании.`)
  if (client.status === 'pause' && !picked?.pauseOk) {
    return {
      draft: { step: 'pause', req, client_id: client.id, client_name: client.full_name },
      text: `${name} сейчас на паузе. Напоминания о тренировках на паузе не приходят. Всё равно поставить?`,
      buttons: id => [[{ text: 'Да, показать даты', callback_data: `d:${id}:go` }, { text: 'Отмена', callback_data: `d:${id}:no` }]],
    }
  }
  return preview(trainerId, req, client, plan.slots)
}

async function preview(trainerId: string, req: SeriesRequest, client: any, slots: string[]): Promise<SeriesView> {
  const duration = req.duration ?? DEFAULT_SERIES_DURATION
  const [busy, balance, planned] = await Promise.all([
    admin.rpc('schedule_conflicts', { p_trainer: trainerId, p_slots: slots, p_duration: duration }),
    admin.from('client_session_balance').select('sessions_remaining, sessions_unpaid, free_of_charge')
      .eq('client_id', client.id).eq('trainer_id', trainerId).maybeSingle(),
    admin.from('schedule').select('id', { count: 'exact', head: true })
      .eq('client_id', client.id).eq('trainer_id', trainerId).eq('status', 'planned').gt('scheduled_at', new Date().toISOString()),
  ]) as any[]
  // Не показать пересечения из-за сбоя хуже, чем не показать черновик
  const failed = [busy, balance, planned].find(r => r.error)
  if (failed) throw new Error(`preview: ${failed.error.message}`)

  const clashes = (busy.data ?? []) as any[]
  const conflicts = clashes.map(c => new Date(c.slot).toISOString())
  const free = slots.length - conflicts.length

  const lines = clashes.slice(0, 15).map(c => `${slotLabel(c.slot)}, ${esc(c.full_name ?? 'тренировка')}` +
    (Date.parse(c.busy_at) === Date.parse(c.slot) ? '' : ` (${slotLabel(c.busy_at).slice(-5)})`))
  if (clashes.length > 15) lines.push(`… и ещё ${clashes.length - 15}`)

  const b = balance.data
  const left = Number(b?.sessions_remaining ?? 0)
  const ahead = planned.count ?? 0
  const lack = ahead + slots.length - left
  const money = b?.free_of_charge ? 'Клиент занимается без оплаты.'
    : `Остаток по оплате: ${left}${b?.sessions_unpaid > 0 ? `, долг ${b.sessions_unpaid} тр.` : ''}.` +
      `${ahead ? ` Уже запланировано: ${ahead}.` : ''}${lack > 0 ? ` Не хватает ${lack}.` : ''}`

  return {
    draft: { step: 'confirm', req, client_id: client.id, client_name: client.full_name, duration, slots, conflicts },
    text: [
      `<b>${esc(client.full_name)}</b>, ${slots.length} ${pluralSessions(slots.length)} по ${duration} мин${client.status === 'pause' ? ' (на паузе)' : ''}`,
      slots.map(slotLabel).join('\n'), '',
      lines.length ? `⚠️ ${lines.length > 1 ? 'Пересечения' : 'Пересечение'}:${lines.length > 1 ? '\n' : ' '}${lines.join('\n')}\n` : '',
      money,
    ].filter((x, i) => x || i === 2).join('\n'),
    buttons: id => [
      [{ text: conflicts.length ? `Добавить всё (${slots.length})` : 'Добавить всё', callback_data: `d:${id}:all` }],
      ...(conflicts.length && free ? [[{ text: `Без пересечений (${free})`, callback_data: `d:${id}:free` }]] : []),
      [{ text: 'Отмена', callback_data: `d:${id}:no` }],
    ],
  }
}

// ── Сообщение тренера ────────────────────────────────────────

/** true — сообщение было про расписание, ответ уже отправлен */
async function handleSeriesText(chatId: string, trainerId: string, msg: any): Promise<boolean> {
  const text = String(msg.text ?? '').trim()
  if (!text || text.startsWith('/')) return false

  // Telegram прислал то же сообщение ещё раз — на него уже ответили
  const { data: seen } = await admin.from('bot_drafts').select('id')
    .eq('chat_id', chatId).eq('message_id', msg.message_id).maybeSingle()
  if (seen) return true

  // Открытый вопрос бота в этом чате
  const { data: open } = await admin.from('bot_drafts').select('id, payload')
    .eq('chat_id', chatId).eq('trainer_id', trainerId).eq('kind', 'series').eq('status', 'draft')
    .in('payload->>step', ['ask', 'pick']).gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false }).limit(1) as { data: any[] | null }
  const pending = open?.[0] as { id: string; payload: SeriesDraft } | undefined

  if (pending && /^(?:отмена|отмени|скасувати|скасуй|не надо|не треба)[.!]?$/.test(normText(text))) {
    await admin.from('bot_drafts').update({ status: 'cancelled' }).eq('id', pending.id).eq('status', 'draft')
    await send(chatId, 'Отменил, в расписании ничего не изменилось.')
    return true
  }

  const fresh = parseSeries(text)
  // Полная новая команда важнее старого вопроса
  const isNew = fresh.isCommand && (!pending || (fresh.req.name !== '' && fresh.req.days.length > 0))
  if (!isNew && !pending) return false

  const parsed = isNew ? fresh : parseSeries(text, new Date(), pending!.payload.missing)
  let req = parsed.req
  if (!isNew) {
    const base = pending!.payload.req
    const merged = mergeSeries(base, parsed)
    const learned = missingFields(merged).join() !== missingFields(base).join()
    if (!learned && !parsed.problem) {
      await send(chatId, `Не понял ответ. ${QUESTION[missingFields(base)[0]]}\nИли напиши «отмена».`)
      return true
    }
    req = merged
  }

  const problem = parsed.problem || (parsed.unknown ? `Не понял «${esc(parsed.unknown)}». Напиши, что это: количество тренировок, время или дата?` : '')
  // Непонятное число при недостающих данных — не отдельная ошибка: сначала спросим то, чего не хватает
  const view = problem && !(parsed.unknown && !parsed.problem && missingFields(req).length)
    ? refusal(problem) : await nextStep(trainerId, req)
  if (!view.draft) { await send(chatId, view.text, { disable_web_page_preview: true }); return true }

  const ttl = view.draft.step === 'ask' || view.draft.step === 'pick' ? ASK_TTL_MS : 86400_000
  const { data: row, error } = await admin.from('bot_drafts').insert({
    trainer_id: trainerId, chat_id: chatId, message_id: msg.message_id, kind: 'series',
    payload: view.draft, expires_at: new Date(Date.now() + ttl).toISOString(),
  }).select('id').single()
  if (error?.code === '23505') return true // повторная доставка того же сообщения
  if (error || !row) throw new Error(`bot_drafts: ${error?.message}`)

  if (pending) await admin.from('bot_drafts').update({ status: 'cancelled' }).eq('id', pending.id).eq('status', 'draft')
  // Старые черновики не храним
  await admin.from('bot_drafts').delete().eq('trainer_id', trainerId).lt('created_at', new Date(Date.now() - 7 * 86400_000).toISOString())

  await send(chatId, view.text, { reply_markup: { inline_keyboard: view.buttons!(row.id) } })
  return true
}

// ── Кнопки под черновиком: d:<id>:<действие> ─────────────────

async function handleSeriesButton(cb: any, trainerId: string | null, draftId: string, action: string) {
  const chatId = String(cb.message?.chat?.id ?? '')
  const answer = (text?: string) => tg('answerCallbackQuery', { callback_query_id: cb.id, ...(text ? { text } : {}) })
  const edit = (text: string, keyboard: any[][] = []) => tg('editMessageText', {
    chat_id: chatId, message_id: cb.message.message_id, text, parse_mode: 'HTML',
    disable_web_page_preview: true, reply_markup: { inline_keyboard: keyboard },
  })

  if (!trainerId || !/^[0-9a-f-]{36}$/.test(draftId)) return answer('Черновик не найден')
  // Черновик виден только своему тренеру и только в том чате, где создан
  const { data: row } = await admin.from('bot_drafts').select('id, payload, status, expires_at')
    .eq('id', draftId).eq('trainer_id', trainerId).eq('chat_id', chatId).eq('kind', 'series').maybeSingle() as { data: any }
  if (!row) return answer('Черновик не найден')
  if (row.status === 'applied') return answer('Уже добавлено')
  if (row.status !== 'draft' || Date.parse(row.expires_at) < Date.now()) {
    await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: cb.message.message_id })
    return answer('Черновик уже не актуален, напиши команду ещё раз')
  }
  const draft = row.payload as SeriesDraft

  /** Показать следующий шаг в этом же сообщении */
  const show = async (view: SeriesView, note = '') => {
    const { data: saved, error } = await admin.from('bot_drafts')
      .update(view.draft ? { payload: view.draft, expires_at: new Date(Date.now() + 86400_000).toISOString() } : { status: 'cancelled' })
      .eq('id', row.id).eq('status', 'draft').select('id')
    if (error) throw new Error(`bot_drafts: ${error.message}`)
    if (!saved?.length) return answer('Черновик уже не актуален')
    await answer()
    return edit(note + view.text, view.draft ? view.buttons!(row.id) : [])
  }

  if (action === 'no') {
    await admin.from('bot_drafts').update({ status: 'cancelled' }).eq('id', row.id).eq('status', 'draft')
    await answer()
    return edit('Отменил, в расписании ничего не изменилось.')
  }

  const pick = action.match(/^c(\d)$/)
  if (pick && draft.step === 'pick') {
    const c = draft.candidates?.[+pick[1]]
    if (!c) return answer('Клиент не найден')
    return show(await nextStep(trainerId, { ...draft.req, name: c.name }, { id: c.id }))
  }
  if (action === 'go' && draft.step === 'pause') {
    return show(await nextStep(trainerId, draft.req, { id: draft.client_id!, pauseOk: true }))
  }
  if ((action !== 'all' && action !== 'free') || draft.step !== 'confirm') return answer()

  const { data: res, error } = await admin.rpc('apply_schedule_draft',
    { p_draft: row.id, p_trainer: trainerId, p_skip: action === 'free' }) as { data: any; error: any }
  if (error) {
    console.error('apply_schedule_draft:', error.message)
    return answer('Не получилось добавить, попробуй ещё раз')
  }
  if (res.result === 'applied') {
    await answer('Готово')
    return edit(`✅ Добавлено ${res.added} ${pluralSessions(res.added)}: <b>${esc(draft.client_name)}</b>\n` +
      `${CRM_URL}/clients/${draft.client_id}?tab=schedule`)
  }
  if (res.result === 'already') return answer('Уже добавлено')
  if (res.result === 'gone') return answer('Черновик уже не актуален, напиши команду ещё раз')
  // Расписание, время или клиент изменились с момента показа — показываем заново, ничего не добавив
  const note = res.result === 'conflicts' ? '🔄 В расписании появились новые пересечения. Пока ничего не добавил, проверь ещё раз.\n\n'
    : res.result === 'past' ? '🔄 Первая тренировка уже прошла, пересчитал даты. Пока ничего не добавил.\n\n' : ''
  return show(await nextStep(trainerId, draft.req, { id: draft.client_id!, pauseOk: true }), note)
}

// ════════════════════════════════════════════════════════════

// supabase/functions/tg-bot/index.ts
//
// Webhook Telegram-бота. Сюда Telegram шлёт все сообщения и нажатия кнопок.
//
//   /start c_<код>  — клиент привязывает чат к своей карточке
//   /start t_<код>  — тренер привязывает чат к профилю
//   /today, /tomorrow — тренеру: тренировки с отметками подтверждений
//   /next           — клиенту: ближайшая тренировка
//   кнопки «Буду / Перенести / Отменить» под напоминанием
//   онлайн-ведение: фото → отчёт по питанию за сегодня, текст тренировки
//     (📌 упражнения, «вес х повторы») → отчёт по тренировке; оба видны в CRM
//   любое другое сообщение клиента — в чат CRM и тренеру
//   тренер отвечает («Ответить») на сообщение клиента — ответ уходит в чат и клиенту
//   тренер пишет «Иванов 8 тренировок пн чт 19:00» — черновик серии с кнопками (series.ts)
//
// Деплой без проверки JWT — Telegram его не передаёт, вместо этого
// проверяется секрет вебхука (выводится из токена бота, см. _shared):
//   supabase functions deploy tg-bot --no-verify-jwt


const RESPONSE_TEXT: Record<string, { client: string; trainer: string }> = {
  confirmed: { client: '✅ Отлично, жду тебя!', trainer: '✅ подтвердил(а)' },
  reschedule: {
    client: '🔁 Хорошо. Напиши сюда, когда тебе удобно — я передам тренеру.',
    trainer: '🔁 просит перенести',
  },
  cancelled: { client: '❌ Понял, тренировка отменена. Тренер в курсе.', trainer: '❌ отменил(а)' },
}

// ── Кто пишет ────────────────────────────────────────────────

async function findTrainer(chatId: string) {
  const { data } = await admin
    .from('profiles')
    .select('id, full_name')
    .eq('telegram_chat_id', chatId)
    .eq('role', 'trainer')
    .maybeSingle()
  return data
}

async function findClient(chatId: string) {
  // Один человек теоретически может быть клиентом двух тренеров — берём последнюю привязку
  const { data } = await admin
    .from('clients')
    .select('id, full_name, trainer_id, client_type')
    .eq('telegram_chat_id', chatId)
    .order('updated_at', { ascending: false })
    .limit(1)
  return data?.[0] ?? null
}

async function trainerChat(trainerId: string) {
  const { data } = await admin
    .from('profiles')
    .select('telegram_chat_id, notify_telegram')
    .eq('id', trainerId)
    .single()
  return data?.notify_telegram === false ? null : data?.telegram_chat_id ?? null
}

// ── /start <код> ─────────────────────────────────────────────

async function handleStart(chatId: string, payload: string) {
  if (payload.startsWith('c_')) {
    const { data: client } = await admin
      .from('clients')
      .update({ telegram_chat_id: chatId })
      .eq('tg_link_code', payload.slice(2))
      .select('full_name, trainer_id, client_type')
      .maybeSingle()

    if (!client) return send(chatId, 'Ссылка недействительна. Попроси у тренера новую.')

    if (client.client_type === 'online_coaching') {
      await send(chatId,
        `👋 Привет, ${esc(client.full_name)}!\n\n` +
        `Сюда можно присылать отчёты — они сразу попадут тренеру:\n` +
        `🍽 фото питания (FatSecret или тарелка)\n` +
        `🏋️ тренировку текстом, как обычно: 📌упражнение, «вес х повторы»\n\n` +
        `Любое другое сообщение тоже уйдёт тренеру.`)
    } else {
      await send(chatId,
        `👋 Привет, ${esc(client.full_name)}!\n\n` +
        `Теперь я буду напоминать о тренировках за 2 часа — просто нажми кнопку, ` +
        `придёшь или нет.\n\n/next — ближайшая тренировка\nМожешь писать сюда — сообщения уйдут тренеру.`)
    }

    const tChat = await trainerChat(client.trainer_id)
    if (tChat) await send(tChat, `🔗 ${esc(client.full_name)} подключился к боту`)
    return
  }

  if (payload.startsWith('t_')) {
    const { data: link } = await admin
      .from('tg_trainer_links')
      .select('trainer_id')
      .eq('code', payload.slice(2))
      .maybeSingle()

    const { data: trainer } = link
      ? await admin
          .from('profiles')
          .update({ telegram_chat_id: chatId })
          .eq('id', link.trainer_id)
          .eq('role', 'trainer')
          .select('full_name')
          .maybeSingle()
      : { data: null }

    if (!trainer) return send(chatId, 'Ссылка недействительна. Открой её заново из настроек CRM.')

    return send(chatId,
      `✅ Готово, ${esc(trainer.full_name)}! Чат привязан к CRM.\n\n` +
      `Каждое утро в ${Deno.env.get('TG_MORNING_HOUR') ?? 8}:00 пришлю план на день.\n` +
      `/today — тренировки сегодня\n/tomorrow — завтра\n/help — как поставить тренировки прямо отсюда`)
  }

  return send(chatId, '👋 Это бот тренера. Чтобы подключиться, открой ссылку, которую прислал тренер.')
}

// ── Кнопки под напоминанием ──────────────────────────────────

async function handleCallback(cb: any) {
  const chatId = String(cb.message?.chat?.id ?? '')
  const [kind, scheduleId, response] = String(cb.data ?? '').split(':')

  if (kind === 'd') {
    const trainer = await findTrainer(chatId)
    return handleSeriesButton(cb, trainer?.id ?? null, scheduleId, response ?? '')
  }

  if (kind !== 'r' || !RESPONSE_TEXT[response]) {
    return tg('answerCallbackQuery', { callback_query_id: cb.id })
  }

  const { data: s } = await admin
    .from('schedule')
    .select('id, scheduled_at, status, trainer_id, clients(full_name, telegram_chat_id)')
    .eq('id', scheduleId)
    .maybeSingle() as { data: any }

  // Нажать кнопку может только тот клиент, которому она пришла
  if (!s || String(s.clients?.telegram_chat_id) !== chatId) {
    return tg('answerCallbackQuery', { callback_query_id: cb.id, text: 'Тренировка не найдена' })
  }
  if (s.status !== 'planned') {
    await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: cb.message.message_id })
    return tg('answerCallbackQuery', { callback_query_id: cb.id, text: 'Эта тренировка уже не актуальна' })
  }

  await admin
    .from('schedule')
    .update({ client_response: response, client_responded_at: new Date().toISOString() })
    .eq('id', scheduleId)

  await tg('answerCallbackQuery', { callback_query_id: cb.id })

  // Убираем кнопки и дописываем ответ в само напоминание
  await tg('editMessageText', {
    chat_id: chatId,
    message_id: cb.message.message_id,
    text: `${cb.message.text}\n\n${RESPONSE_TEXT[response].client}`,
  })

  const tChat = await trainerChat(s.trainer_id)
  if (tChat) {
    await send(tChat,
      `${esc(s.clients?.full_name)} ${RESPONSE_TEXT[response].trainer} тренировку ` +
      `<b>${fmtTime(s.scheduled_at)}</b>, ${fmtDate(new Date(s.scheduled_at))}`)
  }
}

// ── Отчёты клиентов на онлайн-ведении ─────────────────────────

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

// Похоже ли на отчёт о тренировке: строки «вес х повторы» / «вес на повторы»
function looksLikeWorkout(text: string) {
  const setLine = /^(?:(?:отказ|около\s*отказа?)\s*)?(?:[хxХX×]\s*)?\d+(?:[.,]\d+)?\s*(?:кг\s*)?(?:[хxХX×]|на)\s*,?\s*\d/i
  const n = text.split(/\n/).filter(l => setLine.test(l.replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').trim())).length
  return (/📌/.test(text) && n >= 1) || n >= 3
}

const isImage = (msg: any) => Boolean(msg.photo) || /^image\//.test(msg.document?.mime_type ?? '')

// Фото из Telegram — в папку клиента. null, если не получилось
async function storePhoto(clientId: string, msg: any) {
  // Самый крупный вариант не больше 1600 px — хватает, чтобы читать скриншоты FatSecret
  const sizes = [...(msg.photo ?? [])].sort((a: any, b: any) => a.width * a.height - b.width * b.height)
  const pick = msg.photo
    ? (sizes.filter((p: any) => Math.max(p.width, p.height) <= 1600).pop() ?? sizes[sizes.length - 1])
    : msg.document
  const file = pick && await downloadTgFile(pick.file_id)
  if (!file) return null

  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ })
  const path = `${clientId}/${today}-${crypto.randomUUID()}.${file.ext}`
  const { error: upErr } = await admin.storage.from('client-reports')
    .upload(path, file.bytes, { contentType: MIME[file.ext], upsert: false })
  if (upErr) { console.error('photo upload:', upErr); return null }
  return path
}

async function saveNutritionPhoto(chatId: string, client: any, msg: any) {
  const path = await storePhoto(client.id, msg)
  if (!path) return send(chatId, 'Не получилось сохранить фото, попробуй ещё раз.')

  const { data: res, error } = await admin.rpc('add_nutrition_photos', {
    p_client: client.id, p_paths: [path], p_text: msg.caption ?? null, p_source: 'bot',
  })
  if (error || !res) { console.error('add_nutrition_photos:', error); return send(chatId, 'Не получилось сохранить фото, попробуй ещё раз.') }

  if (res.created) {
    await notifyTrainerReport(res.id)
    return send(chatId, '🍽 Сохранил в отчёт по питанию за сегодня. Досылай фото — добавлю туда же.')
  }
  // Дописали фото: тренеру — не чаще раза в 30 минут; клиенту на альбом отвечаем один раз
  await notifyTrainerReport(res.id, { renotifyAfterMin: 30 })
  if (!msg.media_group_id) return send(chatId, `🍽 Добавил к отчёту за сегодня (фото: ${res.photos}).`)
}

async function saveWorkoutReport(chatId: string, client: any, text: string) {
  const { data, error } = await admin.from('client_reports')
    .insert({ client_id: client.id, trainer_id: client.trainer_id, kind: 'workout', text, source: 'bot' })
    .select('id').single()
  if (error || !data) { console.error('workout report:', error); return send(chatId, 'Не получилось сохранить отчёт, попробуй ещё раз.') }
  await notifyTrainerReport(data.id)
  const s = workoutStats(text)
  const what = [s.days > 1 ? `${s.days} дн.` : '', s.exercises ? `${s.exercises} упражн.` : ''].filter(Boolean).join(', ')
  return send(chatId, `🏋️ Отчёт по тренировке сохранён${what ? ` (${what})` : ''} и отправлен тренеру.\nВсе отчёты: ${CRM_URL}/my-reports`,
    { disable_web_page_preview: true })
}

// ── Чат CRM (миграция 16) ────────────────────────────────────

// Что записать в чат: текст, фото или пометку о том, что осталось в Telegram
async function chatContent(clientId: string, msg: any) {
  const body = String(msg.text ?? msg.caption ?? '').trim().slice(0, 4900)
  const photo = isImage(msg) ? await storePhoto(clientId, msg) : null
  const other = msg.voice ? '🎤 Голосовое сообщение' : msg.video || msg.video_note ? '🎬 Видео'
    : isImage(msg) ? '📷 Фото' : msg.text ? '' : '📎 Вложение'
  return { body: photo || !other ? body : [body, `${other} (в Telegram)`].filter(Boolean).join('\n'), photos: photo ? [photo] : [] }
}

// Сообщение клиента из бота. false — чат ещё не включён в базе, тогда просто пересылаем
async function saveChatMessage(clientId: string, msg: any, trainerTold: boolean) {
  const { error } = await admin.from('chat_messages').insert({
    client_id: clientId, sender: 'client', source: 'bot', ...(await chatContent(clientId, msg)),
    notified_at: trainerTold ? new Date().toISOString() : null,
  })
  if (error) { console.error('chat message:', error.message); return false }
  // Раз клиент отвечает здесь, то и пришедшие сюда сообщения тренера он видел
  await admin.from('chat_messages').update({ read_at: new Date().toISOString() })
    .eq('client_id', clientId).eq('sender', 'trainer').is('read_at', null).not('notified_at', 'is', null)
  return true
}

// Тренер нажал «Ответить» на сообщение клиента: клиента узнаём по ссылке на чат в нём
async function trainerReply(chatId: string, trainerId: string, msg: any) {
  const id = String(msg.reply_to_message?.text ?? '').match(/\/clients\/([0-9a-f-]{36})\?tab=chat/)?.[1]
  if (!id) return false
  const { data: client } = await admin.from('clients').select('id, full_name, telegram_chat_id, profile_id')
    .eq('id', id).eq('trainer_id', trainerId).maybeSingle()
  if (!client) return false
  if (!msg.text && !isImage(msg)) {
    await send(chatId, 'Клиенту можно отправить отсюда текст или фото. Остальное пришли ему напрямую.')
    return true
  }
  const { error } = await admin.from('chat_messages')
    .insert({ client_id: id, sender: 'trainer', source: 'bot', ...(await chatContent(id, msg)) })
  if (error) {
    console.error('chat reply:', error.message)
    await send(chatId, 'Не получилось отправить, попробуй ещё раз.')
    return true
  }
  await admin.from('chat_messages').update({ read_at: new Date().toISOString() })
    .eq('client_id', id).eq('sender', 'client').is('read_at', null)
  await deliverChat({ clientId: id })
  await send(chatId, client.telegram_chat_id || client.profile_id
    ? `📨 Отправил: ${esc(client.full_name)}`
    : `Сохранил в чат, но у клиента ${esc(client.full_name)} нет ни бота, ни кабинета — он не увидит.`)
  return true
}

// ── Обычные сообщения ────────────────────────────────────────

async function handleMessage(msg: any) {
  const chatId = String(msg.chat.id)
  const text = String(msg.text ?? '').trim()

  if (text.startsWith('/start')) return handleStart(chatId, text.split(/\s+/)[1] ?? '')

  const trainer = await findTrainer(chatId)
  if (trainer) {
    if (text.startsWith('/today')) return send(chatId, (await buildDayDigest(trainer.id, 0)).text)
    if (text.startsWith('/tomorrow')) return send(chatId, (await buildDayDigest(trainer.id, 1)).text)
    const replied = await trainerReply(chatId, trainer.id, msg)
    if (replied) return
    try {
      if (await handleSeriesText(chatId, trainer.id, msg)) return
    } catch (e) {
      console.error('series:', e)
      return send(chatId, 'Не получилось обработать команду, в расписании ничего не изменилось. Попробуй ещё раз.')
    }
    return send(chatId, `${SERIES_HELP}\n\n/today — тренировки сегодня\n/tomorrow — завтра\n\nЧтобы ответить клиенту, нажми «Ответить» на сообщение с его именем и ссылкой.`)
  }

  const client = await findClient(chatId)
  if (client) {
    if (text.startsWith('/next')) {
      const { data: next } = await admin
        .from('schedule')
        .select('scheduled_at, duration_minutes')
        .eq('client_id', client.id)
        .eq('status', 'planned')
        .gte('scheduled_at', new Date().toISOString())
        .order('scheduled_at')
        .limit(1)
      const s = next?.[0]
      return send(chatId, s
        ? `📅 Ближайшая тренировка: <b>${fmtDate(new Date(s.scheduled_at))}, ${fmtTime(s.scheduled_at)}</b> (${s.duration_minutes} мин)`
        : 'Запланированных тренировок пока нет.')
    }

    // Онлайн-ведение: фото и тексты тренировок — в отчёты
    if (client.client_type === 'online_coaching') {
      if (isImage(msg)) return saveNutritionPhoto(chatId, client, msg)
      if (text && !text.startsWith('/') && looksLikeWorkout(text)) return saveWorkoutReport(chatId, client, text)
    }

    // Всё остальное — в чат CRM и тренеру. Фото/голосовые пересылаем как есть.
    const tChat = await trainerChat(client.trainer_id)
    const saved = await saveChatMessage(client.id, msg, Boolean(tChat))
    if (!tChat && saved) return send(chatId, '📨 Передал тренеру')
    if (!tChat) return send(chatId, 'Тренер пока не подключил бота, напиши ему напрямую.')

    const link = saved ? `\n\n${chatLink(client.id)}` : ''
    const noPreview = { disable_web_page_preview: true }
    if (text) {
      await send(tChat, `💬 <b>${esc(client.full_name)}</b>:\n${esc(text.slice(0, 3800))}${link}`, noPreview)
    } else {
      await send(tChat, `💬 <b>${esc(client.full_name)}</b> прислал(а):${link}`, noPreview)
      await tg('forwardMessage', { chat_id: tChat, from_chat_id: chatId, message_id: msg.message_id })
    }
    return send(chatId, '📨 Передал тренеру')
  }

  return send(chatId, 'Чтобы подключиться, открой ссылку, которую прислал тренер.')
}

// ── Вход ─────────────────────────────────────────────────────

Deno.serve(async req => {
  if (req.method !== 'POST') return new Response('ok')

  if (!botConfigured() || req.headers.get('x-telegram-bot-api-secret-token') !== await webhookSecret()) {
    return new Response('forbidden', { status: 403 })
  }

  try {
    const update = await req.json()
    if (update.callback_query) await handleCallback(update.callback_query)
    else if (update.message?.chat?.type === 'private') await handleMessage(update.message)
  } catch (e) {
    console.error('tg-bot error:', e)
  }
  // Всегда 200: иначе Telegram будет бесконечно повторять тот же апдейт
  return new Response('ok')
})
