// supabase/functions/_shared/apns.ts
//
// Отправка пушей в Apple Push Notification service.
// Токен-авторизация (.p8 ключ), а не сертификаты: ключ не истекает,
// один на все приложения команды.
//
// Секреты — в переменных окружения функции:
//   supabase secrets set APNS_KEY_ID=ABC123DEFG
//   supabase secrets set APNS_TEAM_ID=DEF456GHIJ
//   supabase secrets set APNS_BUNDLE_ID=com.voronovskiylab.trainercrm
//   supabase secrets set APNS_ENV=sandbox          # production после релиза
//   supabase secrets set APNS_PRIVATE_KEY="$(cat AuthKey_ABC123DEFG.p8)"
//
// .p8 скачивается один раз в Apple Developer → Keys → «+» → Apple Push
// Notifications service. Второй раз его не выдадут, сохраните надёжно.

const KEY_ID = Deno.env.get('APNS_KEY_ID') ?? ''
const TEAM_ID = Deno.env.get('APNS_TEAM_ID') ?? ''
const BUNDLE_ID = Deno.env.get('APNS_BUNDLE_ID') ?? ''
const PRIVATE_KEY = Deno.env.get('APNS_PRIVATE_KEY') ?? ''
const APNS_HOST = Deno.env.get('APNS_ENV') === 'production'
  ? 'https://api.push.apple.com'
  : 'https://api.sandbox.push.apple.com'

export const apnsConfigured = Boolean(KEY_ID && TEAM_ID && BUNDLE_ID && PRIVATE_KEY)

// ── JWT ES256 ────────────────────────────────────────────────

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlJson(obj: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(obj)))
}

function pemToDer(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '')
  const raw = atob(body)
  const der = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i)
  return der
}

// Apple принимает токен до часа; берём запас и обновляем раз в 40 минут
let cached: { token: string; issuedAt: number } | null = null

async function providerToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  if (cached && now - cached.issuedAt < 40 * 60) return cached.token

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(PRIVATE_KEY),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )

  const header = b64urlJson({ alg: 'ES256', kid: KEY_ID })
  const payload = b64urlJson({ iss: TEAM_ID, iat: now })
  const signingInput = `${header}.${payload}`

  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(signingInput),
  )

  const token = `${signingInput}.${b64url(new Uint8Array(signature))}`
  cached = { token, issuedAt: now }
  return token
}

// ── Отправка ─────────────────────────────────────────────────

export interface PushPayload {
  title: string
  body: string
  /** Куда открыть приложение по тапу, например '/schedule' */
  route?: string
  /** Число на бейдже иконки. 0 — снять бейдж */
  badge?: number
  sound?: string
}

export interface PushResult {
  sent: number
  /** Токены, которые Apple отклонила навсегда — их надо удалить из базы */
  dead: string[]
}

async function sendOne(deviceToken: string, payload: PushPayload, jwt: string) {
  const res = await fetch(`${APNS_HOST}/3/device/${deviceToken}`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${jwt}`,
      'apns-topic': BUNDLE_ID,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      aps: {
        alert: { title: payload.title, body: payload.body },
        sound: payload.sound ?? 'default',
        ...(payload.badge !== undefined ? { badge: payload.badge } : {}),
      },
      route: payload.route ?? '/',
    }),
  })

  if (res.ok) return { ok: true, dead: false }

  const text = await res.text().catch(() => '')
  let reason = ''
  try {
    reason = JSON.parse(text).reason ?? ''
  } catch (_) { /* Apple не всегда отвечает JSON */ }

  // Устройство больше не принимает пуши: приложение удалено или токен протух
  const dead = res.status === 410 ||
    reason === 'BadDeviceToken' ||
    reason === 'Unregistered' ||
    reason === 'DeviceTokenNotForTopic'

  if (!dead) console.error(`APNs ${res.status} ${reason || text}`)
  return { ok: false, dead }
}

/**
 * Шлёт один и тот же пуш на список устройств.
 * Если ключи не настроены — тихо возвращает нули, чтобы Telegram-канал
 * продолжал работать и на дев-окружении без APNs.
 */
export async function sendPush(
  deviceTokens: string[],
  payload: PushPayload,
): Promise<PushResult> {
  if (!apnsConfigured || deviceTokens.length === 0) return { sent: 0, dead: [] }

  let jwt: string
  try {
    jwt = await providerToken()
  } catch (e) {
    console.error('APNs: не удалось подписать токен провайдера', e)
    return { sent: 0, dead: [] }
  }

  const results = await Promise.all(
    deviceTokens.map(async t => ({ token: t, ...(await sendOne(t, payload, jwt)) })),
  )

  return {
    sent: results.filter(r => r.ok).length,
    dead: results.filter(r => r.dead).map(r => r.token),
  }
}
