// src/components/reports/ReportList.js
//
// Лента отчётов одного клиента.
//   mode="client"  — клиент: видит статус и комментарии тренера, может удалить свой отчёт
//   mode="trainer" — тренер: отмечает просмотренным, комментирует, настраивает напоминание
import { useState, useEffect, useCallback } from 'react'
import { format } from 'date-fns'
import { ru } from 'date-fns/locale'
import { Check, Trash2, MessageSquare, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { REPORT_KIND, REPORTS_BUCKET, signedUrls, pingReports } from '../../lib/reports'
import WorkoutReportView from './WorkoutReportView'

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'nutrition', label: '🍽 Питание' },
  { id: 'workout', label: '🏋️ Тренировки' },
]

const REMIND_OPTIONS = [
  { v: '', label: 'не напоминать' }, { v: 1, label: '1 день' }, { v: 2, label: '2 дня' },
  { v: 3, label: '3 дня' }, { v: 5, label: '5 дней' }, { v: 7, label: '7 дней' },
]

export default function ReportList({ clientId, mode = 'client', refreshKey = 0, onUnseenChange, client }) {
  const [reports, setReports] = useState(null)
  const [urls, setUrls] = useState({})
  const [filter, setFilter] = useState('all')
  const [photo, setPhoto] = useState(null)
  const [remind, setRemind] = useState(client?.report_remind_days ?? 2)
  const trainer = mode === 'trainer'

  const load = useCallback(async () => {
    const { data } = await supabase.from('client_reports').select('*')
      .eq('client_id', clientId).order('report_date', { ascending: false }).order('created_at', { ascending: false }).limit(60)
    const list = data || []
    setReports(list)
    setUrls(await signedUrls(list.flatMap(r => r.photos || [])))
    onUnseenChange?.(list.filter(r => !r.seen_at).length)
  }, [clientId, onUnseenChange])

  useEffect(() => { load() }, [load, refreshKey])

  async function markSeen(ids) {
    if (!ids.length) return
    await supabase.from('client_reports').update({ seen_at: new Date().toISOString() }).in('id', ids)
    load()
  }

  async function saveComment(r, text) {
    const { error } = await supabase.from('client_reports').update({ trainer_comment: text }).eq('id', r.id)
    if (!error) { pingReports(); load() }
    return error
  }

  async function remove(r) {
    await supabase.from('client_reports').delete().eq('id', r.id)
    if (r.photos?.length) await supabase.storage.from(REPORTS_BUCKET).remove(r.photos)
    load()
  }

  async function saveRemind(v) {
    setRemind(v)
    await supabase.from('clients').update({ report_remind_days: v === '' ? null : Number(v) }).eq('id', clientId)
  }

  if (!reports) return <div className="loading-spinner"><div className="spinner" /></div>

  const list = reports.filter(r => filter === 'all' || r.kind === filter)
  const unseen = reports.filter(r => !r.seen_at)

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        {FILTERS.map(f => (
          <button key={f.id} className={filter === f.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
        {trainer && unseen.length > 0 && (
          <button className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={() => markSeen(unseen.map(r => r.id))}>
            <Check size={14} /> Просмотрено все ({unseen.length})
          </button>
        )}
      </div>

      {/* бот напоминает об отчётах только клиентам на ведении */}
      {trainer && client?.client_type === 'online_coaching' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14, flexWrap: 'wrap' }}>
          Напомнить в боте, если нет отчётов:
          <select className="form-select" style={{ width: 150, padding: '4px 8px' }} value={remind ?? ''} onChange={e => saveRemind(e.target.value)}>
            {REMIND_OPTIONS.map(o => <option key={o.label} value={o.v}>{o.label}</option>)}
          </select>
        </div>
      )}

      {list.length === 0 ? (
        <div className="empty-state" style={{ padding: 30 }}>
          <p>{trainer ? 'Клиент ещё не присылал отчётов' : 'Отчётов пока нет'}</p>
        </div>
      ) : list.map(r => (
        <ReportCard key={r.id} r={r} trainer={trainer} urls={urls}
          older={reports.filter(x => x.kind === 'workout' && x.id !== r.id && new Date(x.created_at) < new Date(r.created_at))}
          hasBot={!!client?.telegram_chat_id}
          onPhoto={setPhoto} onSeen={() => markSeen([r.id])} onComment={t => saveComment(r, t)} onDelete={() => remove(r)} />
      ))}

      {photo && (
        <div className="modal-overlay" onClick={() => setPhoto(null)} style={{ zIndex: 1000 }}>
          <div onClick={e => e.stopPropagation()} style={{ position: 'relative', maxWidth: '95vw', maxHeight: '90vh' }}>
            <img src={photo} alt="" style={{ maxWidth: '95vw', maxHeight: '90vh', borderRadius: 8, display: 'block' }} />
            <button className="btn-icon" onClick={() => setPhoto(null)} style={{ position: 'absolute', top: 8, right: 8, background: 'rgba(0,0,0,0.6)' }}><X size={16} /></button>
          </div>
        </div>
      )}
    </div>
  )
}

