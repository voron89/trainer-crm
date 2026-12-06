// src/lib/reports.js — общее для отчётов клиентов (миграция 11)
import { supabase } from './supabase'

export const REPORTS_BUCKET = 'client-reports'

export const REPORT_KIND = {
  nutrition: { label: 'Питание', emoji: '🍽' },
  workout: { label: 'Тренировка', emoji: '🏋️' },
}

// Сегодня по Киеву, YYYY-MM-DD
export const kyivToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })

// Разбудить рассылку: тренер сразу получит уведомление, клиент — комментарий.
// Если не дойдёт — сработает плановый запуск раз в 10 минут.
export function pingReports() {
  const url = `${process.env.REACT_APP_SUPABASE_URL}/functions/v1/tg-cron?job=reports`
  fetch(url, { method: 'POST', mode: 'no-cors' }).catch(() => {})
}

// Сжимаем фото до 1600 px по длинной стороне: быстрее грузится и меньше места
export async function compressImage(file, max = 1600, quality = 0.82) {
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bmp.width * k)
    canvas.height = Math.round(bmp.height * k)
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality))
    return blob ? { blob, ext: 'jpg', type: 'image/jpeg' } : null
  } catch (_) {
    return null
  }
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)

// Загрузка фото в папку клиента. Возвращает пути в бакете.
export async function uploadReportPhotos(clientId, files, onProgress) {
  const paths = []
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    const c = await compressImage(f)
    const ext = c?.ext || (f.name.split('.').pop() || 'jpg').toLowerCase()
    const path = `${clientId}/${kyivToday()}-${uid()}.${ext}`
    const { error } = await supabase.storage.from(REPORTS_BUCKET)
      .upload(path, c?.blob || f, { contentType: c?.type || f.type || 'image/jpeg', upsert: false })
    if (error) throw error
    paths.push(path)
    onProgress?.(i + 1, files.length)
  }
  return paths
}

// Временные ссылки на фото (час)
export async function signedUrls(paths) {
  if (!paths.length) return {}
  const { data } = await supabase.storage.from(REPORTS_BUCKET).createSignedUrls(paths, 3600)
  return Object.fromEntries((data || []).filter(x => x.signedUrl).map(x => [x.path, x.signedUrl]))
}
