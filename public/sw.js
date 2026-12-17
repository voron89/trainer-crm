/*
 * Trainer CRM — Service Worker
 *
 * Стратегия выбрана так, чтобы повторить старую проблему было нельзя:
 * навигация всегда идёт в сеть первой, кеш index.html служит только
 * офлайн-запасом. Поэтому новый деплой виден сразу, без «залипшей» версии.
 *
 * Меняете логику — поднимите SW_VERSION, старые кеши подчистятся сами.
 */

const SW_VERSION = 'v3'
const CACHE = `trainer-crm-${SW_VERSION}`
const OFFLINE_URL = '/index.html'

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([OFFLINE_URL])))
  self.skipWaiting()
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET') return

  let url
  try {
    url = new URL(request.url)
  } catch (e) {
    return
  }

  // Чужие домены и Supabase не трогаем вообще: данные клиентов не кешируются
  if (url.origin !== self.location.origin) return
  if (url.hostname.indexOf('supabase') !== -1) return

  // Команда для iPhone: скачивание через воркер портит имя файла (Safari сохраняет .html)
  // и затирает офлайн-копию index.html. Пусть браузер качает сам.
  if (url.pathname.endsWith('.shortcut')) return

  // Навигация: сеть первая, кеш — только когда сети нет
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          const clone = response.clone()
          caches.open(CACHE).then(cache => cache.put(OFFLINE_URL, clone))
          return response
        })
        .catch(() => caches.match(OFFLINE_URL))
    )
    return
  }

  // Собранная статика с хешем в имени неизменна — отдаём из кеша
  if (url.pathname.indexOf('/static/') === 0) {
    event.respondWith(
      caches.match(request).then(cached => {
        if (cached) return cached
        return fetch(request).then(response => {
          if (response.ok) {
            const clone = response.clone()
            caches.open(CACHE).then(cache => cache.put(request, clone))
          }
          return response
        })
      })
    )
    return
  }

  // Остальное своё: отдаём кеш сразу, обновляем в фоне
  event.respondWith(
    caches.match(request).then(cached => {
      const network = fetch(request)
        .then(response => {
          if (response.ok) {
            const clone = response.clone()
            caches.open(CACHE).then(cache => cache.put(request, clone))
          }
          return response
        })
        .catch(() => cached)
      return cached || network
    })
  )
})
