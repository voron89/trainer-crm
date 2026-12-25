// supabase/functions/tg-bot/series.ts
//
// Расписание через бота: «Иванов 8 тренировок пн чт 19:00 с 4 января».
// Сообщение → черновик в bot_drafts → кнопки → apply_schedule_draft() в базе.
// До нажатия кнопки в расписание ничего не пишется (миграция 19).

import { admin, tg, send, esc, CRM_URL } from '../_shared/telegram.ts'
import {
  parseSeries, mergeSeries, missingFields, planSeries, searchClients, slotLabel, describeDays, normText,
  DEFAULT_SERIES_DURATION, type SeriesRequest, type SeriesField,
} from '../_shared/schedule-text.ts'

export const SERIES_HELP =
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
export async function handleSeriesText(chatId: string, trainerId: string, msg: any): Promise<boolean> {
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

export async function handleSeriesButton(cb: any, trainerId: string | null, draftId: string, action: string) {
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
