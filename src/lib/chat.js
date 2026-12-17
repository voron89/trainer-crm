// src/lib/chat.js — чат тренера с клиентом (миграция 16)
//
// Новые сообщения подтягиваем опросом: он не зависит от настройки Realtime
// в Supabase и переживает обрывы связи на телефоне.
import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'
import { signedUrls, uploadReportPhotos } from './reports'

export const PAGE = 40
export const MAX_PHOTOS = 6
const CHANGE_EVENT = 'chat-change'
const check = ({ data, error }) => { if (error) throw error; return data }

// Попросить бота сообщить собеседнику. Сервер ждёт несколько секунд и не
// беспокоит того, кто уже прочитал сообщение в открытом чате.
function pingChat() {
  fetch(`${process.env.REACT_APP_SUPABASE_URL}/functions/v1/tg-cron?job=chat`, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {})
}

export const chatApi = clientId => ({
  // последние сообщения или страница перед указанным временем; порядок — от старых к новым
  async list(before) {
    let q = supabase.from('chat_messages').select('id, sender, body, photos, source, created_at, read_at').eq('client_id', clientId)
    if (before) q = q.lt('created_at', before)
    return (check(await q.order('created_at', { ascending: false }).limit(PAGE)) || []).reverse()
  },
  async send(body, files, onProgress) {
    const photos = files.length ? await uploadReportPhotos(clientId, files, onProgress) : []
    // отправителя определяет база (chat_messages_guard), здесь он лишь для NOT NULL
    const row = check(await supabase.from('chat_messages').insert({ client_id: clientId, sender: 'client', body, photos })
      .select('id, sender, body, photos, source, created_at, read_at').single())
    pingChat()
    return row
  },
  async read(upto) { check(await supabase.rpc('chat_mark_read', { p_client: clientId, p_upto: upto })) },
  signedUrls,
})

// Сколько непрочитанных. Чужие чаты скрывает RLS.
async function unread(sender, clientId) {
  let q = supabase.from('chat_messages').select('id', { count: 'exact', head: true }).is('read_at', null).eq('sender', sender)
  if (clientId) q = q.eq('client_id', clientId)
  const { count } = await q
  return count || 0
}
export const unreadFor = clientId => unread('trainer', clientId)       // клиенту — от тренера
export const unreadFrom = clientId => unread('client', clientId)       // тренеру — от клиента или от всех сразу

// Переписка изменилась (отправили или прочитали) — счётчики и список обновятся сразу
export const announceChange = () => window.dispatchEvent(new Event(CHANGE_EVENT))

// Вызывать fn раз в ms, пока вкладка на экране, и сразу при возвращении на неё
export function usePoll(fn, ms) {
  useEffect(() => {
    if (!fn) return
    const run = () => { if (document.visibilityState === 'visible') fn() }
    run()
    const t = setInterval(run, ms)
    document.addEventListener('visibilitychange', run)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', run) }
  }, [fn, ms])
}

// fetcher — стабильная функция () => Promise<number> или null
export function useUnread(fetcher) {
  const [n, setN] = useState(0)
  const load = useCallback(() => { fetcher?.().then(setN).catch(() => {}) }, [fetcher])
  usePoll(fetcher ? load : null, 30000)
  useEffect(() => {
    window.addEventListener(CHANGE_EVENT, load)
    return () => window.removeEventListener(CHANGE_EVENT, load)
  }, [load])
  return fetcher ? n : 0
}
