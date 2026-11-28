// src/hooks/usePushNotifications.js
//
// Регистрация устройства в APNs и сохранение токена в push_tokens.
// В браузере ничего не делает: плагина нет, hook просто выходит.

import { useEffect, useCallback, useState } from 'react'
import { supabase } from '../lib/supabase'
import { isNative } from '../lib/platform'

export function usePushNotifications(user, onNavigate) {
  const [permission, setPermission] = useState('unknown')

  const register = useCallback(async () => {
    if (!isNative() || !user) return 'unavailable'

    const { PushNotifications } = await import('@capacitor/push-notifications')

    let status = await PushNotifications.checkPermissions()
    if (status.receive === 'prompt' || status.receive === 'prompt-with-rationale') {
      status = await PushNotifications.requestPermissions()
    }

    setPermission(status.receive)
    if (status.receive !== 'granted') return status.receive

    await PushNotifications.register()
    return 'granted'
  }, [user])

  useEffect(() => {
    if (!isNative() || !user) return

    let listeners = []

    ;(async () => {
      const { PushNotifications } = await import('@capacitor/push-notifications')

      // Устройство получило токен — кладём в базу.
      // upsert по token: переустановка приложения выдаёт новый токен,
      // а один и тот же токен может достаться другому аккаунту на том же телефоне.
      listeners.push(
        await PushNotifications.addListener('registration', async ({ value }) => {
          await supabase.from('push_tokens').upsert(
            {
              user_id: user.id,
              token: value,
              platform: 'ios',
              last_seen_at: new Date().toISOString(),
            },
            { onConflict: 'token' },
          )
        }),
      )

      listeners.push(
        await PushNotifications.addListener('registrationError', err => {
          console.error('APNs registration error:', err)
        }),
      )

      // Тап по уведомлению — открываем нужный экран
      listeners.push(
        await PushNotifications.addListener('pushNotificationActionPerformed', action => {
          const route = action?.notification?.data?.route
          if (route && onNavigate) onNavigate(route)
        }),
      )

      const status = await PushNotifications.checkPermissions()
      setPermission(status.receive)
      if (status.receive === 'granted') await PushNotifications.register()
    })()

    return () => {
      listeners.forEach(l => l?.remove?.())
      listeners = []
    }
  }, [user, onNavigate])

  // Выход из аккаунта: токен этого устройства убираем,
  // иначе следующий владелец телефона получит чужие уведомления
  const unregister = useCallback(async () => {
    if (!isNative() || !user) return
    try {
      const { PushNotifications } = await import('@capacitor/push-notifications')
      await PushNotifications.removeAllListeners()
      await supabase.from('push_tokens').delete().eq('user_id', user.id)
    } catch (e) {
      console.error('push unregister failed:', e)
    }
  }, [user])

  return { permission, register, unregister, available: isNative() }
}