function ReportCard({ r, trainer, urls, older, hasBot, onPhoto, onSeen, onComment, onDelete }) {
  const [comment, setComment] = useState(r.trainer_comment || '')
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const kind = REPORT_KIND[r.kind]
  const isNew = !r.seen_at

  useEffect(() => { setComment(r.trainer_comment || '') }, [r.trainer_comment])

  async function save() {
    setSaving(true)
    const err = await onComment(comment)
    setSaving(false)
    if (!err) setEditing(false)
  }

  return (
    <div className="card" style={{ marginBottom: 10, borderLeft: trainer && isNew ? '3px solid var(--accent)' : undefined }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 600 }}>{kind.emoji} {kind.label}</span>
        <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          {format(new Date(r.report_date + 'T12:00:00'), 'd MMMM, EEEEEE', { locale: ru })}
        </span>
        {r.source === 'bot' && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>· из Telegram</span>}
        <span style={{ marginLeft: 'auto', fontSize: 12, color: isNew ? (trainer ? 'var(--accent)' : 'var(--text-muted)') : 'var(--success)' }}>
          {isNew ? (trainer ? 'новый' : 'ждёт просмотра') : (trainer ? 'просмотрен' : '✓ тренер посмотрел')}
        </span>
        {trainer && isNew && <button className="btn btn-secondary btn-sm" onClick={onSeen}><Check size={13} /> Просмотрено</button>}
        {!trainer && (confirmDel
          ? <>
              <button className="btn btn-danger btn-sm" onClick={onDelete}>Удалить</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirmDel(false)}>Отмена</button>
            </>
          : <button className="btn-icon" title="Удалить отчёт" onClick={() => setConfirmDel(true)}><Trash2 size={14} /></button>)}
      </div>

      {r.kind === 'nutrition' && (
        <>
          {r.photos?.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 6, marginBottom: r.text ? 8 : 0 }}>
              {r.photos.map(p => urls[p]
                ? <img key={p} src={urls[p]} alt="" loading="lazy" onClick={() => onPhoto(urls[p])}
                    style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 6, cursor: 'zoom-in', background: 'var(--bg-secondary)' }} />
                : <div key={p} style={{ aspectRatio: '1', borderRadius: 6, background: 'var(--bg-secondary)' }} />)}
            </div>
          )}
          {r.text && <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', color: 'var(--text-secondary)' }}>{r.text}</div>}
        </>
      )}

      {r.kind === 'workout' && <WorkoutReportView report={r} older={older} />}

      {/* Комментарий тренера */}
      {trainer ? (
        editing || !r.trainer_comment ? (
          <div style={{ marginTop: 12 }}>
            <textarea className="form-input" rows={2} placeholder={hasBot ? 'Комментарий клиенту — придёт ему в Telegram' : 'Комментарий клиенту — увидит в кабинете'}
              value={comment} onChange={e => setComment(e.target.value)} style={{ resize: 'vertical' }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button className="btn btn-primary btn-sm" disabled={saving || !comment.trim()} onClick={save}>
                <MessageSquare size={13} /> {saving ? 'Сохраняю…' : 'Отправить комментарий'}
              </button>
              {editing && <button className="btn btn-ghost btn-sm" onClick={() => { setEditing(false); setComment(r.trainer_comment || '') }}>Отмена</button>}
            </div>
          </div>
        ) : (
          <div style={{ marginTop: 12, padding: '8px 12px', borderRadius: 8, background: 'var(--bg-secondary, rgba(255,255,255,0.04))', fontSize: 13 }}>
            <div style={{ whiteSpace: 'pre-wrap' }}>💬 {r.trainer_comment}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, display: 'flex', gap: 10, alignItems: 'center' }}>
              {!hasBot ? 'клиент увидит в кабинете' : r.comment_sent_at ? 'отправлен в Telegram' : 'отправляется…'}
              <button className="btn btn-ghost btn-sm" style={{ padding: '0 6px' }} onClick={() => setEditing(true)}>Изменить</button>
            </div>
          </div>
        )
      ) : r.trainer_comment && (
        <div style={{ marginTop: 12, padding: '8px 12px', borderRadius: 8, borderLeft: '3px solid var(--accent)', background: 'var(--bg-secondary, rgba(255,255,255,0.04))', fontSize: 13 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 2 }}>Комментарий тренера</div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{r.trainer_comment}</div>
        </div>
      )}
    </div>
  )
}
