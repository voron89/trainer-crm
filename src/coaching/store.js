// src/coaching/store.js
//
// Данные кабинета клиента: одна загрузка на сессию, дальше экраны
// читают общий контекст. В демо вместо Supabase подставляется demoApi.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { uploadReportPhotos, signedUrls, pingReports, REPORTS_BUCKET } from '../lib/reports'
import { chatApi, unreadFor, useUnread } from '../lib/chat'
import { useAuth } from '../hooks/useAuth'
import { DEFAULT_TARGETS, addDays, allWorkouts, today } from './model'

const Ctx = createContext(null)
export const useCoaching = () => useContext(Ctx)

// Миграция 14 ещё не применена: таблиц нет — остальной кабинет должен работать
const noTable = e => e && (e.code === '42P01' || e.code === 'PGRST205' || /could not find the table|does not exist/i.test(e.message || ''))
const check = ({ data, error }) => { if (error) throw error; return data }

const liveApi = {
  async findClient(profileId) {
    const rows = check(await supabase.from('clients').select('*').eq('profile_id', profileId)
      .order('created_at', { ascending: false }).limit(1))
    return rows?.[0] ?? null
  },
  async load(id) {
    const [programs, reports, payments, daily, targets, health, sessions] = await Promise.all([
      supabase.from('training_programs').select('*, workouts(*, exercises(*, exercise_sets(*)))').eq('client_id', id),
      supabase.from('client_reports').select('*').eq('client_id', id).order('report_date', { ascending: false }).order('created_at', { ascending: false }).limit(300),
      supabase.from('payments').select('*').eq('client_id', id).order('payment_date', { ascending: false }),
      supabase.from('client_daily').select('*').eq('client_id', id).gte('day', addDays(today(), -365)).order('day'),
      supabase.from('client_targets').select('*').eq('client_id', id).maybeSingle(),
      supabase.from('client_health_links').select('created_at, last_sync_at').eq('client_id', id).maybeSingle(),
      supabase.from('schedule').select('id, scheduled_at, duration_minutes, status, client_response').eq('client_id', id).order('scheduled_at', { ascending: false }),
    ])
    const dailyReady = !noTable(daily.error) && !noTable(targets.error)
    return {
      programs: check(programs) || [], reports: check(reports) || [], payments: check(payments) || [], sessions: check(sessions) || [],
      daily: dailyReady ? check(daily) || [] : [], targets: dailyReady ? check(targets) : null, dailyReady,
      // подключение «Здоровья» — необязательная часть: его сбой не должен ронять кабинет
      health: health.data || null, healthReady: dailyReady && !health.error,
    }
  },
  async reports(id) {
    return check(await supabase.from('client_reports').select('*').eq('client_id', id)
      .order('report_date', { ascending: false }).order('created_at', { ascending: false }).limit(300)) || []
  },
  async saveDaily(id, day, patch) {
    return check(await supabase.from('client_daily')
      .upsert({ client_id: id, day, ...patch, updated_at: new Date().toISOString() }, { onConflict: 'client_id,day' }).select().single())
  },
  async health(id) {
    const [link, daily] = await Promise.all([
      supabase.from('client_health_links').select('created_at, last_sync_at').eq('client_id', id).maybeSingle(),
      supabase.from('client_daily').select('*').eq('client_id', id).gte('day', addDays(today(), -365)).order('day'),
    ])
    return { health: check(link), daily: check(daily) || [] }
  },
  async connectHealth(id) { return check(await supabase.rpc('health_connect', { p_client: id })) },
  async disconnectHealth(id) { check(await supabase.from('client_health_links').delete().eq('client_id', id)) },
  async addWorkout(id, date, text) {
    // trainer_id подставит триггер client_reports_guard
    check(await supabase.from('client_reports').insert({ client_id: id, trainer_id: id, kind: 'workout', report_date: date, text }))
    pingReports()
  },
  async addNutrition(id, date, paths, text) {
    check(await supabase.rpc('add_nutrition_photos', { p_client: id, p_paths: paths, p_text: text || null, p_date: date }))
    pingReports()
  },
  async deleteReport(r) {
    check(await supabase.from('client_reports').delete().eq('id', r.id))
    if (r.photos?.length) await supabase.storage.from(REPORTS_BUCKET).remove(r.photos)
  },
  upload: uploadReportPhotos,
  signedUrls,
  chat: chatApi,
  unread: unreadFor,
}

const ACCENT_KEY = 'vl-accent'
export const ACCENTS = [
  { id: 'terra', label: 'Терракот', a: '#E26943', b: '#F7976F', ink: '#1C0B04' },
  { id: 'lime', label: 'Лайм', a: '#9BD31C', b: '#C8F45C', ink: '#111A00' },
  { id: 'gold', label: 'Золото', a: '#E0A526', b: '#F8CF6C', ink: '#1C1200' },
  { id: 'cyan', label: 'Бирюза', a: '#22B8CF', b: '#74E0EF', ink: '#00171B' },
  { id: 'violet', label: 'Фиалка', a: '#9D7BF0', b: '#C5B0FA', ink: '#100629' },
  { id: 'pink', label: 'Розовый', a: '#EE6AA7', b: '#FAA6CB', ink: '#26030F' },
]
export const ls = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v) } catch (_) { return d } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)) } catch (_) { /* приватный режим */ } },
}

