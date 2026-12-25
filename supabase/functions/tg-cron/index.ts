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

import { admin, tg, send, esc, fmtTime, kyivHour, buildDayDigest, reminderKeyboard, webhookSecret, TZ, coachingAlerts, notifyTrainerReport, deliverReportComment, deliverChat, CRM_URL, LOW_BALANCE_LIMIT } from '../_shared/telegram.ts'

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
