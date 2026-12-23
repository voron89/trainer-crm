// src/components/programs/ProgramsTab.js
import { useState } from 'react'
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, DragOverlay
} from '@dnd-kit/core'
import {
  arrayMove, SortableContext, sortableKeyboardCoordinates,
  useSortable, verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { usePrograms } from '../../hooks/usePrograms'
import {
  Plus, ChevronDown, ChevronUp, Trash2, Dumbbell,
  Edit2, Check, X, Upload, Save, GripVertical, Play
} from 'lucide-react'
import { DAY_LABELS } from '../../types'
import TextImport from './TextImport'
import TrainerSession from './TrainerSession'
import './session.css'

const SET_TYPE_LABELS = { warmup: 'Разминка', failure: 'Отказ', near_failure: 'Около отказа' }
const SET_TYPE_COLORS = { warmup: '#6b7280', failure: '#E84A1A', near_failure: '#f59e0b' }
const TYPE_ORDER = { warmup: 0, failure: 1, near_failure: 2 }

// ── Drag handle ───────────────────────────────────────────────────────────────
function DragHandle({ listeners, attributes }) {
  return (
    <span
      {...listeners}
      {...attributes}
      style={{ cursor: 'grab', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', flexShrink: 0, touchAction: 'none' }}
    >
      <GripVertical size={14} />
    </span>
  )
}

// ── Sortable Exercise ─────────────────────────────────────────────────────────
function SortableExercise({ exercise, children }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: exercise.id })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        position: 'relative',
      }}
    >
      {children({ dragListeners: listeners, dragAttributes: attributes })}
    </div>
  )
}

// ── Sortable Workout Day ──────────────────────────────────────────────────────
function SortableWorkout({ workout, children }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: workout.id })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
    >
      {children({ dragListeners: listeners, dragAttributes: attributes })}
    </div>
  )
}

// ── SetRow ────────────────────────────────────────────────────────────────────
// Подход в редакторе программы — в том же виде, что и на экране тренировки:
// номер и тип слева, вес и повторы в крупных полях. Нажатие на вес — правка
// веса и типа, на повторы — журнал повторов (добавить/убрать).
function SetRow({ set, label, sub, onDelete, onUpdateWeight, onUpdateReps, onUpdateType, exerciseId }) {
  const [editing, setEditing] = useState(false)
  const [weight, setWeight] = useState(set.planned_weight ?? '')
  const [setType, setSetType] = useState(set.set_type)
  const [editingReps, setEditingReps] = useState(false)
  const [newRep, setNewRep] = useState('')
  const repsLog = set.actual_reps_log || []
  const shown = repsLog.length > 4 ? ['…', ...repsLog.slice(-3)] : repsLog

  async function handleSave() {
    if (setType !== set.set_type) await onUpdateType(set.id, setType)
    const w = parseFloat(String(weight).replace(',', '.'))
    if ((Number.isFinite(w) ? w : null) !== set.planned_weight) {
      await onUpdateWeight(set.id, exerciseId, Number.isFinite(w) ? w : null, setType, set.set_number, set.order_index)
    }
    setEditing(false)
  }

  async function handleAddRep() {
    const r = parseInt(newRep, 10)
    if (!r) return
    await onUpdateReps(set.id, [...repsLog, r])
    setNewRep('')
  }

  return (
    <>
      <div className="pg-set">
        <span className={`pg-set-n ${set.set_type === 'warmup' ? 'warm' : ''}`}>
          {label}{sub && <small style={{ color: SET_TYPE_COLORS[set.set_type] }}>{sub}</small>}
        </span>
        <button className={`pg-box ${set.planned_weight == null ? 'empty' : ''}`} onClick={() => { setEditing(!editing); setEditingReps(false) }}>
          <b>{set.planned_weight == null ? 'свой вес' : String(set.planned_weight).replace('.', ',')}</b>
          {set.planned_weight != null && <i>кг</i>}
        </button>
        <button className={`pg-box pg-reps ${repsLog.length ? '' : 'empty'}`} onClick={() => { setEditingReps(!editingReps); setEditing(false) }}>
          <b>{repsLog.length ? shown.join(', ') : '+ повт'}</b>
          {repsLog.length > 0 && <i>раз</i>}
        </button>
        <span className="pg-act">
          <button onClick={() => { setEditing(!editing); setEditingReps(false) }} title="Изменить" style={{ color: 'var(--text-muted)' }}><Edit2 size={14} /></button>
          <button onClick={() => onDelete(set.id)} title="Удалить подход" style={{ color: 'var(--danger)' }}><Trash2 size={14} /></button>
        </span>
      </div>

      {editing && (
        <div className="pg-edit">
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            {Object.entries(SET_TYPE_LABELS).map(([k, v]) => (
              <button key={k} onClick={() => setSetType(k)} style={{
                padding: '5px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600,
                cursor: 'pointer', border: 'none', fontFamily: 'inherit',
                background: setType === k ? SET_TYPE_COLORS[k] : 'var(--bg-input)',
                color: setType === k ? 'white' : 'var(--text-muted)',
              }}>{v}</button>
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label className="pg-box" style={{ width: 120, minHeight: 44, cursor: 'text' }}>
              <input inputMode="decimal" value={weight} onChange={e => setWeight(e.target.value)} placeholder="свой" autoFocus
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleSave() } }} />
              <i>кг</i>
            </label>
            <button onClick={handleSave} className="btn btn-primary btn-sm"><Save size={13} /> Сохранить</button>
            <button onClick={() => { setEditing(false); setWeight(set.planned_weight ?? ''); setSetType(set.set_type) }}
              className="btn btn-secondary btn-sm">Отмена</button>
          </div>
        </div>
      )}

      {editingReps && (
        <div className="pg-edit">
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>Повторы по сериям — нажмите ×, чтобы убрать</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {repsLog.map((r, i) => (
              <span key={i} className="pg-chip">
                {r}
                <button onClick={() => onUpdateReps(set.id, repsLog.filter((_, idx) => idx !== i))} aria-label="Убрать"><X size={12} /></button>
              </span>
            ))}
            <label className="pg-box" style={{ width: 96, minHeight: 40, cursor: 'text' }}>
              <input inputMode="numeric" value={newRep} onChange={e => setNewRep(e.target.value.replace(/\D/g, ''))} placeholder="повт" autoFocus
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAddRep() } }} />
              <i>раз</i>
            </label>
            <button onClick={handleAddRep} className="btn btn-primary btn-sm" disabled={!newRep}><Check size={13} /> Добавить</button>
            <button onClick={() => { setEditingReps(false); setNewRep('') }} className="btn btn-secondary btn-sm">Готово</button>
          </div>
        </div>
      )}
    </>
  )
}

