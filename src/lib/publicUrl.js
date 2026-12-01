// src/lib/publicUrl.js
//
// Публичный адрес CRM для ссылок, которые отправляются людям.
// window.location.origin нельзя: в приложении для iOS/Android (Capacitor)
// это capacitor://localhost или http://localhost — такие ссылки
// в Telegram приходят обычным текстом и никуда не ведут.
export const PUBLIC_URL = (process.env.REACT_APP_PUBLIC_URL || 'https://voronovskiy-lab-crm.vercel.app').replace(/\/+$/, '')

// Инструкция для новых тренеров (Google Docs)
export const TRAINER_GUIDE_URL = 'https://docs.google.com/document/d/1swj5UJcYIHrrHxNeUb2YpnGy_2p_kvAtJmoHJMSkS4g/edit?usp=sharing'

// Инструкция для клиентов (Google Docs) — уходит вместе с доступом в кабинет
export const CLIENT_GUIDE_URL = 'https://docs.google.com/document/d/1JGd8jAtOvqdjo0R4CkcmGPIilwyUeUcjm4g5A3pr1fs/edit?usp=sharing'
