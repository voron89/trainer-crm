// src/registerSW.js
//
// Регистрация Service Worker. Заменяет прежний скрипт в index.html,
// который на каждой загрузке снимал регистрацию со всех SW.
//
// В Capacitor приложение работает по схеме capacitor:// и файлы уже лежат
// внутри бандла — там SW не нужен и не регистрируется.

let reloading = false

export function registerSW() {
  if (!('serviceWorker' in navigator)) return
  if (window.location.protocol === 'capacitor:') return
  if (process.env.NODE_ENV !== 'production') return

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .catch(err => console.error('SW registration failed:', err))
  })

  // Новая версия взяла управление — перезагружаем один раз,
  // чтобы пользователь не остался на старом бандле
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return
    reloading = true
    window.location.reload()
  })
}

// Аварийный выключатель: вызовите из консоли, если SW снова начнёт мешать
export async function unregisterSW() {
  if (!('serviceWorker' in navigator)) return
  const regs = await navigator.serviceWorker.getRegistrations()
  await Promise.all(regs.map(r => r.unregister()))
  const keys = await caches.keys()
  await Promise.all(keys.map(k => caches.delete(k)))
}