// ── AddSetForm ────────────────────────────────────────────────────────────────
function AddSetForm({ exerciseId, initialType = 'failure', startNumber = 1, startOrder = 0, onAdd, onClose }) {
  const [type, setType] = useState(initialType)
  const [rows, setRows] = useState([{ weight: '' }])
  async function handleSave() {
    for (let i = 0; i < rows.length; i++) {
      const w = parseFloat(String(rows[i].weight).replace(',', '.'))
      await onAdd(exerciseId, { set_type: type, planned_weight: Number.isFinite(w) ? w : null, set_number: startNumber + i, order_index: startOrder + i, actual_reps_log: [] })
    }
    onClose()
  }
  return (
    <div className="pg-edit" style={{ marginTop: 10 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {Object.entries(SET_TYPE_LABELS).map(([k, v]) => (
          <button key={k} onClick={() => setType(k)} style={{ padding: '5px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: 'none', fontFamily: 'inherit', background: type === k ? SET_TYPE_COLORS[k] : 'var(--bg-input)', color: type === k ? 'white' : 'var(--text-muted)' }}>{v}</button>
        ))}
      </div>
      {rows.map((r, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)', width: 24 }}>{i + 1}</span>
          <label className="pg-box" style={{ width: 130, minHeight: 44, cursor: 'text' }}>
            <input inputMode="decimal" placeholder="0" value={r.weight} autoFocus={i === rows.length - 1}
              onChange={e => setRows(s => s.map((rr, idx) => idx === i ? { weight: e.target.value } : rr))} />
            <i>кг</i>
          </label>
          {rows.length > 1 && <button onClick={() => setRows(s => s.filter((_, idx) => idx !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--danger)', display: 'flex' }}><X size={14} /></button>}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button onClick={() => setRows(s => [...s, { weight: '' }])} className="btn btn-ghost btn-sm" style={{ border: '1px dashed var(--border)' }}><Plus size={13} /> Ещё подход</button>
        <button onClick={handleSave} className="btn btn-primary btn-sm">Сохранить</button>
        <button onClick={onClose} className="btn btn-secondary btn-sm">Отмена</button>
      </div>
    </div>
  )
}

// ── ExerciseBlock with drag ───────────────────────────────────────────────────
function ExerciseBlock({ exercise, index, dragListeners, dragAttributes, onDelete, onUpdate, addSet, updateSetWeight, updateSetReps, updateSetType, deleteSet }) {
  const [addingSet, setAddingSet] = useState(null)
  const [editingName, setEditingName] = useState(false)
  const [name, setName] = useState(exercise.name)
  const [comment, setComment] = useState(exercise.trainer_comment || '')

  const activeSets = (exercise.exercise_sets || [])
    .filter(s => s.is_active)
    .sort((a, b) => TYPE_ORDER[a.set_type] - TYPE_ORDER[b.set_type] || a.set_number - b.set_number || (a.order_index ?? 0) - (b.order_index ?? 0))

  async function handleSaveName() {
    await onUpdate(exercise.id, { name, trainer_comment: comment })
    setEditingName(false)
  }

  // Нумерация как на экране тренировки: разминка — «Разм.», рабочие подходы — 1, 2, 3…
  let n = 0
  const rows = activeSets.map(s => {
    if (s.set_type === 'warmup') return { s, label: 'Разм.', sub: '' }
    n += 1
    return { s, label: String(n), sub: s.set_type === 'near_failure' ? 'около отказа' : 'отказ' }
  })
  const nextOf = type => {
    const same = activeSets.filter(s => s.set_type === type)
    return {
      number: same.reduce((m, s) => Math.max(m, s.set_number || 0), 0) + 1,
      order: activeSets.reduce((m, s) => Math.max(m, (s.order_index ?? 0) + 1), 0),
    }
  }

  return (
    <div className="pg-ex">
      <div className="pg-ex-head">
        <DragHandle listeners={dragListeners} attributes={dragAttributes} />
        {editingName ? (
          <div style={{ flex: 1 }}>
            <input className="form-input" value={name} onChange={e => setName(e.target.value)} style={{ marginBottom: 6 }} />
            <input className="form-input" value={comment} onChange={e => setComment(e.target.value)} style={{ fontSize: 13 }} placeholder="Комментарий тренера" />
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button onClick={handleSaveName} className="btn btn-primary btn-sm">Сохранить</button>
              <button onClick={() => setEditingName(false)} className="btn btn-secondary btn-sm">Отмена</button>
            </div>
          </div>
        ) : (
          <div style={{ flex: 1 }}>
            <div className="pg-ex-title">{index + 1}. {exercise.name}</div>
            {exercise.trainer_comment && <div className="pg-ex-tip">💬 {exercise.trainer_comment}</div>}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, paddingTop: 2 }}>
          <button onClick={() => setEditingName(!editingName)} title="Переименовать" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex' }}><Edit2 size={15} /></button>
          <button onClick={() => onDelete(exercise.id)} title="Удалить упражнение" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--danger)', display: 'flex' }}><Trash2 size={15} /></button>
        </div>
      </div>

      {rows.length > 0 && (
        <div className="pg-sets">
          {rows.map(({ s, label, sub }) => (
            <SetRow key={s.id} set={s} label={label} sub={sub} exerciseId={exercise.id}
              onDelete={deleteSet} onUpdateWeight={updateSetWeight}
              onUpdateReps={updateSetReps} onUpdateType={updateSetType} />
          ))}
        </div>
      )}

      {addingSet ? (
        <AddSetForm exerciseId={exercise.id} initialType={addingSet}
          startNumber={nextOf(addingSet).number} startOrder={nextOf(addingSet).order}
          onAdd={addSet} onClose={() => setAddingSet(null)} />
      ) : (
        <div className="pg-add">
          {Object.entries(SET_TYPE_LABELS).map(([k, v]) => (
            <button key={k} onClick={() => setAddingSet(k)} style={{ color: SET_TYPE_COLORS[k] === '#6b7280' ? 'var(--text-secondary)' : SET_TYPE_COLORS[k] }}>
              <Plus size={14} /> {v}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── EditWorkoutModal ──────────────────────────────────────────────────────────
function EditWorkoutModal({ workout, onClose, onSave }) {
  const [name, setName] = useState(workout.name)
  const [dayOfWeek, setDayOfWeek] = useState(workout.day_of_week || 1)
  const [saving, setSaving] = useState(false)
  async function handleSave(e) {
    e.preventDefault(); setSaving(true)
    await onSave(workout.id, { name, day_of_week: dayOfWeek })
    setSaving(false); onClose()
  }
  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 440 }}>
        <div className="modal-header">
          <h2 className="modal-title">Редактировать тренировку</h2>
          <button className="btn-icon" onClick={onClose}><X size={16} /></button>
        </div>
        <form onSubmit={handleSave}>
          <div className="form-group">
            <label className="form-label">Название *</label>
            <input className="form-input" value={name} onChange={e => setName(e.target.value)} required />
          </div>
          <div className="form-group">
            <label className="form-label">День недели</label>
            <select className="form-select" value={dayOfWeek} onChange={e => setDayOfWeek(parseInt(e.target.value))}>
              {Object.entries(DAY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Отмена</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Сохранение...' : 'Сохранить'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ── WorkoutBlock with DnD for exercises ──────────────────────────────────────
function WorkoutBlock({ workout, onStart, dragListeners, dragAttributes, expanded, onToggle, onDelete, onEdit, addExercise, updateExercise, deleteExercise, addSet, updateSetWeight, updateSetReps, updateSetType, deleteSet, reorderExercises }) {
  const [showExerciseForm, setShowExerciseForm] = useState(false)
  const [exForm, setExForm] = useState({ name: '', trainer_comment: '' })
  const [activeId, setActiveId] = useState(null)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const exercises = [...(workout.exercises || [])].sort((a, b) => a.order_index - b.order_index)

  async function handleAddExercise(e) {
    e.preventDefault()
    await addExercise(workout.id, exForm)
    setShowExerciseForm(false)
    setExForm({ name: '', trainer_comment: '' })
  }

  function handleDragEnd(event) {
    const { active, over } = event
    setActiveId(null)
    if (!over || active.id === over.id) return
    const oldIdx = exercises.findIndex(e => e.id === active.id)
    const newIdx = exercises.findIndex(e => e.id === over.id)
    reorderExercises(workout.id, arrayMove(exercises, oldIdx, newIdx))
  }

  const activeExercise = exercises.find(e => e.id === activeId)

  return (
    <div style={{ background: 'var(--bg-secondary)', borderRadius: 8, padding: 12, marginBottom: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: expanded ? 12 : 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1 }}>
          <DragHandle listeners={dragListeners} attributes={dragAttributes} />
          <div style={{ cursor: 'pointer', flex: 1 }} onClick={onToggle}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>👉🏻 {workout.name}</span>
            <span style={{ fontSize: 12, color: 'var(--accent)', marginLeft: 8 }}>{DAY_LABELS[workout.day_of_week]}</span>
            <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 8 }}>{exercises.length} упр.</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {exercises.length > 0 && !expanded && <button className="pg-play" onClick={onStart} title="Начать тренировку"><Play size={12} /> Тренировка</button>}
          <button onClick={onEdit} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex' }}><Edit2 size={13} /></button>
          <button onClick={onDelete} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--danger)', display: 'flex' }}><Trash2 size={13} /></button>
          <span style={{ cursor: 'pointer', display: 'flex', color: 'var(--text-muted)' }} onClick={onToggle}>
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </div>
      </div>

      {expanded && (
        <div>
          {exercises.length > 0 && <button className="pg-go" onClick={onStart}><Play size={16} /> Начать тренировку</button>}
          <DndContext sensors={sensors} collisionDetection={closestCenter}
            onDragStart={e => setActiveId(e.active.id)}
            onDragEnd={handleDragEnd}>
            <SortableContext items={exercises.map(e => e.id)} strategy={verticalListSortingStrategy}>
              {exercises.map((ex, exIdx) => (
                <SortableExercise key={ex.id} exercise={ex}>
                  {({ dragListeners: dl, dragAttributes: da }) => (
                    <ExerciseBlock
                      exercise={ex}
                      index={exIdx}
                      dragListeners={dl}
                      dragAttributes={da}
                      onDelete={deleteExercise}
                      onUpdate={updateExercise}
                      addSet={addSet}
                      updateSetWeight={updateSetWeight}
                      updateSetReps={updateSetReps}
                      updateSetType={updateSetType}
                      deleteSet={deleteSet}
                    />
                  )}
                </SortableExercise>
              ))}
            </SortableContext>
            <DragOverlay>
              {activeExercise && (
                <div style={{ background: 'var(--bg-card)', border: '2px solid var(--accent)', borderRadius: 8, padding: 12, opacity: 0.95 }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>• {activeExercise.name}</div>
                </div>
              )}
            </DragOverlay>
          </DndContext>

          {showExerciseForm ? (
            <form onSubmit={handleAddExercise} style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8, background: 'var(--bg-card)', borderRadius: 8, padding: 12 }}>
              <input className="form-input" value={exForm.name} onChange={e => setExForm(f => ({ ...f, name: e.target.value }))} placeholder="Название упражнения" required />
              <input className="form-input" value={exForm.trainer_comment} onChange={e => setExForm(f => ({ ...f, trainer_comment: e.target.value }))} placeholder="Комментарий тренера (необязательно)" />
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="btn btn-primary btn-sm">Добавить</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowExerciseForm(false)}>Отмена</button>
              </div>
            </form>
          ) : (
            <button className="btn btn-ghost btn-sm" style={{ marginTop: 8, width: '100%', justifyContent: 'center', border: '1px dashed var(--border)' }} onClick={() => setShowExerciseForm(true)}>
              <Plus size={13} /> Добавить упражнение
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function ProgramsTab({ clientId, clientName }) {
  const {
    programs, loading,
    addProgram, deleteProgram,
    addWorkout, updateWorkout, deleteWorkout,
    addExercise, updateExercise, deleteExercise,
    addSet, updateSetWeight, updateSetReps, updateSetType, deleteSet,
    reorderExercises, reorderWorkouts,
    refetch,
  } = usePrograms(clientId)

  const [expandedProgram, setExpandedProgram] = useState(null)
  const [expandedWorkout, setExpandedWorkout] = useState(null)
  const [showProgramForm, setShowProgramForm] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [showWorkoutForm, setShowWorkoutForm] = useState(null)
  const [editingWorkout, setEditingWorkout] = useState(null)
  const [progForm, setProgForm] = useState({ name: '', start_date: '', end_date: '' })
  const [workoutForm, setWorkoutForm] = useState({ name: '', day_of_week: 1 })
  const [activeWorkoutId, setActiveWorkoutId] = useState(null)
  const [training, setTraining] = useState(null)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  if (loading) return <div className="loading-spinner"><div className="spinner" /></div>

  async function handleAddProgram(e) {
    e.preventDefault()
    const { error } = await addProgram(progForm)
    if (!error) { setShowProgramForm(false); setProgForm({ name: '', start_date: '', end_date: '' }) }
  }

  async function handleAddWorkout(e, programId) {
    e.preventDefault()
    await addWorkout(programId, workoutForm)
    setShowWorkoutForm(null)
    setWorkoutForm({ name: '', day_of_week: 1 })
  }

  function handleWorkoutDragEnd(programId, workouts) {
    return function(event) {
      const { active, over } = event
      setActiveWorkoutId(null)
      if (!over || active.id === over.id) return
      const oldIdx = workouts.findIndex(w => w.id === active.id)
      const newIdx = workouts.findIndex(w => w.id === over.id)
      reorderWorkouts(programId, arrayMove(workouts, oldIdx, newIdx))
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <h3 style={{ fontSize: 15, fontWeight: 600 }}>Тренировочные программы</h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-secondary btn-sm" onClick={() => setShowImport(true)}>
            <Upload size={14} /> Импорт текста
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowProgramForm(!showProgramForm)}>
            <Plus size={14} /> Новая программа
          </button>
        </div>
      </div>

      {showProgramForm && (
        <div className="card" style={{ marginBottom: 16 }}>
          <form onSubmit={handleAddProgram}>
            <div className="form-group">
              <label className="form-label">Название программы *</label>
              <input className="form-input" value={progForm.name} onChange={e => setProgForm(f => ({ ...f, name: e.target.value }))} placeholder="Программа на 8 недель" required />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div className="form-group"><label className="form-label">Начало</label><input className="form-input" type="date" value={progForm.start_date} onChange={e => setProgForm(f => ({ ...f, start_date: e.target.value }))} /></div>
              <div className="form-group"><label className="form-label">Конец</label><input className="form-input" type="date" value={progForm.end_date} onChange={e => setProgForm(f => ({ ...f, end_date: e.target.value }))} /></div>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowProgramForm(false)}>Отмена</button>
              <button type="submit" className="btn btn-primary btn-sm">Создать</button>
            </div>
          </form>
        </div>
      )}

      {programs.length === 0 ? (
        <div className="empty-state"><Dumbbell size={32} className="empty-icon" /><p>Создайте первую программу</p></div>
      ) : programs.map(prog => {
        const workouts = [...(prog.workouts || [])].sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0))
        return (
          <div key={prog.id} className="card" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
              onClick={() => setExpandedProgram(expandedProgram === prog.id ? null : prog.id)}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>{prog.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{workouts.length} тренировочных дней{prog.start_date && ` · с ${prog.start_date}`}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button className="btn-icon" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
                  onClick={e => { e.stopPropagation(); window.confirm('Удалить программу?') && deleteProgram(prog.id) }}><Trash2 size={13} /></button>
                {expandedProgram === prog.id ? <ChevronUp size={16} color="var(--text-muted)" /> : <ChevronDown size={16} color="var(--text-muted)" />}
              </div>
            </div>

            {expandedProgram === prog.id && (
              <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                  <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-secondary)' }}>Тренировочные дни</span>
                  <button className="btn btn-secondary btn-sm" onClick={() => setShowWorkoutForm(showWorkoutForm === prog.id ? null : prog.id)}>
                    <Plus size={12} /> День
                  </button>
                </div>

                {showWorkoutForm === prog.id && (
                  <form onSubmit={e => handleAddWorkout(e, prog.id)} style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
                    <input className="form-input" style={{ flex: 2, minWidth: 160 }} value={workoutForm.name} onChange={e => setWorkoutForm(f => ({ ...f, name: e.target.value }))} placeholder="День 1 — Понедельник" required />
                    <select className="form-select" style={{ flex: 1, minWidth: 80 }} value={workoutForm.day_of_week} onChange={e => setWorkoutForm(f => ({ ...f, day_of_week: parseInt(e.target.value) }))}>
                      {Object.entries(DAY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <button type="submit" className="btn btn-primary btn-sm">OK</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowWorkoutForm(null)}>✕</button>
                  </form>
                )}

                {/* DnD для тренировочных дней */}
                <DndContext sensors={sensors} collisionDetection={closestCenter}
                  onDragStart={e => setActiveWorkoutId(e.active.id)}
                  onDragEnd={handleWorkoutDragEnd(prog.id, workouts)}>
                  <SortableContext items={workouts.map(w => w.id)} strategy={verticalListSortingStrategy}>
                    {workouts.map(workout => (
                      <SortableWorkout key={workout.id} workout={workout}>
                        {({ dragListeners: dl, dragAttributes: da }) => (
                          <WorkoutBlock
                            workout={workout}
                            onStart={() => setTraining(workout)}
                            dragListeners={dl}
                            dragAttributes={da}
                            expanded={expandedWorkout === workout.id}
                            onToggle={() => setExpandedWorkout(expandedWorkout === workout.id ? null : workout.id)}
                            onDelete={() => deleteWorkout(workout.id)}
                            onEdit={() => setEditingWorkout(workout)}
                            addExercise={addExercise}
                            updateExercise={updateExercise}
                            deleteExercise={deleteExercise}
                            addSet={addSet}
                            updateSetWeight={updateSetWeight}
                            updateSetReps={updateSetReps}
                            updateSetType={updateSetType}
                            deleteSet={deleteSet}
                            reorderExercises={reorderExercises}
                          />
                        )}
                      </SortableWorkout>
                    ))}
                  </SortableContext>
                  <DragOverlay>
                    {activeWorkoutId && (() => {
                      const w = workouts.find(w => w.id === activeWorkoutId)
                      return w ? (
                        <div style={{ background: 'var(--bg-secondary)', border: '2px solid var(--accent)', borderRadius: 8, padding: '10px 14px', opacity: 0.95 }}>
                          <span style={{ fontWeight: 600 }}>👉🏻 {w.name}</span>
                        </div>
                      ) : null
                    })()}
                  </DragOverlay>
                </DndContext>
              </div>
            )}
          </div>
        )
      })}

      {showImport && <TextImport clientId={clientId} onClose={() => setShowImport(false)} onDone={() => { setShowImport(false); refetch() }} />}
      {training && <TrainerSession workout={training} clientName={clientName} onClose={() => { setTraining(null); refetch() }} />}
      {editingWorkout && <EditWorkoutModal workout={editingWorkout} onClose={() => setEditingWorkout(null)} onSave={updateWorkout} />}
    </div>
  )
}
