// supabase/functions/smooth-action/index.ts
//
// Перед деплоем выполнить sql/18_protect_notifications.sql.
// Обрабатывает: new_request, upcoming_sessions, low_balance, remind_client,
// remind_payment, send_message, remind_all_clients, approved_client, create_user.
// Кто может вызвать:
//   new_request — форма заявки, без входа, с ограничением частоты;
//   upcoming_sessions, low_balance — cron с секретом (всем тренерам)
//     или тренер из CRM (только себе и только о своих клиентах);
//   remind_all_clients — только cron с секретом;
//   остальное — только тренер. Сообщения клиентам — только своим: принимаем
//     client_id, chat_id берём из базы.
// Токен бота — из секрета TELEGRAM_BOT_TOKEN.
//
// Версия для App Store (APNs-пуши, без create_user) лежит в
// supabase/drafts/smooth-action-appstore.ts — её НЕЛЬЗЯ деплоить как есть,
// пропадёт создание аккаунтов клиентов.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

// Токен — из секрета Supabase (Edge Functions → Secrets), не из кода.
// Прежний токен был записан здесь и утёк вместе с исходниками.
const TELEGRAM_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? ""
// Запасной чат владельца — если в профиле ещё не привязан Telegram
const OWNER_FALLBACK_CHAT_ID = "366687870"
const BOT_API = `https://api.telegram.org/bot${TELEGRAM_TOKEN}`

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
}

// Текст из публичной формы: без HTML-разметки и разумной длины
const clean = (v: unknown, max = 300) =>
  String(v ?? "").slice(0, max).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  })
const forbidden = () => reply({ ok: false, error: "forbidden" }, 403)

