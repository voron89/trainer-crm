// src/components/dashboard/AttentionBlock.js — «Требуют внимания» на главной
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { useAttention } from '../../hooks/useAttention'

const VISIBLE = 5
const TONE = { danger: 'var(--danger)', warning: 'var(--warning)', accent: 'var(--accent)', muted: 'var(--text-secondary)' }

function Group({ group }) {
  const navigate = useNavigate()
  const [all, setAll] = useState(false)
  const items = all ? group.items : group.items.slice(0, VISIBLE)

  return (
    <section>
      <h3 style={{ fontSize: 13, fontWeight: 600, color: TONE[group.tone], marginBottom: 4 }}>
        {group.title} · {group.items.length}
      </h3>
      {items.map(item => (
        <div key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
          <div style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={() => navigate(`/clients/${item.clientId}`)}>
            <div style={{ fontSize: 14, fontWeight: 500, overflowWrap: 'anywhere' }}>{item.name}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.note}</div>
          </div>
          <button className="btn btn-secondary btn-sm" style={{ flexShrink: 0 }}
            onClick={() => navigate(`/clients/${item.clientId}?${group.query}`)}>
            {group.action}
          </button>
        </div>
      ))}
      {group.items.length > VISIBLE && (
        <button className="btn btn-ghost btn-sm" style={{ marginTop: 6 }} onClick={() => setAll(!all)}>
          {all ? 'Свернуть' : `Показать всех (${group.items.length})`}
        </button>
      )}
    </section>
  )
}

export default function AttentionBlock() {
  const { groups, loading, error } = useAttention()
  if (loading) return null

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Требуют внимания</h2>
      {error ? (
        <p style={{ fontSize: 14, color: 'var(--danger)' }}>Не удалось загрузить список. Обновите страницу.</p>
      ) : groups.length === 0 ? (
        <p style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: 'var(--success)' }}>
          <CheckCircle2 size={16} /> Всё в порядке
        </p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))', gap: '24px 32px', alignItems: 'start' }}>
          {groups.map(g => <Group key={g.id} group={g} />)}
        </div>
      )}
    </div>
  )
}
