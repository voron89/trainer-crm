// src/components/auth/BiometricGate.js
//
// Экран поверх приложения, пока владелец не подтвердил личность.
// Данные под ним не рендерятся — важно, чтобы содержимое не мелькало
// в переключателе приложений iOS.

import { useEffect, useState } from 'react'
import { ScanFace, LogOut } from 'lucide-react'

export default function BiometricGate({ onUnlock, onSignOut, children, locked }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function attempt() {
    setBusy(true)
    setFailed(false)
    const ok = await onUnlock()
    if (!ok) setFailed(true)
    setBusy(false)
  }

  // Первую попытку запускаем сами: системный диалог появляется сразу,
  // как в банковских приложениях
  useEffect(() => {
    if (locked) attempt()
    // намеренно без полного списка зависимостей
  }, [locked])

  if (!locked) return children

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        background: 'var(--bg-primary)',
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        padding: 32, gap: 20, textAlign: 'center',
      }}
    >
      <div
        style={{
          width: 64, height: 64, borderRadius: 18,
          background: 'var(--accent-muted)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        <ScanFace size={30} color="var(--accent)" />
      </div>

      <div>
        <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 6 }}>
          Trainer CRM заблокирован
        </div>
        <p style={{ color: 'var(--text-secondary)', fontSize: 14, maxWidth: 300, lineHeight: 1.5 }}>
          {failed
            ? 'Подтвердить не удалось. Попробуйте ещё раз или войдите паролем.'
            : 'Подтвердите личность, чтобы открыть данные клиентов.'}
        </p>
      </div>

      <button className="btn btn-primary" onClick={attempt} disabled={busy}>
        {busy ? 'Ждём подтверждения…' : 'Разблокировать'}
      </button>

      {failed && (
        <button className="btn btn-ghost" onClick={onSignOut} style={{ fontSize: 13 }}>
          <LogOut size={15} /> Выйти и войти паролем
        </button>
      )}
    </div>
  )
}
