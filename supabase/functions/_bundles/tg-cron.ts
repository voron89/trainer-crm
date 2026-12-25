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

// supabase/functions/tg-cron/index.ts
//
// Плановые рассылки. Вызывается из pg_cron (см. sql/03_telegram_bot.sql).
//
//   ?job=reminders — каждые 10 мин: напоминание клиенту за 2 часа с кнопками
//   ?job=morning   — каждый час: в 8:00 по Киеву тренер получает план на день
//   ?job=reports   — отчёты клиентов: уведомить тренера о новых, отправить клиенту
//                    комментарий тренера, в 19:00 — напомнить тем, кто давно не
//                    присылал отчёт. Запускается вместе с reminders и из CRM сразу
//                    после отправки отчёта/комментария.
//
//   ?job=chat      — новые сообщения чата: CRM зовёт сразу после отправки,
//                    вместе с reminders — на случай, если вызов не дошёл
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
const CHAT_WAIT_SEC = 12
const REPORT_REMIND_HOUR = Number(Deno.env.get('TG_REPORT_REMIND_HOUR') ?? 19)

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

// Проведённые, но не оплаченные тренировки активных клиентов (миграция 12)
async function debtAlerts(trainerId: string) {
  const { data } = await admin.from('client_session_balance')
    .select('full_name, sessions_unpaid, debt_amount')
    .eq('trainer_id', trainerId).eq('status', 'active').gt('sessions_unpaid', 0)
    .order('sessions_unpaid', { ascending: false })
  if (!data?.length) return ''
  const lines = (data as any[]).map(d =>
    `• ${esc(d.full_name)} — ${d.sessions_unpaid} тр.${d.debt_amount ? `, ${Number(d.debt_amount).toLocaleString('ru-RU')} грн` : ''}`)
  return `💸 <b>Не оплачено</b>\n${lines.join('\n')}`
}

// Длинный список обрезаем: у сообщения Telegram предел 4096 знаков
const MAX_LINES = 15
const listOf = (title: string, lines: string[]) => {
  if (!lines.length) return ''
  const rest = lines.length - MAX_LINES
  return `${title}\n${lines.slice(0, MAX_LINES).join('\n')}${rest > 0 ? `\n… и ещё ${rest}` : ''}`
}

// Пакет заканчивается: остаток 0–2 без долга. У «без оплаты» остаток NULL — фильтр их отсекает.
async function lowBalanceAlerts(trainerId: string) {
  const { data } = await admin.from('client_session_balance')
    .select('full_name, sessions_remaining')
    .eq('trainer_id', trainerId).eq('status', 'active').neq('client_type', 'online_coaching')
    .eq('sessions_unpaid', 0).gte('sessions_remaining', 0).lte('sessions_remaining', LOW_BALANCE_LIMIT)
    .order('sessions_remaining').order('full_name')
  return listOf('🎟 <b>Заканчивается пакет</b>', ((data ?? []) as any[]).map(b =>
    `• ${esc(b.full_name)} — ${b.sessions_remaining > 0 ? `осталось ${b.sessions_remaining} тр.` : 'тренировок не осталось'}`))
}

