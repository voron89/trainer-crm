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

import { admin, tg, send, esc, fmtTime, fmtDate, buildDayDigest, webhookSecret, botConfigured, notifyTrainerReport, workoutStats, downloadTgFile, deliverChat, chatLink, TZ, CRM_URL } from '../_shared/telegram.ts'
import { handleSeriesText, handleSeriesButton, SERIES_HELP } from './series.ts'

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
