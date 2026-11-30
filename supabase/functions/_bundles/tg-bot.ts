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

/**
 * Онлайн-ведение, которое закончилось или заканчивается в ближайшие 3 дня.
 * Для утренней сводки тренеру.
 */
async function coachingAlerts(trainerId: string) {
  const { data: clients } = await admin
    .from('clients')
    .select('id, full_name')
    .eq('trainer_id', trainerId)
    .eq('client_type', 'online_coaching')
    .eq('status', 'active')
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
    if (days != null && days > 3) continue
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
//   любой другой текст клиента пересылается тренеру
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
    .select('id, full_name, trainer_id')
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
      .select('full_name, trainer_id')
      .maybeSingle()

    if (!client) return send(chatId, 'Ссылка недействительна. Попроси у тренера новую.')

    await send(chatId,
      `👋 Привет, ${esc(client.full_name)}!\n\n` +
      `Теперь я буду напоминать о тренировках за 2 часа — просто нажми кнопку, ` +
      `придёшь или нет.\n\n/next — ближайшая тренировка\nМожешь писать сюда — сообщения уйдут тренеру.`)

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

// ── Обычные сообщения ────────────────────────────────────────

async function handleMessage(msg: any) {
  const chatId = String(msg.chat.id)
  const text = String(msg.text ?? '').trim()

  if (text.startsWith('/start')) return handleStart(chatId, text.split(/\s+/)[1] ?? '')

  const trainer = await findTrainer(chatId)
  if (trainer) {
    if (text.startsWith('/today')) return send(chatId, (await buildDayDigest(trainer.id, 0)).text)
    if (text.startsWith('/tomorrow')) return send(chatId, (await buildDayDigest(trainer.id, 1)).text)
    return send(chatId, '/today — тренировки сегодня\n/tomorrow — завтра')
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

    // Всё остальное — тренеру. Фото/голосовые пересылаем как есть.
    const tChat = await trainerChat(client.trainer_id)
    if (!tChat) return send(chatId, 'Тренер пока не подключил бота, напиши ему напрямую.')

    if (text) {
      await send(tChat, `💬 <b>${esc(client.full_name)}</b>:\n${esc(text)}`)
    } else {
      await send(tChat, `💬 <b>${esc(client.full_name)}</b> прислал(а):`)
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
