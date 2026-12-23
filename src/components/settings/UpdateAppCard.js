// src/components/settings/UpdateAppCard.js
//
// «Обновить приложение»: проверяет, есть ли на сайте новая версия, и
// перезагружает CRM без кеша. Нужна для иконки на экране «Домой» —
// там нет кнопки «обновить страницу», и старая версия может задержаться.
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'

// Имя собранного бандла (main.<хеш>.js) — по нему видно, какая версия открыта
const bundleOf = html => (html.match(/static\/js\/(main\.[0-9a-f]+)\.js/) || [])[1] || null
const currentBundle = () =>
  bundleOf([...document.scripts].map(s => s.src).find(s => /\/static\/js\/main\./.test(s)) || '')

async function hardReload() {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations()
      await Promise.all(regs.map(r => r.update().catch(() => {})))
    }
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map(k => caches.delete(k)))
    }
  } catch (_) { /* перезагрузка всё равно поможет */ }
  const url = new URL(window.location.href)
  url.searchParams.set('v', Date.now().toString(36))
  window.location.replace(url.toString())
}

export default function UpdateAppCard() {
  const [state, setState] = useState('idle') // idle | checking | latest | updating | error
  const native = window.location.protocol === 'capacitor:'
  const version = currentBundle()

  async function check() {
    setState('checking')
    try {
      const html = await fetch(`/index.html?check=${Date.now()}`, { cache: 'no-store' }).then(r => r.text())
      const latest = bundleOf(html)
      if (latest && version && latest === version) { setState('latest'); return }
      setState('updating')
      await hardReload()
    } catch (_) {
      setState('error')
    }
  }

  const text = {
    idle: 'Если что-то выглядит по-старому — нажмите, CRM загрузит последнюю версию.',
    checking: 'Проверяю…',
    latest: 'У вас последняя версия.',
    updating: 'Загружаю новую версию…',
    error: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.',
  }[state]

  if (native) return null // в приложении из App Store версия обновляется через магазин

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <RefreshCw size={17} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Обновить приложение</div>
          <div style={{ fontSize: 12, color: state === 'error' ? 'var(--danger)' : 'var(--text-muted)', marginTop: 2, lineHeight: 1.45 }}>{text}</div>
        </div>
        <button className="btn btn-secondary btn-sm" disabled={state === 'checking' || state === 'updating'}
          onClick={state === 'latest' ? hardReload : check}>
          <RefreshCw size={14} /> {state === 'latest' ? 'Перезагрузить' : 'Обновить'}
        </button>
      </div>
      {version && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8 }}>Версия: {version.replace('main.', '')}</div>}
    </div>
  )
}
