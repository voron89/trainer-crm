// src/components/programs/TextImport.js
import { useState } from 'react'
import { X, Check, AlertCircle, ChevronDown, ChevronUp, FileText } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
// Разбор текста — в parseProgram.js (там же описание форматов)
import { parseProgram } from './parseProgram'

// ─── PREVIEW COMPONENT ───────────────────────────────────────────────────────

const SET_TYPE_LABELS = { warmup: 'Разминка', failure: 'Отказ', near_failure: 'Около отказа' }
const SET_TYPE_COLORS = { warmup: '#6b7280', failure: '#E84A1A', near_failure: '#f59e0b' }

function SetBadge({ type }) {
  return (
    <span style={{
      fontSize: 11, padding: '1px 7px', borderRadius: 20, fontWeight: 500,
      background: `${SET_TYPE_COLORS[type]}20`, color: SET_TYPE_COLORS[type],
      border: `1px solid ${SET_TYPE_COLORS[type]}40`,
    }}>{SET_TYPE_LABELS[type]}</span>
  )
}

function WorkoutPreview({ workout, index }) {
  const [open, setOpen] = useState(index === 0)
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, marginBottom: 8, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', background: 'var(--bg-secondary)', cursor: 'pointer' }}
        onClick={() => setOpen(o => !o)}>
        <div>
          <span style={{ fontWeight: 600, fontSize: 14 }}>👉🏻 {workout.name}</span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 10 }}>{workout.exercises.length} упражнений</span>
        </div>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </div>
      {open && (
        <div style={{ padding: '10px 14px' }}>
          {workout.exercises.map((ex, ei) => (
            <div key={ei} style={{ marginBottom: 12, paddingBottom: 12, borderBottom: ei < workout.exercises.length - 1 ? '1px solid var(--border)' : 'none' }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: ex.comment ? 2 : 6 }}>• {ex.name}</div>
              {ex.comment && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>{ex.comment}</div>}
              {ex.sets.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>— подходы не распознаны</div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {ex.sets.map((s, si) => (
                    <span key={si} style={{ fontSize: 12, padding: '3px 10px', borderRadius: 6, background: 'var(--bg-input)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <SetBadge type={s.set_type} />
                      <span style={{ color: 'var(--accent)', fontWeight: 600 }}>{s.weight ? `${s.weight} кг` : 'Свой вес'}</span>
                      <span style={{ color: 'var(--text-secondary)' }}>× {s.reps_log?.length ? s.reps_log.join(', ') : (s.reps ?? '—')}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── MAIN COMPONENT ──────────────────────────────────────────────────────────

export default function TextImport({ clientId, programId, onClose, onDone }) {
  const { profile } = useAuth()
  const [step, setStep] = useState('input')   // input | preview | importing | done
  const [text, setText] = useState('')
  const [parsed, setParsed] = useState([])
  const [programName, setProgramName] = useState('Импортированная программа')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState({ current: 0, total: 0, label: '' })

  function handleParse() {
    if (!text.trim()) { setError('Вставьте текст программы'); return }
    try {
      const workouts = parseProgram(text)
      if (workouts.length === 0) {
        setError('Не удалось распознать тренировочные дни. Убедитесь что текст содержит строки "День 1 Понедельник"')
        return
      }
      setParsed(workouts)
      setError('')
      setStep('preview')
    } catch (e) {
      setError('Ошибка парсинга: ' + e.message)
    }
  }

  async function handleImport() {
    setStep('importing')
    try {
      let pid = programId

      // Если нет существующей программы — создаём новую
      if (!pid) {
        const { data: prog, error: progErr } = await supabase
          .from('training_programs')
          .insert({ name: programName, client_id: clientId, trainer_id: profile.id, is_active: true })
          .select().single()
        if (progErr) throw progErr
        pid = prog.id
      }

      const total = parsed.reduce((s, w) => s + w.exercises.reduce((es, ex) => es + ex.sets.length, 0), 0)
      let done = 0

      for (const workout of parsed) {
        setProgress({ current: done, total, label: `Создаём "${workout.name}"...` })

        const { data: w, error: wErr } = await supabase
          .from('workouts')
          .insert({ name: workout.name, day_of_week: workout.day_of_week, order_index: workout.order_index, program_id: pid })
          .select().single()
        if (wErr) throw wErr

        for (let ei = 0; ei < workout.exercises.length; ei++) {
          const ex = workout.exercises[ei]
          setProgress({ current: done, total, label: `${workout.name} → ${ex.name}` })

          const { data: e, error: eErr } = await supabase
            .from('exercises')
            .insert({ name: ex.name, workout_id: w.id, order_index: ei, trainer_comment: ex.comment || '' })
            .select().single()
          if (eErr) throw eErr

          // Группируем подходы по типу и нумеруем внутри группы
          const countByType = {}
          for (let si = 0; si < ex.sets.length; si++) {
            const s = ex.sets[si]
            countByType[s.set_type] = (countByType[s.set_type] || 0) + 1
            await supabase.from('exercise_sets').insert({
              exercise_id: e.id,
              set_type: s.set_type,
              planned_weight: s.weight,
              planned_reps: s.reps ?? null,
              set_number: countByType[s.set_type],
              order_index: si,
              is_active: true,
              actual_reps_log: s.reps_log ?? (s.reps != null ? [s.reps] : []),
            })
            done++
            setProgress({ current: done, total, label: `${workout.name} → ${ex.name}` })
          }
        }
      }

      setStep('done')
      if (onDone) onDone()
    } catch (e) {
      setError('Ошибка при импорте: ' + e.message)
      setStep('preview')
    }
  }

  const totalExercises = parsed.reduce((s, w) => s + w.exercises.length, 0)
  const totalSets = parsed.reduce((s, w) => s + w.exercises.reduce((es, ex) => es + ex.sets.length, 0), 0)

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 680 }}>
        <div className="modal-header">
          <h2 className="modal-title">Импорт тренировочного плана</h2>
          <button className="btn-icon" onClick={onClose}><X size={16} /></button>
        </div>

        {/* ── ШАГ 1: ВВОД ТЕКСТА ───────────────────────────── */}
        {step === 'input' && (
          <div>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16 }}>
              Вставь план тренировок в текстовом формате. Поддерживается формат:<br />
              <span style={{ color: 'var(--text-muted)' }}>
                👉🏻День 1 → ❌Грудь❌ → • Упражнение → Разминка 17,5/20 на 10/8 → Отказ → 35 х 17,11
              </span>
            </p>

            <div className="form-group">
              <label className="form-label">Название программы</label>
              <input className="form-input" value={programName} onChange={e => setProgramName(e.target.value)} placeholder="Программа на набор массы" />
            </div>

            <div className="form-group">
              <label className="form-label">Текст программы *</label>
              <textarea
                className="form-textarea"
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder={`👉🏻День 1\n❌Грудь❌\n• Жим гантелей\nРазминка 17/20 на 10/6\nОтказ\n40х12\n35 х 17,11\n• Бабочка\nОколо отказ за 2/3 повтора\n80х8\n❌Руки❌\nСгибания + разгибания\n45/55х9/10,10/10`}
                style={{ minHeight: 280, fontFamily: 'monospace', fontSize: 13 }}
              />
            </div>

            {error && (
              <div style={{ padding: '10px 14px', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 8, fontSize: 13, color: 'var(--danger)', display: 'flex', gap: 8, marginBottom: 12 }}>
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} /> {error}
              </div>
            )}

            {/* Подсказка форматирования */}
            <div style={{ background: 'var(--bg-secondary)', borderRadius: 8, padding: 12, marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>Поддерживаемые форматы:</div>
              {[
                ['Вес × повторы', '35 х 17,11 — два подхода по 35 кг'],
                ['Дробный вес', '12,5х12,15'],
                ['Разминка', 'Разминка 17,5/20 на 10/8'],
                ['Тип подходов', 'Отказ / Около отказ за 2/3 повтора'],
                ['Суперсет', 'Сгибания + разгибания → 45/55х9/10,10/10'],
                ['Свой вес', '1-17,9  или  Свой вес х9'],
                ['Группа мышц', '❌Грудь❌ — попадёт в название дня'],
              ].map(([label, ex], i) => (
                <div key={i} style={{ display: 'flex', gap: 12, fontSize: 12, marginBottom: 3 }}>
                  <span style={{ color: 'var(--accent)', minWidth: 160 }}>{label}:</span>
                  <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace' }}>{ex}</span>
                </div>
              ))}
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={onClose}>Отмена</button>
              <button className="btn btn-primary" onClick={handleParse}>
                <FileText size={15} /> Распознать
              </button>
            </div>
          </div>
        )}

        {/* ── ШАГ 2: ПРЕВЬЮ ────────────────────────────────── */}
        {step === 'preview' && (
          <div>
            <div style={{ display: 'flex', gap: 16, marginBottom: 16 }}>
              <div style={{ background: 'var(--bg-secondary)', borderRadius: 8, padding: '10px 16px', flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--accent)' }}>{parsed.length}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>тренировочных дней</div>
              </div>
              <div style={{ background: 'var(--bg-secondary)', borderRadius: 8, padding: '10px 16px', flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{totalExercises}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>упражнений</div>
              </div>
              <div style={{ background: 'var(--bg-secondary)', borderRadius: 8, padding: '10px 16px', flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--success)' }}>{totalSets}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>подходов</div>
              </div>
            </div>

            <div style={{ maxHeight: 440, overflowY: 'auto', marginBottom: 12 }}>
              {parsed.map((w, i) => <WorkoutPreview key={i} workout={w} index={i} />)}
            </div>

            {error && (
              <div style={{ padding: '10px 14px', background: 'rgba(239,68,68,0.1)', borderRadius: 8, fontSize: 13, color: 'var(--danger)', marginBottom: 12 }}>
                {error}
              </div>
            )}

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setStep('input')}>Назад</button>
              <button className="btn btn-primary" onClick={handleImport}>
                <Check size={15} /> Импортировать в план
              </button>
            </div>
          </div>
        )}

        {/* ── ШАГ 3: ИМПОРТ ────────────────────────────────── */}
        {step === 'importing' && (
          <div style={{ padding: '30px 0', textAlign: 'center' }}>
            <div className="spinner" style={{ margin: '0 auto 20px' }} />
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>Импортируем...</div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 20 }}>{progress.label}</div>
            {progress.total > 0 && (
              <div style={{ maxWidth: 300, margin: '0 auto' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
                  <span>Прогресс</span>
                  <span>{progress.current} / {progress.total}</span>
                </div>
                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: `${(progress.current / progress.total) * 100}%`, transition: 'width 0.2s' }} />
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── ШАГ 4: ГОТОВО ────────────────────────────────── */}
        {step === 'done' && (
          <div style={{ textAlign: 'center', padding: '30px 0' }}>
            <div style={{
              width: 64, height: 64, borderRadius: '50%',
              background: 'rgba(34,197,94,0.15)', border: '2px solid var(--success)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              margin: '0 auto 16px',
            }}>
              <Check size={28} color="var(--success)" />
            </div>
            <h3 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Готово!</h3>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', marginBottom: 6 }}>
              Импортировано: <strong style={{ color: 'var(--accent)' }}>{parsed.length}</strong> дней,{' '}
              <strong>{totalExercises}</strong> упражнений,{' '}
              <strong style={{ color: 'var(--success)' }}>{totalSets}</strong> подходов
            </p>
            <button className="btn btn-primary" style={{ marginTop: 16 }} onClick={onClose}>Закрыть</button>
          </div>
        )}
      </div>
    </div>
  )
}
