// src/components/clients/ClientTypeBadge.js
import { CLIENT_TYPE_SHORT, CLIENT_TYPE_COLORS } from '../../types'

export default function ClientTypeBadge({ type, style }) {
  const t = type || 'gym'
  const color = CLIENT_TYPE_COLORS[t]
  return (
    <span style={{
      fontSize: 11, padding: '2px 8px', borderRadius: 20, fontWeight: 600, whiteSpace: 'nowrap',
      background: `${color}20`, color, border: `1px solid ${color}40`, ...style,
    }}>
      {t !== 'gym' && '💻 '}{CLIENT_TYPE_SHORT[t]}
    </span>
  )
}