// Оплаченные тренировки есть, а впереди ни одной запланированной
async function noScheduleAlerts(trainerId: string) {
  const { data: paid } = await admin.from('client_session_balance')
    .select('client_id, full_name, sessions_remaining')
    .eq('trainer_id', trainerId).eq('status', 'active').neq('client_type', 'online_coaching')
    .gt('sessions_remaining', 0).order('full_name')
  if (!paid?.length) return ''

  // По одной будущей тренировке на клиента: весь список мог бы не влезть в ответ базы
  const { data: clients, error } = await admin.from('clients')
    .select('id, schedule(id)')
    .eq('trainer_id', trainerId).eq('status', 'active')
    .eq('schedule.status', 'planned').gt('schedule.scheduled_at', new Date().toISOString())
    .limit(1, { foreignTable: 'schedule' })
  if (error) { console.error('noScheduleAlerts:', error.message); return '' } // не выдаём сбой за пустое расписание
  const planned = new Set((clients as any[]).filter(c => c.schedule.length).map(c => c.id))
  return listOf('🗓 <b>Нет будущих тренировок</b>', (paid as any[]).filter(b => !planned.has(b.client_id))
    .map(b => `• ${esc(b.full_name)} — оплачено ещё ${b.sessions_remaining} тр.`))
}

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
    const debts = await debtAlerts(t.id)
    const low = await lowBalanceAlerts(t.id)
    const empty = await noScheduleAlerts(t.id)
    // Порядок разделов — как в блоке «Требуют внимания» в CRM
    const parts = [digest.count ? digest.text : '', debts, coaching, low, empty].filter(Boolean)
    if (!parts.length) continue // ни тренировок, ни новостей — не беспокоим
    await send(t.telegram_chat_id, `☀️ Доброе утро!\n\n${parts.join('\n\n')}`)
    sent++
  }
  return { sent }
}

// ── Отчёты клиентов ──────────────────────────────────────────

async function runReports() {
  // Новые отчёты за последние 3 дня, о которых тренер ещё не знает
  const since = new Date(Date.now() - 3 * 86400_000).toISOString()
  const { data: fresh } = await admin.from('client_reports').select('id')
    .is('trainer_notified_at', null).gte('created_at', since).order('created_at').limit(50)
  let notified = 0
  for (const r of fresh ?? []) if (await notifyTrainerReport(r.id)) notified++

  // Комментарии тренера — клиентам
  const { data: comments } = await admin.from('client_reports').select('id')
    .not('comment_at', 'is', null).is('comment_sent_at', null).order('comment_at').limit(50)
  let commented = 0
  for (const r of comments ?? []) if (await deliverReportComment(r.id)) commented++

  // Напоминание тем, кто давно не присылал отчёт — раз в день, в 19:00 по Киеву
  let reminded = 0
  if (kyivHour() === REPORT_REMIND_HOUR) {
    const { data: due } = await admin.rpc('clients_due_report_reminder')
    for (const c of (due ?? []) as any[]) {
      const cutoff = new Date(Date.now() - (c.days * 24 - 2) * 3600_000).toISOString()
      const { data: claimed } = await admin.from('clients')
        .update({ report_reminded_at: new Date().toISOString() })
        .eq('id', c.id)
        .or(`report_reminded_at.is.null,report_reminded_at.lt.${cutoff}`)
        .select('id')
      if (!claimed?.length) continue
      const first = String(c.full_name ?? '').split(' ')[0]
      const res = await send(c.telegram_chat_id,
        `📝 ${esc(first)}, жду отчёт!\n\nПришли сюда:\n🍽 фото питания (FatSecret или тарелка)\n` +
        `🏋️ тренировку текстом, как обычно: 📌упражнение, «вес х повторы»\n\n` +
        `Или через кабинет: ${CRM_URL}/my-reports`, { disable_web_page_preview: true })
      if (res?.ok) reminded++
      else if (res?.error_code === 403) {
        await admin.from('clients').update({ telegram_chat_id: null }).eq('id', c.id)
      }
    }
  }
  return { notified, commented, reminded }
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
    if (job === 'reminders') return json({ ...(await runReminders()), reports: await runReports(), chat: await deliverChat({ minAgeSec: CHAT_WAIT_SEC }) })
    if (job === 'reports') return json(await runReports())
    if (job === 'chat') {
      // Собеседник может сидеть в открытом чате: даём ему прочитать без уведомления
      await new Promise(r => setTimeout(r, (CHAT_WAIT_SEC + 1) * 1000))
      return json({ chat: await deliverChat({ minAgeSec: CHAT_WAIT_SEC }) })
    }
    if (job === 'morning') return json(await runMorning())
    if (job === 'setup') return json(await runSetup())
    return json({ error: 'unknown job' }, 400)
  } catch (e) {
    console.error('tg-cron error:', e)
    return json({ error: String(e) }, 500)
  }
})
