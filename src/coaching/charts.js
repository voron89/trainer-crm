// src/coaching/charts.js — графики кабинета (SVG/HTML, без библиотек)
import { useEffect, useRef, useState } from 'react'
import { num } from './model'

// Плавное появление: первый кадр — пустые, дальше — значения
function useGrow() {
  const [on, setOn] = useState(false)
  useEffect(() => { const t = setTimeout(() => setOn(true), 60); return () => clearTimeout(t) }, [])
  return on
}

// Кольца: [{ value: 0…1, label }], внешнее — первое
export function Rings({ items, size = 168, children }) {
  const on = useGrow()
  const W = 13, GAP = 5
  return (
    <div className="vl-ring" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={items.map(i => `${i.label}: ${Math.round(i.value * 100)}%`).join(', ')}>
        {items.map((it, i) => {
          const r = size / 2 - W / 2 - 1 - i * (W + GAP), c = 2 * Math.PI * r
          const v = on ? Math.min(1, Math.max(0, it.value || 0)) : 0
          return (
            <g key={it.label} transform={`rotate(-90 ${size / 2} ${size / 2})`} fill="none" strokeWidth={W}>
              <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--track)" />
              {it.value > 0 && <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--acc)" strokeOpacity={1 - i * 0.2} strokeLinecap="round"
                strokeDasharray={c} strokeDashoffset={c * (1 - v)} style={{ transition: 'stroke-dashoffset 1s cubic-bezier(.2,.8,.2,1)' }} />}
            </g>
          )
        })}
      </svg>
      <div className="vl-ring-in">{children}</div>
    </div>
  )
}

// Пончик: доли с зазором. parts: [{ value, color, label }]
export function Donut({ parts, size = 168, children }) {
  const on = useGrow()
  const W = 22, r = size / 2 - W / 2 - 1, c = 2 * Math.PI * r
  const total = parts.reduce((a, p) => a + (p.value || 0), 0)
  let acc = 0
  return (
    <div className="vl-ring" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={parts.map(p => `${p.label}: ${total ? Math.round(p.value / total * 100) : 0}%`).join(', ')}>
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`} fill="none" strokeWidth={W}>
          {!total && <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--track)" />}
          {total > 0 && parts.map(p => {
            const len = (p.value || 0) / total * c, start = acc
            acc += len
            return len > 3 && <circle key={p.label} cx={size / 2} cy={size / 2} r={r} stroke={p.color}
              strokeDasharray={`${on ? len - 3 : 0} ${c}`} strokeDashoffset={-start} style={{ transition: 'stroke-dasharray .9s cubic-bezier(.2,.8,.2,1)' }} />
          })}
        </g>
      </svg>
      <div className="vl-ring-in">{children}</div>
    </div>
  )
}

// Столбики: data [{ label, value, title }], goal — линия цели
export function Bars({ data, goal, height = 120, fmt = v => num(v), unit = '' }) {
  const on = useGrow()
  const [hover, setHover] = useState(null)
  const max = Math.max(goal || 0, ...data.map(d => d.value || 0)) * 1.12 || 1
  const cur = hover ?? data.length - 1
  return (
    <div className="vl-bars-wrap">
      <div className="vl-bars" style={{ height }} onMouseLeave={() => setHover(null)}>
        {goal > 0 && <div className="vl-goal" style={{ bottom: `${goal / max * 100}%` }}><span>цель {fmt(goal)}</span></div>}
        {data.map((d, i) => (
          <button type="button" key={i} className={i === cur ? 'on' : ''} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onClick={() => setHover(i)}
            aria-label={`${d.title || d.label}: ${d.value ? fmt(d.value) + unit : 'нет данных'}`}>
            {i === hover && <em>{d.title || d.label}<b>{d.value ? fmt(d.value) + unit : 'нет данных'}</b></em>}
            <i style={{ height: d.value ? `${on ? Math.max(3, d.value / max * 100) : 0}%` : 3, opacity: d.value ? undefined : .35 }} />
          </button>
        ))}
      </div>
      <div className="vl-bars-x">{data.map((d, i) => <span key={i} className={i === data.length - 1 ? 'on' : ''}>{d.label}</span>)}</div>
    </div>
  )
}

function useWidth() {
  const ref = useRef(null)
  const [w, setW] = useState(300)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, e.contentRect.width)))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

// Линия: points [{ x: число, y, title }], goal — пунктир цели
export function Line({ points, height = 130, unit = '', goal, digits = 1 }) {
  const [ref, w] = useWidth()
  const [hover, setHover] = useState(null)
  if (points.length < 2) return <div ref={ref} className="vl-empty">Нужно хотя бы две записи — тогда появится линия.</div>
  const pad = { l: 34, r: 12, t: 14, b: 8 }
  const ys = points.map(p => p.y).concat(goal ? [goal] : [])
  let lo = Math.min(...ys), hi = Math.max(...ys)
  const m = Math.max((hi - lo) * 0.15, 0.5); lo -= m; hi += m
  const x0 = points[0].x, x1 = points[points.length - 1].x || 1
  const X = v => pad.l + (v - x0) / (x1 - x0 || 1) * (w - pad.l - pad.r)
  const Y = v => pad.t + (hi - v) / (hi - lo) * (height - pad.t - pad.b)
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)} ${Y(p.y).toFixed(1)}`).join('')
  const last = points[points.length - 1]
  const cur = hover == null ? null : points[hover]
  const move = e => {
    const box = e.currentTarget.getBoundingClientRect(), px = e.clientX - box.left
    let best = 0
    points.forEach((p, i) => { if (Math.abs(X(p.x) - px) < Math.abs(X(points[best].x) - px)) best = i })
    setHover(best)
  }
  return (
    <div ref={ref} className="vl-line" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)}>
      <svg width={w} height={height} role="img" aria-label={`От ${num(points[0].y, digits)} до ${num(last.y, digits)}${unit}`}>
        {[0.12, 0.5, 0.88].map(k => {
          const v = lo + (hi - lo) * k
          return <g key={k}><line x1={pad.l} x2={w - pad.r} y1={Y(v)} y2={Y(v)} stroke="var(--track)" /><text x={pad.l - 6} y={Y(v) + 4} textAnchor="end">{num(v, hi - lo < 6 ? 1 : 0)}</text></g>
        })}
        {goal && <line x1={pad.l} x2={w - pad.r} y1={Y(goal)} y2={Y(goal)} stroke="var(--ink2)" strokeDasharray="4 5" />}
        <path d={`${d}L${X(last.x)} ${height}L${X(x0)} ${height}Z`} fill="var(--acc)" opacity=".1" />
        <path d={d} fill="none" stroke="var(--acc)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {cur && <line x1={X(cur.x)} x2={X(cur.x)} y1={pad.t} y2={height} stroke="var(--ink2)" strokeOpacity=".5" />}
        <circle cx={X((cur || last).x)} cy={Y((cur || last).y)} r="5" fill="var(--acc)" stroke="var(--card)" strokeWidth="2" />
      </svg>
      {cur && <div className="vl-tip" style={{ left: Math.min(Math.max(X(cur.x), 56), w - 56) }}>{cur.title}<b>{num(cur.y, digits)}{unit}</b></div>}
    </div>
  )
}

export function Meter({ value, label }) {
  const on = useGrow()
  return <div className="vl-meter" role="progressbar" aria-label={label} aria-valuenow={Math.round((value || 0) * 100)} aria-valuemin={0} aria-valuemax={100}>
    <i style={{ width: `${on ? Math.min(100, Math.max(0, (value || 0) * 100)) : 0}%` }} /></div>
}
