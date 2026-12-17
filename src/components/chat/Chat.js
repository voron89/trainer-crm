// src/components/chat/Chat.js
//
// Переписка одного клиента с тренером. Один и тот же экран у обоих:
//   me="client" | "trainer" — чьи сообщения справа
//   api — chatApi(clientId) из lib/chat или его замена в демо (должен быть стабильным)
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, CheckCheck, ImagePlus, Send, X } from 'lucide-react'
import { MAX_PHOTOS, PAGE, announceChange, usePoll } from '../../lib/chat'
import './chat.css'

const day = iso => new Date(iso).toLocaleDateString('en-CA')
const time = iso => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
function dayLabel(iso) {
  const ago = Math.round((new Date(day(new Date()) + 'T12:00') - new Date(day(iso) + 'T12:00')) / 864e5)
  return ago === 0 ? 'Сегодня' : ago === 1 ? 'Вчера' : new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(ago > 300 && { year: 'numeric' }) })
}
// Ссылки (например, видео с техникой) делаем нажимаемыми
const withLinks = text => text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)])/g).map((s, i) => (i % 2 ? <a key={i} href={s} target="_blank" rel="noopener noreferrer">{s}</a> : s))

const merge = (a, b) => [...new Map([...a, ...b].map(m => [m.id, m])).values()].sort((x, y) => (x.created_at < y.created_at ? -1 : 1))

export default function Chat({ api, me, empty }) {
  const [list, setList] = useState(null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState('')
  const [urls, setUrls] = useState({})
  const [zoom, setZoom] = useState(null)
  const box = useRef(null)
  const stick = useRef(true)      // человек внизу ленты — держим его внизу
  const keep = useRef(null)       // высота до подгрузки старых: чтобы лента не прыгала
  const first = useRef(true)
  const readUpto = useRef('')

  const poll = useCallback(async () => {
    try {
      const rows = await api.list()
      if (first.current) { first.current = false; setMore(rows.length === PAGE) }
      setList(l => merge(l || [], rows)); setError('')
      const last = rows.filter(m => m.sender !== me && !m.read_at).pop()
      if (last && last.created_at > readUpto.current) {
        await api.read(last.created_at)
        readUpto.current = last.created_at
        announceChange()
      }
    } catch (e) { setError('Чат не загрузился. Проверьте интернет, попробуем ещё раз сами.') }
  }, [api, me])
  usePoll(poll, 5000)

  async function older() {
    try {
      const rows = await api.list(list[0].created_at)
      keep.current = box.current.scrollHeight
      setMore(rows.length === PAGE); setList(l => merge(rows, l))
    } catch (e) { setError('Не получилось загрузить старые сообщения.') }
  }

  const count = list?.length
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    if (keep.current != null) { el.scrollTop += el.scrollHeight - keep.current; keep.current = null }
    else if (stick.current) el.scrollTop = el.scrollHeight
  }, [count])

  // Ссылки на приватные фото: запрашиваем только для новых
  const missing = (list || []).flatMap(m => m.photos).filter(p => !urls[p]).join('|')
  useEffect(() => {
    if (!missing) return
    let live = true
    api.signedUrls(missing.split('|')).then(u => live && Object.keys(u).length && setUrls(o => ({ ...o, ...u }))).catch(() => {})
    return () => { live = false }
  }, [api, missing])

  async function send(text, files, onProgress) {
    const row = await api.send(text, files, onProgress)
    stick.current = true
    setList(l => merge(l || [], [row]))
    announceChange()
  }

  return <div className="ch">
    <div className="ch-feed" ref={box} tabIndex={0} role="log" aria-label="Сообщения"
      onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
      {more && <button className="ch-more" onClick={older}>Показать раньше</button>}
      {list && !list.length && <p className="ch-empty">{empty}</p>}
      {!list && !error && <p className="ch-empty">Загружаю…</p>}
      {(list || []).map((m, i) => {
        const mine = m.sender === me
        return <Fragment key={m.id}>
          {(i === 0 || day(list[i - 1].created_at) !== day(m.created_at)) && <p className="ch-day">{dayLabel(m.created_at)}</p>}
          <div className={`ch-msg ${mine ? 'mine' : ''}`}>
            {m.photos.length > 0 && <div className={`ch-photos ${m.photos.length > 1 ? 'many' : ''}`}>{m.photos.map(p => <button key={p} onClick={() => urls[p] && setZoom(urls[p])} aria-label="Открыть фото">
              {urls[p] && <img src={urls[p]} alt="Фото из чата" onLoad={() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight }} />}</button>)}</div>}
            {m.body && <p>{withLinks(m.body)}</p>}
            <small>{m.source === 'bot' && 'Telegram · '}{time(m.created_at)}{mine && (m.read_at ? <CheckCheck size={14} aria-label="прочитано" /> : <Check size={14} aria-label="отправлено" />)}</small>
          </div>
        </Fragment>
      })}
    </div>
    {error && <p className="ch-err" role="alert">{error}</p>}
    <Composer onSend={send} />
    {zoom && <div className="ch-zoom" onClick={() => setZoom(null)} role="button" tabIndex={0} aria-label="Закрыть фото" onKeyDown={e => e.key === 'Escape' && setZoom(null)} ref={el => el?.focus()}><img src={zoom} alt="" /></div>}
  </div>
}

