// src/hooks/useBiometricLock.js
//
// Face ID / Touch ID как замок на уже открытой сессии.
//
// Важно, чем это НЕ является: биометрия не заменяет пароль и ничего
// не расшифровывает. Сессия Supabase живёт как обычно, а замок просто
// закрывает интерфейс, пока владелец не подтвердит, что это он.
// Для базы с телефонами и замерами чужих людей этого достаточно,
// и именно так это описано пользователю в настройках.

import { useState, useEffect, useCallback, useRef } from 'react'
import { isNative } from '../lib/platform'

const ENABLED_KEY = 'trainercrm.biometric.enabled'
// Сколько приложение может пробыть в фоне, прежде чем снова запросит палец
const GRACE_MS = 60 * 1000

async function plugin() {
  const mod = await import('capacitor-native-biometric')
  return mod.NativeBiometric
}

export function useBiometricLock(hasSession) {
  const [available, setAvailable] = useState(false)
  const [enabled, setEnabled] = useState(
    () => localStorage.getItem(ENABLED_KEY) === '1',
  )
  const [locked, setLocked] = useState(false)
  const backgroundedAt = useRef(null)

  // Есть ли на устройстве биометрия и настроена ли она
  useEffect(() => {
    if (!isNative()) return
    let cancelled = false
    ;(async () => {
      try {
        const NativeBiometric = await plugin()
        const result = await NativeBiometric.isAvailable()
        if (!cancelled) setAvailable(Boolean(result?.isAvailable))
      } catch (e) {
        if (!cancelled) setAvailable(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const verify = useCallback(async () => {
    try {
      const NativeBiometric = await plugin()
      await NativeBiometric.verifyIdentity({
        reason: 'Подтвердите, что это вы',
        title: 'Trainer CRM',
        subtitle: 'Доступ к данным клиентов',
        description: '',
      })
      return true
    } catch (e) {
      // Пользователь отменил или не совпало — остаёмся под замком
      return false
    }
  }, [])

  const unlock = useCallback(async () => {
    const ok = await verify()
    if (ok) setLocked(false)
    return ok
  }, [verify])

  // Включение требует успешной проверки прямо сейчас:
  // иначе можно запереть себя на телефоне, где палец не читается
  const enable = useCallback(async () => {
    const ok = await verify()
    if (ok) {
      localStorage.setItem(ENABLED_KEY, '1')
      setEnabled(true)
    }
    return ok
  }, [verify])

  const disable = useCallback(() => {
    localStorage.removeItem(ENABLED_KEY)
    setEnabled(false)
    setLocked(false)
  }, [])

  // Запираем при запуске
  useEffect(() => {
    if (isNative() && enabled && hasSession) setLocked(true)
    // намеренно без полного списка зависимостей
  }, [enabled, hasSession])

  // и при возврате из фона, если отсутствовали дольше GRACE_MS
  useEffect(() => {
    if (!isNative() || !enabled || !hasSession) return

    function onVisibility() {
      if (document.hidden) {
        backgroundedAt.current = Date.now()
        return
      }
      const away = Date.now() - (backgroundedAt.current ?? Date.now())
      if (away > GRACE_MS) setLocked(true)
    }

    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [enabled, hasSession])

  return { available: available && isNative(), enabled, locked, enable, disable, unlock }
}
