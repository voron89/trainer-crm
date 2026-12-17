// src/coaching/ChatPage.js — чат клиента с тренером
import { useCoaching } from './store'
import Chat from '../components/chat/Chat'

export default function ChatPage() {
  const c = useCoaching()
  return <div className="vl-page vl-chat"><h1>Чат с тренером</h1>
    <section className="vl-card"><Chat key={c.client.id} api={c.chat} me="client" empty="Напишите первым: вопрос по тренировке, питанию или переносу занятия. Можно приложить фото." /></section>
  </div>
}