export function LiveCoachingProvider({ children }) {
  const { profile } = useAuth()
  return <CoachingProvider api={liveApi} profile={profile?.role === 'client' ? profile : null}>{children}</CoachingProvider>
}

const EMPTY = { programs: [], reports: [], payments: [], sessions: [], daily: [], targets: null, dailyReady: true, health: null, healthReady: true }

export function CoachingProvider({ api, profile, children }) {
  const [client, setClient] = useState(undefined)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [accentId, setAccentId] = useState(() => ls.get(ACCENT_KEY, 'terra'))
  const [sheet, setSheet] = useState(null)      // открытая форма «Внести день»: дата
  const [toast, setToast] = useState('')
  const profileId = profile?.id

  const loadedAt = useRef(0)
  const load = useCallback(async quiet => {
    if (quiet !== true) setError('')
    try {
      const c = await api.findClient(profileId)
      if (c) setData({ ...EMPTY, ...(await api.load(c.id)) })
      setClient(c); loadedAt.current = Date.now()
    } catch (e) { if (quiet !== true) setError(e.message || String(e)) }
  }, [api, profileId])

  useEffect(() => {
    setClient(undefined); setData(null)
    if (profileId) load()
  }, [profileId, load])

  // Кабинет могли оставить открытым на дни, а расписание меняется:
  // вернулись к нему — тихо обновляем, но не чаще раза в 5 минут
  useEffect(() => {
    const on = () => { if (document.visibilityState === 'visible' && loadedAt.current && Date.now() - loadedAt.current > 3e5) { loadedAt.current = Date.now(); load(true) } }
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [load])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3200)
    return () => clearTimeout(t)
  }, [toast])

  const id = client?.id
  const actions = useMemo(() => {
    const refreshReports = async () => {
      const reports = await api.reports(id)
      setData(d => ({ ...d, reports }))
    }
    return {
      // Показываем сразу; если сервер отказал — возвращаем как было
      async saveDaily(day, patch) {
        let before
        const put = row => setData(d => ({ ...d, daily: [...d.daily.filter(x => x.day !== day), ...(row ? [row] : [])].sort((a, b) => (a.day < b.day ? -1 : 1)) }))
        setData(d => {
          before = d.daily.find(x => x.day === day)
          const row = { client_id: id, day, photos: [], ...before, ...patch }
          return { ...d, daily: [...d.daily.filter(x => x.day !== day), row].sort((a, b) => (a.day < b.day ? -1 : 1)) }
        })
        try { await api.saveDaily(id, day, patch) } catch (e) { put(before); throw e }
      },
      async refreshHealth() {
        const fresh = await api.health(id)
        setData(d => ({ ...d, ...fresh }))
        return fresh.health
      },
      async connectHealth() {
        const code = await api.connectHealth(id)
        setData(d => ({ ...d, health: { created_at: new Date().toISOString(), last_sync_at: null } }))
        return code
      },
      async disconnectHealth() { await api.disconnectHealth(id); setData(d => ({ ...d, health: null })) },
      async addWorkout(date, text) { await api.addWorkout(id, date, text); await refreshReports() },
      async addNutrition(date, files, text, onProgress) {
        const paths = await api.upload(id, files, onProgress)
        await api.addNutrition(id, date, paths, text)
        await refreshReports()
      },
      upload: (files, onProgress) => api.upload(id, files, onProgress),
      async deleteReport(r) { await api.deleteReport(r); await refreshReports() },
    }
  }, [api, id])

  const chat = useMemo(() => (id ? api.chat(id) : null), [api, id])
  const unread = useUnread(useMemo(() => (id ? () => api.unread(id) : null), [api, id]))

  const accent = ACCENTS.find(a => a.id === accentId) || ACCENTS[0]
  const value = {
    profile, client, error, reload: load,
    // зал и онлайн-тренировки: занятия по расписанию и пакеты; на ведении — помесячная оплата
    hasSessions: Boolean(client) && client.client_type !== 'online_coaching',
    loading: Boolean(profileId) && client === undefined && !error,
    ...(data || EMPTY),
    workouts: useMemo(() => allWorkouts((data?.programs || []).filter(p => p.is_active)), [data?.programs]),
    targets: useMemo(() => {
      const t = { ...DEFAULT_TARGETS }
      Object.entries(data?.targets || {}).forEach(([k, v]) => { if (v != null) t[k] = v })
      return t
    }, [data?.targets]),
    ...actions, chat, unread, signedUrls: api.signedUrls, demo: Boolean(api.demo),
    accent, setAccent: a => { setAccentId(a); ls.set(ACCENT_KEY, a) },
    sheet, openSheet: day => setSheet(day || today()), closeSheet: () => setSheet(null),
    toast, notify: setToast,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

// Временные ссылки на приватные фото
export function usePhotoUrls(paths) {
  const { signedUrls: sign } = useCoaching()
  const [urls, setUrls] = useState({})
  const key = paths.join('|')
  useEffect(() => {
    let live = true
    if (key) sign(key.split('|')).then(u => live && setUrls(u)).catch(() => {})
    return () => { live = false }
  }, [key, sign])
  return urls
}