// Сравнение без утечки длины совпавшей части через время ответа
function sameSecret(a: string, b: string) {
  if (!a || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// Заявки: не больше 5 в час с одного адреса и 20 в час одному тренеру.
// Сама заявка сохраняется в CRM в любом случае, ограничено только уведомление.
const REQUESTS_PER_IP = 5
const REQUESTS_PER_CHAT = 20

async function sendTelegram(chatId: string, text: string): Promise<boolean> {
  const res = await fetch(`${BOT_API}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" }),
  })
  const body = await res.json().catch(() => null)
  return body?.ok === true
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders })
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    )

    const { type, data } = await req.json()

    // Опасные действия — только авторизованный тренер.
    // Без этой проверки кто угодно с публичным anon key мог создать аккаунт
    // или сбросить пароль существующего (включая тренера) через create_user.
    // Рассылки: cron с секретом — всем, тренер из CRM — только себе.
    const PROTECTED = ['create_user', 'send_message', 'approved_client', 'remind_client', 'remind_payment']
    const BROADCAST = ['upcoming_sessions', 'low_balance']
    let callerId: string | null = null

    let isCron = false
    const givenSecret = req.headers.get('x-cron-secret')
    if (givenSecret) {
      const { data: row } = await supabase.from('app_secrets').select('value').eq('name', 'cron_secret').maybeSingle()
      isCron = sameSecret(row?.value ?? '', givenSecret)
    }
    if (type === 'remind_all_clients' && !isCron) return forbidden()

    if (PROTECTED.includes(type) || (BROADCAST.includes(type) && !isCron)) {
      const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim()
      const { data: authData } = await supabase.auth.getUser(jwt)
      const caller = authData?.user
      const { data: callerProfile } = caller
        ? await supabase.from('profiles').select('role').eq('id', caller.id).single()
        : { data: null }
      if (!caller || callerProfile?.role !== 'trainer') return forbidden()
      callerId = caller.id
    }

    // Сообщение клиенту: карточка должна принадлежать вызывающему тренеру.
    // chat_id из запроса — для вкладок, открытых до обновления сайта:
    // он тоже принимается, только если это чат своего клиента.
    const TO_CLIENT = ['send_message', 'approved_client', 'remind_client', 'remind_payment']
    let clientChat = ""
    if (TO_CLIENT.includes(type)) {
      const oldChat = data?.chat_id ?? data?.client_chat_id
      if (!data?.client_id && !oldChat) return reply({ ok: false, error: 'client_id required' }, 400)
      let q = supabase.from('clients').select('telegram_chat_id').eq('trainer_id', callerId)
      q = data.client_id ? q.eq('id', data.client_id) : q.eq('telegram_chat_id', String(oldChat))
      const { data: own } = await q.limit(1)
      if (!own?.length) return forbidden()
      clientChat = own[0].telegram_chat_id ?? ""
      if (!clientChat) return reply({ ok: false, error: 'no_telegram' })
    }

    let delivered = true

    // ── Несколько тренеров: каждому — только о его клиентах ──────────────
    const trainerChats = async () => {
      const { data: rows } = await supabase.from("profiles")
        .select("id, telegram_chat_id, notify_telegram, is_owner").eq("role", "trainer")
      const map = new Map<string, string>()
      for (const t of rows || []) {
        const chat = t.telegram_chat_id || (t.is_owner ? OWNER_FALLBACK_CHAT_ID : null)
        if (callerId) {
          // Тренер сам нажал кнопку в CRM — только ему, даже если рассылки выключены
          if (chat && t.id === callerId) map.set(t.id, chat)
        } else if (chat && t.notify_telegram !== false) map.set(t.id, chat)
      }
      return map
    }
    const ownerChat = async () => {
      const { data: o } = await supabase.from("profiles").select("telegram_chat_id").eq("is_owner", true).maybeSingle()
      return o?.telegram_chat_id || OWNER_FALLBACK_CHAT_ID
    }

    if (type === "new_request") {
      // Заявка — тренеру из ссылки /register/<id>; без тренера — владельцу
      let chat = null
      if (data?.trainer_id) chat = (await trainerChats()).get(data.trainer_id) || null
      const to = chat || await ownerChat()

      const ip = req.headers.get("cf-connecting-ip")
        ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown"
      const slot = async (key: string, max: number) => {
        const { data: free, error } = await supabase.rpc("take_rate_slot", { p_key: key, p_max: max, p_window_sec: 3600 })
        // База не ответила — лучше лишнее уведомление, чем потерянная заявка
        if (error) console.error("take_rate_slot:", error.message)
        return free !== false
      }
      if (!await slot(`request:ip:${ip}`, REQUESTS_PER_IP) || !await slot(`request:chat:${to}`, REQUESTS_PER_CHAT)) {
        return reply({ ok: false, error: "too_many_requests" }, 429)
      }

      await sendTelegram(to,
        `🆕 <b>Новая заявка!</b>\n\n👤 <b>${clean(data?.full_name)}</b>\n📧 ${clean(data?.email)}\n📱 ${clean(data?.phone) || "не указан"}\n🎯 ${clean(data?.goal) || "не указана"}\n💬 ${clean(data?.message, 1500)}\n\n👉 Открой CRM для подтверждения`
      )
    }

    // Оповещаем только активных клиентов: на паузе и завершившие не получают
    // напоминаний, и тренеру о них тоже не пишем. Ведение — помесячное,
    // остаток тренировок к нему не относится.
    const activeIds = async (withPackages = false) => {
      let q = supabase.from("clients").select("id").eq("status", "active")
      if (withPackages) q = q.neq("client_type", "online_coaching")
      const { data: rows } = await q
      return new Set((rows || []).map((r: any) => r.id))
    }

    if (type === "upcoming_sessions") {
      const now = new Date()
      const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000)
      const { data: allSessions } = await supabase.from("schedule")
        .select("*, clients(full_name, status)").eq("status", "planned")
        .gte("scheduled_at", now.toISOString()).lte("scheduled_at", in24h.toISOString())
      const sessions = (allSessions || []).filter((s: any) => s.clients?.status === "active")
      const chats = await trainerChats()
      for (const [trainerId, chat] of chats) {
        const mine = sessions.filter((s: any) => s.trainer_id === trainerId)
        if (mine.length) {
          let msg = `📅 <b>Тренировки на завтра:</b>\n\n`
          for (const s of mine) {
            const time = new Date(s.scheduled_at).toLocaleString("ru-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" })
            msg += `• ${s.clients?.full_name} — <b>${time}</b> (${s.duration_minutes} мин)\n`
          }
          await sendTelegram(chat, msg)
        } else {
          await sendTelegram(chat, `📅 Тренировок на ближайшие 24 часа нет`)
        }
      }
    }

    if (type === "low_balance") {
      const { data: allBalances } = await supabase.from("client_session_balance")
        .select("*").lte("sessions_remaining", 2).gte("sessions_remaining", 0)
      const ids = await activeIds(true)
      const balances = (allBalances || []).filter((b: any) => ids.has(b.client_id))
      const { data: owners } = await supabase.from("clients").select("id, trainer_id")
        .in("id", balances.map((b: any) => b.client_id))
      const trainerOf = new Map((owners || []).map((c: any) => [c.id, c.trainer_id]))
      const chats = await trainerChats()
      for (const [trainerId, chat] of chats) {
        const mine = balances.filter((b: any) => trainerOf.get(b.client_id) === trainerId)
        if (!mine.length) continue
        let msg = `⚠️ <b>Заканчиваются тренировки:</b>\n\n`
        for (const b of mine) msg += `• ${b.full_name} — осталось <b>${b.sessions_remaining}</b> тр.\n`
        await sendTelegram(chat, msg + `\n👉 Свяжись с клиентами`)
      }
    }

    if (type === "remind_client") {
      delivered = await sendTelegram(clientChat,
        `💪 <b>Напоминание о тренировке!</b>\n\nПривет, ${data.client_name}!\nЗавтра тренировка в <b>${data.time}</b> (${data.duration} мин)\n\nНе забудь воду! 🌙`)
    }

    if (type === "remind_payment") {
      delivered = await sendTelegram(clientChat,
        `💳 <b>Напоминание об оплате</b>\n\nПривет, ${data.client_name}!\nОсталось <b>${data.remaining}</b> тренировок.\nСвяжись с тренером для продления 💪`)
    }

    if (type === "send_message") {
      delivered = await sendTelegram(clientChat, data.text)
    }

    if (type === "remind_all_clients") {
      const now = new Date()
      const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000)

      const { data: sessions } = await supabase.from("schedule")
        .select("*, clients(full_name, telegram_chat_id, status)")
        .eq("status", "planned")
        .gte("scheduled_at", now.toISOString())
        .lte("scheduled_at", in24h.toISOString())

      for (const s of (sessions || [])) {
        if (s.clients?.telegram_chat_id && s.clients?.status === "active") {
          const time = new Date(s.scheduled_at).toLocaleTimeString("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" })
          await sendTelegram(s.clients.telegram_chat_id,
            `💪 <b>Нагадування про тренування!</b>\n\nПривіт, ${s.clients.full_name}!\nЗавтра тренування о <b>${time}</b> (${s.duration_minutes} хв)\n\nНе забудь воду та гарно виспись! 🌙`
          )
        }
      }

      const { data: allBalances } = await supabase
        .from("client_session_balance")
        .select("client_id, full_name, sessions_remaining")
        .lte("sessions_remaining", 2)
        .gte("sessions_remaining", 0)
      const ids = await activeIds(true)

      for (const b of (allBalances || []).filter((b: any) => ids.has(b.client_id))) {
        const { data: client } = await supabase.from("clients")
          .select("telegram_chat_id").eq("id", b.client_id).single()
        if (client?.telegram_chat_id) {
          await sendTelegram(client.telegram_chat_id,
            `💳 <b>Нагадування про оплату</b>\n\nПривіт, ${b.full_name}!\nЗалишилось <b>${b.sessions_remaining}</b> тренувань.\nЗв'яжись з тренером для продовження 💪`
          )
        }
      }
    }

    if (type === "approved_client") {
      const { client_name, login_url, login_email, login_password, guide_url } = data
      delivered = await sendTelegram(clientChat,
          `🎉 <b>Вітаємо, ${client_name}!</b>\n\nТренер підтвердив вашу заявку.\n\nВаш доступ до особистого кабінету:\n🔗 ${login_url}\n📧 Логін: <code>${login_email}</code>\n🔑 Пароль: <code>${login_password}</code>` +
          (typeof guide_url === 'string' && /^https:\/\/[^\s<>"&]+$/.test(guide_url) ? `\n\n📘 Як користуватися кабінетом:\n${guide_url}` : '')
      )
    }

    if (type === "create_user") {
      const { email, password, full_name } = data

      let { data: userData, error } = await supabase.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name, role: 'client' }
      })

      if (error?.message?.includes('already been registered') || error?.message?.includes('already exists')) {
        const { data: users } = await supabase.auth.admin.listUsers()
        const existing = users?.users?.find((u: any) => u.email === email)
        // Пароль тренера через эту функцию не сбрасывается никогда
        const { data: existingProfile } = existing
          ? await supabase.from('profiles').select('role').eq('id', existing.id).single()
          : { data: null }
        // И пароль клиента другого тренера тоже: иначе, зная логин,
        // можно было бы войти в чужой кабинет. Не смогли проверить — отказываем.
        if (existing) {
          const [byProfile, byLogin] = await Promise.all([
            supabase.from('clients').select('trainer_id').eq('profile_id', existing.id),
            supabase.from('clients').select('trainer_id').eq('login_email', email),
          ])
          if (byProfile.error || byLogin.error) throw new Error('Не удалось проверить клиента, попробуйте ещё раз')
          if ([...byProfile.data, ...byLogin.data].some((c: any) => c.trainer_id !== callerId)) {
            return reply({ ok: false, error: 'Этот логин занят клиентом другого тренера' }, 403)
          }
        }
        if (existing && existingProfile?.role !== 'trainer') {
          await supabase.auth.admin.updateUserById(existing.id, { password, email_confirm: true })
          userData = { user: existing }
          error = null
        }
      }

      return new Response(JSON.stringify({ ok: !error, user_id: userData?.user?.id, error: error?.message }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      })
    }

    return reply(delivered ? { ok: true } : { ok: false, error: "not_delivered" })
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    })
  }
})