// tg-bot — однофайловая сборка для редактора Supabase
// Исходники: supabase/functions/tg-bot/index.ts + _shared/telegram.ts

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
      `/today — тренировки сегодня\n/tomorrow — завтра`)
  }

  return send(chatId, '👋 Это бот тренера. Чтобы подключиться, открой ссылку, которую прислал тренер.')
}

// ── Кнопки под напоминанием ──────────────────────────────────

async function handleCallback(cb: any) {
  const chatId = String(cb.message?.chat?.id ?? '')
  const [kind, scheduleId, response] = String(cb.data ?? '').split(':')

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
    return send(chatId, '/today — тренировки сегодня\n/tomorrow — завтра\n\nЧтобы ответить клиенту, нажми «Ответить» на сообщение с его именем и ссылкой.')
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
