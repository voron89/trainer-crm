// supabase/functions/smooth-action/index.ts
//
// Уведомления тренеру и клиентам. Два канала доставки: Telegram и APNs.
//
// Что изменилось против прежней версии:
//   1. Токен бота и chat_id больше не зашиты в код — читаются из окружения.
//      Прежний токен утёк вместе с исходником, его надо отозвать (см. CHANGES-2.md).
//   2. Адресат берётся из вызывающего пользователя, а не из константы.
//      Раньше все уведомления шли в один чат — при продаже другим тренерам
//      каждый получал бы чужие данные.
//   3. Выборки ограничены trainer_id вызывающего.
//   4. Добавлена доставка в APNs по токенам из push_tokens.
//
// Секреты:
//   supabase secrets set TELEGRAM_BOT_TOKEN=...
//   (плюс APNS_* — см. _shared/apns.ts)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0'
import { sendPush, apnsConfigured } from '../_shared/apns.ts'

const TELEGRAM_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? ''
const BOT_API = `https://api.telegram.org/bot${TELEGRAM_TOKEN}`

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

// ── Telegram ─────────────────────────────────────────────────

async function sendTelegram(chatId: string | null | undefined, text: string) {
  if (!TELEGRAM_TOKEN || !chatId) return
  try {
    await fetch(`${BOT_API}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
    })
  } catch (e) {
    console.error('Telegram send failed:', e)
  }
}

// ── APNs ─────────────────────────────────────────────────────

async function pushToUser(
  userId: string,
  payload: { title: string; body: string; route?: string },
) {
  if (!apnsConfigured) return

  const { data: rows } = await admin
    .from('push_tokens')
    .select('token')
    .eq('user_id', userId)
    .eq('platform', 'ios')

  const tokens = (rows ?? []).map(r => r.token as string)
  if (!tokens.length) return

  const { dead } = await sendPush(tokens, payload)

  // Apple сказала, что эти устройства больше не наши — убираем,
  // иначе список токенов растёт бесконечно
  if (dead.length) {
    await admin.from('push_tokens').delete().in('token', dead)
  }
}

/** Оба канала разом. Telegram — если чат привязан, пуш — если есть устройство. */
async function notifyUser(
  userId: string,
  chatId: string | null | undefined,
  title: string,
  telegramHtml: string,
  pushBody: string,
  route?: string,
) {
  await Promise.all([
    sendTelegram(chatId, telegramHtml),
    pushToUser(userId, { title, body: pushBody, route }),
  ])
}

// ── Обработчик ───────────────────────────────────────────────

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim()
    if (!token) return json({ error: 'Не передан токен авторизации' }, 401)

    const anon = createClient(SUPABASE_URL, ANON_KEY)
    const { data: { user }, error: authError } = await anon.auth.getUser(token)
    if (authError || !user) return json({ error: 'Недействительная сессия' }, 401)

    // Профиль вызывающего: отсюда берём chat_id и роль
    const { data: me } = await admin
      .from('profiles')
      .select('id, role, full_name, telegram_chat_id')
      .eq('id', user.id)
      .single()

    const trainerId = user.id
    const trainerChat = me?.telegram_chat_id as string | null

    const { type, data } = await req.json()

    // ── Новая заявка ──────────────────────────────────────────
    if (type === 'new_request') {
      // Заявка приходит с публичной формы, тренер указан в самой заявке
      const targetTrainer = data?.trainer_id ?? trainerId

      const { data: target } = await admin
        .from('profiles')
        .select('telegram_chat_id')
        .eq('id', targetTrainer)
        .single()

      await notifyUser(
        targetTrainer,
        target?.telegram_chat_id,
        'Новая заявка',
        `🆕 <b>Новая заявка</b>\n\n` +
          `👤 <b>${data.full_name}</b>\n` +
          `📧 ${data.email}\n` +
          `📱 ${data.phone || 'не указан'}\n` +
          `🎯 ${data.goal || 'не указана'}\n` +
          `💬 ${data.message || ''}`,
        `${data.full_name} оставил заявку`,
        '/requests',
      )
    }

    // ── Тренировки на ближайшие сутки ─────────────────────────
    if (type === 'upcoming_sessions') {
      const now = new Date()
      const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000)

      const { data: sessions } = await admin
        .from('schedule')
        .select('*, clients(full_name)')
        .eq('trainer_id', trainerId)
        .eq('status', 'planned')
        .gte('scheduled_at', now.toISOString())
        .lte('scheduled_at', in24h.toISOString())
        .order('scheduled_at')

      if (sessions?.length) {
        let html = `📅 <b>Тренировки на завтра:</b>\n\n`
        for (const s of sessions) {
          const time = new Date(s.scheduled_at).toLocaleString('ru-UA', {
            hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short',
          })
          html += `• ${s.clients?.full_name} — <b>${time}</b> (${s.duration_minutes} мин)\n`
        }
        const first = new Date(sessions[0].scheduled_at)
          .toLocaleString('ru-UA', { hour: '2-digit', minute: '2-digit' })

        await notifyUser(
          trainerId, trainerChat,
          'Тренировки на завтра',
          html,
          `${sessions.length} занятий, первое в ${first}`,
          '/schedule',
        )
      } else {
        await sendTelegram(trainerChat, `📅 Тренировок на ближайшие 24 часа нет`)
      }
    }

    // ── Заканчивающиеся абонементы ────────────────────────────
    if (type === 'low_balance') {
      const { data: myClients } = await admin
        .from('clients')
        .select('id')
        .eq('trainer_id', trainerId)

      const ids = (myClients ?? []).map(c => c.id)

      const { data: balances } = ids.length
        ? await admin
            .from('client_session_balance')
            .select('*')
            .in('client_id', ids)
            .lte('sessions_remaining', 2)
            .gte('sessions_remaining', 0)
        : { data: [] as any[] }

      if (balances?.length) {
        let html = `⚠️ <b>Заканчиваются тренировки:</b>\n\n`
        for (const b of balances) html += `• ${b.full_name} — осталось <b>${b.sessions_remaining}</b> тр.\n`

        await notifyUser(
          trainerId, trainerChat,
          'Заканчиваются абонементы',
          html + `\n👉 Свяжитесь с клиентами`,
          `У ${balances.length} клиентов осталось меньше трёх занятий`,
          '/payments',
        )
      } else {
        await sendTelegram(trainerChat, `✅ У всех клиентов достаточно тренировок`)
      }
    }

    // ── Напоминания клиенту ───────────────────────────────────
    if (type === 'remind_client') {
      await notifyUser(
        data?.client_profile_id,
        data?.client_chat_id,
        'Напоминание о тренировке',
        `💪 <b>Напоминание о тренировке</b>\n\nПривет, ${data.client_name}!\n` +
          `Завтра тренировка в <b>${data.time}</b> (${data.duration} мин)\n\nНе забудь воду!`,
        `Завтра в ${data.time}, ${data.duration} мин`,
        '/my-schedule',
      )
    }

    if (type === 'remind_payment') {
      await notifyUser(
        data?.client_profile_id,
        data?.client_chat_id,
        'Напоминание об оплате',
        `💳 <b>Напоминание об оплате</b>\n\nПривет, ${data.client_name}!\n` +
          `Осталось <b>${data.remaining}</b> тренировок.\nСвяжитесь с тренером для продления`,
        `Осталось ${data.remaining} тренировок`,
        '/my-payments',
      )
    }

    return json({ ok: true, apns: apnsConfigured })
  } catch (e) {
    console.error('smooth-action error:', e)
    return json({ error: 'Внутренняя ошибка сервера' }, 500)
  }
})
