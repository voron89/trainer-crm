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

import { admin, tg, send, esc, fmtTime, fmtDate, buildDayDigest, webhookSecret, botConfigured } from '../_shared/telegram.ts'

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
