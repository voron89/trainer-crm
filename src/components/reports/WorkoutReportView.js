// src/components/reports/WorkoutReportView.js
//
// Отчёт о тренировке, разобранный по дням и упражнениям, с прогрессом
// относительно прошлого раза (то же упражнение раньше в отчёте или в
// предыдущих отчётах). Если разобрать не вышло — показывает текст как есть.
import { useMemo, useState } from 'react'
import { compareWithPrevious } from '../../lib/parseReport'

const MODE = {
  failure: { label: 'отказ', color: 'var(--accent)' },
  near_failure: { label: 'около отказа', color: '#f59e0b' },
  work: { label: '', color: 'var(--text-secondary)' },
}

const fmtW = w => (w == null ? 'свой вес' : String(w).replace('.', ','))

function Delta({ cur, prev }) {
  if (!prev) return <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>впервые</span>
  const p = prev.summary
  const better = cur.top > p.top || (cur.top === p.top && cur.topReps > p.topReps)
  const worse = cur.top < p.top || (cur.top === p.top && cur.topReps < p.topReps)
  const color = better ? 'var(--success)' : worse ? 'var(--danger)' : 'var(--text-muted)'
  const arrow = better ? '▲' : worse ? '▼' : '='
  return (
    <span style={{ fontSize: 11, color, whiteSpace: 'nowrap' }} title={`Было: ${fmtW(p.top)} × ${p.topReps}, объём ${p.volume} кг${prev.label ? ` (${prev.label})` : ''}`}>
      {arrow} было {fmtW(p.top)}×{p.topReps}
    </span>
  )
}

export default function WorkoutReportView({ report, older = [] }) {
  const [showRaw, setShowRaw] = useState(false)
  const { days, compare } = useMemo(() => compareWithPrevious(report, older), [report, older])

  if (!days.length || showRaw) {
    return (
      <div>
        <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, lineHeight: 1.5, margin: 0, color: 'var(--text-secondary)' }}>{report.text}</pre>
        {days.length > 0 && <button className="btn btn-ghost btn-sm" style={{ marginTop: 6 }} onClick={() => setShowRaw(false)}>Показать таблицей</button>}
      </div>
    )
  }

  return (
    <div>
      {days.map((day, di) => (
        <div key={di} style={{ marginBottom: 12 }}>
          {day.label && <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--accent)', marginBottom: 6 }}>{day.label}</div>}
          {day.exercises.map((ex, ei) => {
            const cmp = compare.get(`${di}:${ei}`)
            return (
              <div key={ei} style={{ padding: '8px 0', borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{ex.name}</div>
                  {cmp && <Delta cur={cmp.cur} prev={cmp.prev} />}
                </div>
                {ex.note && <div style={{ fontSize: 12, color: 'var(--warning, #f59e0b)', marginTop: 2 }}>💬 {ex.note}</div>}
                {ex.warmup.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                    Разминка: {ex.warmup.map(w => `${fmtW(w.weight)}×${w.reps ?? '?'}`).join(', ')}
                  </div>
                )}
                {ex.sets.map((s, si) => (
                  <div key={si} style={{ fontSize: 13, marginTop: 3, display: 'flex', gap: 8 }}>
                    <span style={{ minWidth: 64, fontWeight: 600 }}>{fmtW(s.weight)} кг</span>
                    <span style={{ color: 'var(--text-secondary)' }}>× {s.reps.join(', ')}</span>
                    {MODE[s.mode]?.label && <span style={{ fontSize: 11, color: MODE[s.mode].color }}>{MODE[s.mode].label}</span>}
                  </div>
                ))}
                {ex.unparsed.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>{ex.unparsed.join(' · ')}</div>
                )}
                {cmp && (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                    подходов {cmp.cur.sets} · повторов {cmp.cur.reps} · объём {cmp.cur.volume.toLocaleString('ru-RU')} кг
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ))}
      <button className="btn btn-ghost btn-sm" onClick={() => setShowRaw(true)}>Исходный текст</button>
    </div>
  )
}
