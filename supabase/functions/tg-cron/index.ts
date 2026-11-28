// supabase/functions/tg-cron/index.ts
//
// Плановые рассылки. Вызывается из pg_cron (см. sql/03_telegram_bot.sql).
//
//   ?job=reminders — каждые 10 мин: напоминание клиенту за 2 часа с кнопками
//   ?job=morning   — каждый час: в 8:00 по Киеву тренер получает план на день
//
// Деплой:
//   supabase functions deploy tg-cron --no-verify-jwt
// Защита — заголовок x-cron-secret, равный секрету TG_CRON_SECRET.

import { admin, send, esc, fmtTime, kyivHour, buildDayDigest, reminderKeyboard } from '../_shared/telegram.ts'

const CRON_SECRET = Deno.env.get('TG_CRON_SECRET') ?? ''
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
    .select('id, scheduled_at, duration_minutes, clients(full_name, telegram_chat_id)')
    .eq('status', 'planned')
    .is('reminder_sent_at', null)
    .gt('scheduled_at', now.toISOString())
    .lte('scheduled_at', until.toISOString())

  let sent = 0
  for (const s of (sessions ?? []) as any[]) {
    const chatId = s.clients?.telegram_chat_id
    if (!chatId) continue // клиент не в боте — напомнить некуда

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
    const res = await send(chatId,
      `💪 ${esc(firstName)}, сегодня тренировка в <b>${fmtTime(s.scheduled_at)}</b> ` +
      `(${s.duration_minutes} мин).\n\nБудешь?`,
      { reply_markup: reminderKeyboard(s.id) })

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

async function runMorning(force: boolean) {
  if (!force && kyivHour() !== MORNING_HOUR) return { skipped: 'not morning' }

  const { data: trainers } = await admin
    .from('profiles')
    .select('id, telegram_chat_id, notify_telegram')
    .eq('role', 'trainer')
    .not('telegram_chat_id', 'is', null)

  let sent = 0
  for (const t of trainers ?? []) {
    if (t.notify_telegram === false) continue
    const digest = await buildDayDigest(t.id, 0)
    if (!digest.count) continue // в выходной без тренировок не беспокоим
    await send(t.telegram_chat_id, `☀️ Доброе утро!\n\n${digest.text}`)
    sent++
  }
  return { sent }
}

// ── Вход ─────────────────────────────────────────────────────

Deno.serve(async req => {
  if (!CRON_SECRET || req.headers.get('x-cron-secret') !== CRON_SECRET) {
    return json({ error: 'forbidden' }, 403)
  }

  const url = new URL(req.url)
  const job = url.searchParams.get('job')

  try {
    if (job === 'reminders') return json(await runReminders())
    if (job === 'morning') return json(await runMorning(url.searchParams.get('force') === '1'))
    return json({ error: 'unknown job' }, 400)
  } catch (e) {
    console.error('tg-cron error:', e)
    return json({ error: String(e) }, 500)
  }
})
