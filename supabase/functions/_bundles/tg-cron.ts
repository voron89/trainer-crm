// tg-cron — однофайловая сборка для редактора Supabase
// Исходники: supabase/functions/tg-cron/index.ts + _shared/telegram.ts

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

// supabase/functions/tg-cron/index.ts
//
// Плановые рассылки. Вызывается из pg_cron (см. sql/03_telegram_bot.sql).
//
//   ?job=reminders — каждые 10 мин: напоминание клиенту за 2 часа с кнопками
//   ?job=morning   — каждый час: в 8:00 по Киеву тренер получает план на день
//
//   ?job=setup     — один раз после деплоя: вебхук и меню команд бота
//
// Деплой:
//   supabase functions deploy tg-cron --no-verify-jwt
// Секрет для вызова не нужен: все задачи идемпотентны. Напоминание по
// тренировке уходит один раз (reminder_sent_at), сводка — раз в сутки
// (profiles.tg_digest_sent_on), так что лишний вызов ничего не продублирует.


const REMIND_BEFORE_MIN = Number(Deno.env.get('TG_REMIND_BEFORE_MIN') ?? 120)
const MORNING_HOUR = Number(Deno.env.get('TG_MORNING_HOUR') ?? 8)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// ── Напоминания клиентам ─────────────────────────────────────

async function runReminders() {
  const now = new Date()
  const until = new Date(now.getTime() + REMIND_BEFORE_MIN * 60 * 1000)

  const { data: sessions } = await admin
    .from('schedule')
    .select('id, scheduled_at, duration_minutes, clients(full_name, telegram_chat_id, client_type, meeting_link, status)')
    .eq('status', 'planned')
    .is('reminder_sent_at', null)
    .gt('scheduled_at', now.toISOString())
    .lte('scheduled_at', until.toISOString())

  let sent = 0
  for (const s of (sessions ?? []) as any[]) {
    const chatId = s.clients?.telegram_chat_id
    if (!chatId) continue // клиент не в боте — напомнить некуда
    if (s.clients?.status !== 'active') continue // на паузе / завершил — не беспокоим

    // Сначала помечаем, потом шлём: если два запуска cron пересекутся,
    // второй не найдёт строку и не отправит дубль
    const { data: claimed } = await admin
      .from('schedule')
      .update({ reminder_sent_at: new Date().toISOString() })
      .eq('id', s.id)
      .is('reminder_sent_at', null)
      .select('id')

    if (!claimed?.length) continue

    const firstName = String(s.clients.full_name ?? '').split(' ')[0]
    const online = s.clients.client_type === 'online_training'
    const link = online && s.clients.meeting_link
      ? `\n\n🔗 Ссылка на созвон: ${esc(s.clients.meeting_link)}` : ''
    const res = await send(chatId,
      `${online ? '💻' : '💪'} ${esc(firstName)}, сегодня ${online ? 'онлайн-тренировка' : 'тренировка'} в <b>${fmtTime(s.scheduled_at)}</b> ` +
      `(${s.duration_minutes} мин).${link}\n\nБудешь?`,
      { reply_markup: reminderKeyboard(s.id), disable_web_page_preview: true })

    if (res?.ok) sent++
    else {
      // Клиент заблокировал бота или чат удалён — снимаем отметку,
      // чтобы тренер в сводке видел 🔕, а не «ждём ответа»
      await admin.from('schedule').update({ reminder_sent_at: null }).eq('id', s.id)
      if (res?.error_code === 403) {
        await admin.from('clients').update({ telegram_chat_id: null }).eq('telegram_chat_id', chatId)
      }
    }
  }
  return { checked: sessions?.length ?? 0, sent }
}

// ── Утренняя сводка тренеру ──────────────────────────────────

async function runMorning() {
  if (kyivHour() !== MORNING_HOUR) return { skipped: 'not morning' }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ }) // YYYY-MM-DD по Киеву

  const { data: trainers } = await admin
    .from('profiles')
    .select('id, telegram_chat_id, notify_telegram')
    .eq('role', 'trainer')
    .not('telegram_chat_id', 'is', null)

  let sent = 0
  for (const t of trainers ?? []) {
    if (t.notify_telegram === false) continue

    // Забираем право на сегодняшнюю сводку: второй вызов в тот же день строку не найдёт
    const { data: claimed } = await admin
      .from('profiles')
      .update({ tg_digest_sent_on: today })
      .eq('id', t.id)
      .or(`tg_digest_sent_on.is.null,tg_digest_sent_on.lt.${today}`)
      .select('id')
    if (!claimed?.length) continue

    const digest = await buildDayDigest(t.id, 0)
    const coaching = await coachingAlerts(t.id)
    if (!digest.count && !coaching) continue // ни тренировок, ни новостей — не беспокоим
    const parts = [digest.count ? digest.text : '', coaching].filter(Boolean)
    await send(t.telegram_chat_id, `☀️ Доброе утро!\n\n${parts.join('\n\n')}`)
    sent++
  }
  return { sent }
}

// ── Регистрация вебхука и меню команд ────────────────────────
// Один раз после деплоя: ?job=setup. Токен бота не покидает Supabase.

async function runSetup() {
  const base = Deno.env.get('SUPABASE_URL')!
  const webhook = await tg('setWebhook', {
    url: `${base}/functions/v1/tg-bot`,
    secret_token: await webhookSecret(),
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  })
  const commands = await tg('setMyCommands', {
    commands: [
      { command: 'today', description: 'Тренировки сегодня' },
      { command: 'tomorrow', description: 'Тренировки завтра' },
      { command: 'next', description: 'Моя ближайшая тренировка' },
    ],
  })
  const me = await tg('getMe', {})
  return { webhook: webhook?.ok, commands: commands?.ok, bot: me?.result?.username ?? null }
}

// ── Вход ─────────────────────────────────────────────────────

Deno.serve(async req => {
  const url = new URL(req.url)
  const job = url.searchParams.get('job')

  try {
    if (job === 'reminders') return json(await runReminders())
    if (job === 'morning') return json(await runMorning())
    if (job === 'setup') return json(await runSetup())
    return json({ error: 'unknown job' }, 400)
  } catch (e) {
    console.error('tg-cron error:', e)
    return json({ error: String(e) }, 500)
  }
})
