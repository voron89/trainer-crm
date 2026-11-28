// src/components/clients/TelegramLinkButton.js
// Кнопка в карточке клиента: копирует ссылку на привязку к боту.
import { useState } from 'react'
import { Send, Check } from 'lucide-react'

const BOT = process.env.REACT_APP_TG_BOT_USERNAME

export function tgLink(prefix, code) {
  return BOT && code ? `https://t.me/${BOT}?start=${prefix}_${code}` : null
}

export default function TelegramLinkButton({ client }) {
  const [copied, setCopied] = useState(false)
  const link = tgLink('c', client.tg_link_code)
  const linked = !!client.telegram_chat_id

  if (!link) return null

  async function copy() {
    const text = `Подключись к моему боту — буду напоминать о тренировках: ${link}`
    try {
      if (navigator.share) await navigator.share({ text })
      else await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch (_) { /* пользователь закрыл окно «Поделиться» */ }
  }

  return (
    <button
      className="btn btn-secondary"
      onClick={copy}
      title={linked ? 'Клиент уже в боте. Ссылка нужна, если он сменил аккаунт' : 'Отправьте ссылку клиенту'}
      style={{ fontSize: 13, color: linked ? 'var(--success)' : undefined }}
    >
      {copied ? <Check size={14} /> : <Send size={14} />}
      {copied ? 'Скопировано' : linked ? 'В боте ✓' : 'Ссылка на бота'}
    </button>
  )
}
