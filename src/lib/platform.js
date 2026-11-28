// src/lib/platform.js
// Одна точка правды: работаем внутри нативной оболочки или в браузере.
// Capacitor кладёт в window.Capacitor свой объект — по нему и определяем,
// чтобы не тянуть @capacitor/core в веб-сборку.

export function isNative() {
  const cap = typeof window !== 'undefined' ? window.Capacitor : null
  if (!cap) return false
  return typeof cap.isNativePlatform === 'function'
    ? cap.isNativePlatform()
    : Boolean(cap.isNative)
}

export function platform() {
  const cap = typeof window !== 'undefined' ? window.Capacitor : null
  if (!cap) return 'web'
  return typeof cap.getPlatform === 'function' ? cap.getPlatform() : 'web'
}
