// src/pages/ClientReportsPage.js
//
// Отчёты клиента на онлайн-ведении:
//   🍽 питание — фото (FatSecret, тарелка); за день один отчёт, фото дописываются
//   🏋️ тренировка — текст в обычном формате (👉🏻День / 📌Упражнение / вес х повторы)
// То же самое можно прислать боту в Telegram — попадёт сюда же.
import { useState, useEffect, useMemo, useRef } from 'react'
import { ImagePlus, Send, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { kyivToday, uploadReportPhotos, pingReports } from '../lib/reports'
import { parseReport } from '../lib/parseReport'
import ReportList from '../components/reports/ReportList'

const EXAMPLE = `👉🏻День 1 понедельник

📌Жим гантелей лежа
Разминка 15 на 10
Отказ
32х10,9,9
30х13,14,12

📌Бабочка
35 на 9,9,7`

export default function ClientReportsPage() {
  const { profile } = useAuth()
  const [client, setClient] = useState(undefined)
  const [tab, setTab] = useState('nutrition')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (!profile) return
    supabase.from('clients').select('id, full_name, client_type, telegram_chat_id').eq('profile_id', profile.id)
      .order('created_at', { ascending: false }).limit(1)
      .then(({ data }) => setClient(data?.[0] ?? null))
  }, [profile])

  if (client === undefined) return <div className="loading-spinner"><div className="spinner" /></div>
  if (!client) return <div className="page-container"><div className="empty-state"><p>Ваш аккаунт ещё не привязан тренером.</p></div></div>
  if (client.client_type !== 'online_coaching') {
    return <div className="page-container"><div className="empty-state"><p>Отчёты доступны клиентам на онлайн-ведении.</p></div></div>
  }

  const done = () => { setRefresh(x => x + 1); pingReports() }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Отчёты</h1>
          <p className="page-subtitle">Питание и тренировки — тренер увидит сразу</p>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
          <button className={tab === 'nutrition' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} onClick={() => setTab('nutrition')}>🍽 Питание</button>
          <button className={tab === 'workout' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} onClick={() => setTab('workout')}>🏋️ Тренировка</button>
        </div>
        {tab === 'nutrition' ? <NutritionForm client={client} onDone={done} /> : <WorkoutForm client={client} onDone={done} />}
        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 12, lineHeight: 1.5 }}>
          {client.telegram_chat_id
            ? 'Можно и через Telegram-бота: фото еды — в питание, текст тренировки с 📌 — в тренировки.'
            : 'Подключите Telegram-бота (ссылку даст тренер) — тогда отчёты можно присылать прямо туда.'}
        </p>
      </div>

      <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 10 }}>Мои отчёты</h3>
      <ReportList clientId={client.id} mode="client" refreshKey={refresh} />
    </div>
  )
}

function DateInput({ value, onChange }) {
  return (
    <input type="date" className="form-input" style={{ width: 170 }} value={value} max={kyivToday()}
      onChange={e => onChange(e.target.value || kyivToday())} />
  )
}

function NutritionForm({ client, onDone }) {
  const [date, setDate] = useState(kyivToday())
  const [files, setFiles] = useState([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')
  const input = useRef(null)
  const previews = useMemo(() => files.map(f => URL.createObjectURL(f)), [files])
  useEffect(() => () => previews.forEach(u => URL.revokeObjectURL(u)), [previews])

  async function submit() {
    setError(''); setOk('')
    try {
      setBusy('Загружаю фото…')
      const paths = await uploadReportPhotos(client.id, files, (i, n) => setBusy(`Загружаю фото ${i}/${n}…`))
      setBusy('Сохраняю…')
      const { error: e } = await supabase.rpc('add_nutrition_photos', {
        p_client: client.id, p_paths: paths, p_text: text.trim() || null, p_date: date,
      })
      if (e) throw e
      setFiles([]); setText(''); setOk('Отчёт отправлен ✓')
      onDone()
    } catch (e) {
      setError('Не получилось: ' + (e.message || e))
    }
    setBusy('')
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <DateInput value={date} onChange={setDate} />
        <button className="btn btn-secondary" onClick={() => input.current?.click()}><ImagePlus size={15} /> Добавить фото</button>
        <input ref={input} type="file" accept="image/*" multiple hidden
          onChange={e => { setFiles(f => [...f, ...Array.from(e.target.files || [])].slice(0, 20)); e.target.value = '' }} />
      </div>
      {files.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(80px, 1fr))', gap: 6, marginBottom: 10 }}>
          {previews.map((u, i) => (
            <div key={u} style={{ position: 'relative' }}>
              <img src={u} alt="" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 6 }} />
              <button className="btn-icon" onClick={() => setFiles(f => f.filter((_, j) => j !== i))}
                style={{ position: 'absolute', top: 2, right: 2, width: 22, height: 22, background: 'rgba(0,0,0,0.6)' }}><X size={12} /></button>
            </div>
          ))}
        </div>
      )}
      <textarea className="form-input" rows={2} placeholder="Комментарий (необязательно): самочувствие, срывы, вопросы"
        value={text} onChange={e => setText(e.target.value)} style={{ marginBottom: 10, resize: 'vertical' }} />
      <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
        Скриншоты из FatSecret или фото еды. Всё за один день собирается в один отчёт.
      </p>
      {error && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{error}</div>}
      {ok && !busy && <div style={{ color: 'var(--success)', fontSize: 13, marginBottom: 8 }}>{ok}</div>}
      <button className="btn btn-primary" disabled={!!busy || !files.length} onClick={submit}>
        <Send size={15} /> {busy || 'Отправить'}
      </button>
    </div>
  )
}

function WorkoutForm({ client, onDone }) {
  const [date, setDate] = useState(kyivToday())
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')
  const parsed = useMemo(() => parseReport(text), [text])
  const exCount = parsed.reduce((a, d) => a + d.exercises.length, 0)

  async function submit() {
    setError(''); setOk(''); setBusy(true)
    const { error: e } = await supabase.from('client_reports').insert({
      client_id: client.id, trainer_id: client.id, kind: 'workout', report_date: date, text: text.trim(),
    })
    setBusy(false)
    if (e) { setError('Не получилось: ' + e.message); return }
    setText(''); setOk('Отчёт отправлен ✓')
    onDone()
  }

  return (
    <div>
      <div style={{ marginBottom: 10 }}><DateInput value={date} onChange={setDate} /></div>
      <textarea className="form-input" rows={10} placeholder={EXAMPLE}
        value={text} onChange={e => setText(e.target.value)} style={{ marginBottom: 8, resize: 'vertical', fontSize: 13 }} />
      <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.5 }}>
        {text.trim()
          ? (exCount ? `Распознано: ${parsed.length > 1 ? `${parsed.length} дн., ` : ''}${exCount} упражн. Можно отправлять.`
                     : 'Пока не вижу упражнений. Отметьте каждое 📌 и пишите «вес х повторы».')
          : 'Вставьте отчёт как обычно: 👉🏻День, 📌упражнение, «вес х повторы,повторы». Можно сразу несколько дней.'}
      </p>
      {error && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{error}</div>}
      {ok && <div style={{ color: 'var(--success)', fontSize: 13, marginBottom: 8 }}>{ok}</div>}
      <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={submit}>
        <Send size={15} /> {busy ? 'Отправляю…' : 'Отправить'}
      </button>
    </div>
  )
}
