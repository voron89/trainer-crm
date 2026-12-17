// src/pages/ChatsPage.js — переписка тренера со всеми клиентами
// Адрес /chats?c=<id клиента>: на телефоне так же работает кнопка «назад».
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { chatApi, usePoll } from '../lib/chat'
import Chat from '../components/chat/Chat'

const when = iso => {
  const d = new Date(iso)
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })
}

export function TrainerChat({ clientId, reachable = true }) {
  const api = useMemo(() => chatApi(clientId), [clientId])
  return <>
    {!reachable && <p className="cht-note">У клиента пока нет ни входа в кабинет, ни бота, поэтому он не увидит сообщение. Выдайте доступ или отправьте ссылку на бота из карточки.</p>}
    <Chat key={clientId} api={api} me="trainer" empty="Сообщений пока нет. Напишите первым: клиент увидит сообщение в кабинете и в Telegram, если подключил бота." />
  </>
}

export default function ChatsPage() {
  const [params, setParams] = useSearchParams()
  const current = params.get('c')
  const [threads, setThreads] = useState(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc('chat_threads')
    if (e) setError('Чаты не загрузились. Проверьте интернет.')
    else { setThreads(data || []); setError('') }
  }, [])
  usePoll(load, 15000)
  // Отправили или прочитали — список обновляется сразу
  useEffect(() => { window.addEventListener('chat-change', load); return () => window.removeEventListener('chat-change', load) }, [load])

  const q = search.trim().toLowerCase()
  // Без переписки показываем только активных; остальных можно найти поиском
  const list = (threads || []).filter(t => (q ? t.full_name.toLowerCase().includes(q) : t.last_at || t.status === 'active'))
  const open = threads?.find(t => t.client_id === current)

  return <div className="page-container">
    <div className="page-header"><h1 className="page-title">Чат</h1></div>
    <div className={`cht ${open ? 'open' : ''}`}>
      <div className="cht-list">
        <input className="form-input" placeholder="Найти клиента" aria-label="Найти клиента" value={search} onChange={e => setSearch(e.target.value)} />
        {error && <p className="ch-err" role="alert">{error}</p>}
        <div>{list.map(t => <button key={t.client_id} className={`cht-item ${t.client_id === current ? 'on' : ''}`} onClick={() => setParams({ c: t.client_id })}>
          <span><b>{t.full_name}</b><small>{!t.last_at ? 'Нет сообщений' : `${t.last_sender === 'trainer' ? 'Вы: ' : ''}${t.last_body || (t.last_photos > 1 ? `Фото: ${t.last_photos}` : 'Фото')}`}</small></span>
          <em>{t.last_at && <time>{when(t.last_at)}</time>}{t.unread > 0 && <i className="ch-badge" style={{ fontStyle: 'normal' }}>{t.unread}</i>}</em>
        </button>)}
        {threads && !list.length && <p className="cht-note">{q ? 'Никого не нашли.' : 'Здесь появятся ваши клиенты.'}</p>}</div>
      </div>
      <div className="cht-main">
        {open ? <>
          <div className="cht-head"><button className="btn-icon cht-back" onClick={() => setParams({})} aria-label="К списку чатов"><ArrowLeft size={16} /></button><Link to={`/clients/${open.client_id}`}>{open.full_name}</Link></div>
          <TrainerChat clientId={open.client_id} reachable={open.has_app || open.has_bot} />
        </> : <p className="ch-empty">{threads ? 'Выберите клиента слева.' : 'Загружаю…'}</p>}
      </div>
    </div>
  </div>
}
