// src/hooks/useAttention.js — данные для блока «Требуют внимания»
import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from './useAuth'
import { buildAttention } from '../lib/attention'

export function useAttention() {
  const { profile } = useAuth()
  const [state, setState] = useState({ groups: [], loading: true, error: false })
  const trainerId = profile?.id

  useEffect(() => {
    if (!trainerId) return
    let cancelled = false
    const now = new Date()
    // trainer_id везде явно: владелец по правам доступа видит клиентов всех тренеров
    Promise.all([
      supabase.from('client_session_balance').select('*').eq('trainer_id', trainerId).eq('status', 'active'),
      supabase.from('payments').select('client_id, period_end, status')
        .eq('trainer_id', trainerId).eq('status', 'paid').not('period_end', 'is', null),
      supabase.from('schedule').select('id, client_id, scheduled_at')
        .eq('trainer_id', trainerId).eq('status', 'planned').eq('client_response', 'reschedule')
        .gt('scheduled_at', now.toISOString()),
      // По одной будущей тренировке на клиента: весь список мог бы не влезть в ответ базы
      supabase.from('clients').select('id, schedule(id)')
        .eq('trainer_id', trainerId).eq('status', 'active')
        .eq('schedule.status', 'planned').gt('schedule.scheduled_at', now.toISOString())
        .limit(1, { foreignTable: 'schedule' }),
    ]).then(([balances, payments, reschedules, future]) => {
      if (cancelled) return
      const failed = [balances, payments, reschedules, future].find(r => r.error)
      if (failed) throw failed.error
      setState({
        groups: buildAttention({
          balances: balances.data,
          payments: payments.data,
          reschedules: reschedules.data,
          clientsWithFuture: new Set(future.data.filter(c => c.schedule.length).map(c => c.id)),
          now,
        }),
        loading: false,
        error: false,
      })
    }).catch(e => {
      console.error('attention:', e)
      if (!cancelled) setState({ groups: [], loading: false, error: true })
    })
    return () => { cancelled = true }
  }, [trainerId])

  return state
}
