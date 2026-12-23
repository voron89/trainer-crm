// src/pages/MyTrainingPage.js
//
// «Мои тренировки» — личные программы тренера, режим тренировки и прогресс.
// Хранятся как карточка клиента со статусом 'self' (миграция 17): так
// работают те же программы, импорт текста, тренировка с телефона и
// статистика. Клиенты и владелец сети эту карточку не видят.
import { useState, useEffect } from 'react'
import { Dumbbell, BarChart2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import ProgramsTab from '../components/programs/ProgramsTab'
import StatsTab from '../components/stats/StatsTab'

const TABS = [
  { id: 'programs', label: 'Программы', icon: Dumbbell },
  { id: 'progress', label: 'Прогресс', icon: BarChart2 },
]

const findSelf = trainerId => supabase.from('clients').select('id, full_name')
  .eq('trainer_id', trainerId).eq('status', 'self').maybeSingle()

export default function MyTrainingPage() {
  const { profile } = useAuth()
  const [me, setMe] = useState(undefined)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('programs')

  useEffect(() => {
    if (!profile) return
    ;(async () => {
      let { data } = await findSelf(profile.id)
      if (!data) {
        const created = await supabase.from('clients').insert({
          trainer_id: profile.id, full_name: profile.full_name || 'Мои тренировки',
          status: 'self', client_type: 'gym', free_of_charge: true,
        }).select('id, full_name').single()
        // Открыто в двух вкладках сразу — вторая найдёт уже созданную карточку
        data = created.data || (await findSelf(profile.id)).data
        if (!data) { setError(created.error?.message || 'Не удалось создать'); setMe(null); return }
      }
      setMe(data)
    })()
  }, [profile])

  if (me === undefined) return <div className="loading-spinner"><div className="spinner" /></div>

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Мои тренировки</h1>
          <p className="page-subtitle">Ваши программы, тренировки и прогресс. Клиенты и владелец сети этого не видят.</p>
        </div>
      </div>

      {error ? (
        <div className="card" style={{ color: 'var(--danger)', fontSize: 14 }}>
          Не получилось открыть раздел: {error}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 6, marginBottom: 20, flexWrap: 'wrap' }}>
            {TABS.map(t => (
              <button key={t.id} onClick={() => setTab(t.id)}
                className={tab === t.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}>
                <t.icon size={14} /> {t.label}
              </button>
            ))}
          </div>
          {tab === 'programs' && <ProgramsTab clientId={me.id} clientName="Моя тренировка" />}
          {tab === 'progress' && <StatsTab clientId={me.id} />}
        </>
      )}
    </div>
  )
}