function Composer({ onSend }) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const area = useRef(null), pick = useRef(null)
  const previews = useMemo(() => files.map(f => URL.createObjectURL(f)), [files])
  useEffect(() => () => previews.forEach(u => URL.revokeObjectURL(u)), [previews])
  useLayoutEffect(() => {
    const el = area.current
    el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight + 2, 150) + 'px'; el.style.overflowY = el.scrollHeight > 150 ? 'auto' : 'hidden'
  }, [text])

  async function submit(e) {
    e?.preventDefault()
    if (busy || (!text.trim() && !files.length)) return
    setBusy('Отправляю…'); setError('')
    try {
      await onSend(text.trim(), files, (i, n) => setBusy(`Фото ${i} из ${n}…`))
      setText(''); setFiles([])
    } catch (err) { setError('Не отправилось. Текст сохранён, попробуйте ещё раз.') }
    setBusy('')
    area.current?.focus()
  }
  function add(e) {
    const all = [...files, ...Array.from(e.target.files || []).filter(f => /^image\//.test(f.type))]
    setError(all.length > MAX_PHOTOS ? `За раз можно отправить до ${MAX_PHOTOS} фото.` : '')
    setFiles(all.slice(0, MAX_PHOTOS)); e.target.value = ''
  }
  // На компьютере Enter отправляет, на телефоне — перенос строки
  const key = e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) submit(e) }

  return <form className="ch-form" onSubmit={submit}>
    {files.length > 0 && <div className="ch-files">{previews.map((u, i) => <span key={u}><img src={u} alt="" />
      <button type="button" aria-label="Убрать фото" disabled={Boolean(busy)} onClick={() => setFiles(f => f.filter((_, j) => j !== i))}><X size={14} /></button></span>)}</div>}
    {(error || busy) && <p className={error ? 'ch-err' : 'ch-busy'} role="status">{error || busy}</p>}
    <div className="ch-row">
      <input ref={pick} type="file" accept="image/*" multiple hidden onChange={add} />
      <button type="button" className="ch-btn" onClick={() => pick.current.click()} disabled={Boolean(busy)} aria-label="Прикрепить фото"><ImagePlus size={20} /></button>
      <textarea ref={area} rows={1} maxLength={4000} value={text} readOnly={Boolean(busy)} placeholder="Сообщение" aria-label="Сообщение" onChange={e => setText(e.target.value)} onKeyDown={key} />
      <button className="ch-btn send" disabled={Boolean(busy) || (!text.trim() && !files.length)} aria-label="Отправить"><Send size={19} /></button>
    </div>
  </form>
}
