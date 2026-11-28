/**
 * scripts/seed-demo.mjs
 *
 * Демо-аккаунт для App Review и Google Play. Пустой аккаунт за экраном
 * логина — автоматический реджект, поэтому наполняем его как настоящий:
 * клиенты, программы, прошедшие и будущие тренировки, оплаты, история весов.
 *
 * Запуск:
 *   SUPABASE_URL=https://xxx.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=eyJ... \
 *   node scripts/seed-demo.mjs
 *
 * Повторный запуск удаляет прежний демо-аккаунт и создаёт заново,
 * так что данные для ревью всегда свежие.
 *
 * service_role передавайте через окружение и никогда не коммитьте.
 */

import { createClient } from '@supabase/supabase-js'

const URL = process.env.SUPABASE_URL
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!URL || !KEY) {
  console.error('Нужны SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в окружении')
  process.exit(1)
}

const DEMO_EMAIL = 'demo@trainercrm.app'
const DEMO_PASSWORD = 'DemoReview2026!'
const DEMO_NAME = 'Демо Тренер'

const db = createClient(URL, KEY, { auth: { persistSession: false } })

const day = 24 * 60 * 60 * 1000
const at = (offsetDays, hour) => {
  const d = new Date(Date.now() + offsetDays * day)
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}
const dateOnly = offsetDays =>
  new Date(Date.now() + offsetDays * day).toISOString().slice(0, 10)

// ── Содержимое ────────────────────────────────────────────────

const CLIENTS = [
  { full_name: 'Ирина Ковальчук', phone: '+380671234501', goal: 'weight_loss', status: 'active', birth_date: '1992-04-18', notes: 'Колено даёт о себе знать после старой травмы — глубокие приседы пока не даём.' },
  { full_name: 'Артём Бондаренко', phone: '+380671234502', goal: 'muscle_gain', status: 'active', birth_date: '1998-11-02', notes: 'Работает в ночную смену, удобны утренние окна.' },
  { full_name: 'Марина Левченко', phone: '+380671234503', goal: 'recomposition', status: 'active', birth_date: '1989-07-25', notes: '' },
  { full_name: 'Дмитрий Савчук', phone: '+380671234504', goal: 'competition', status: 'active', birth_date: '1995-01-30', notes: 'Готовится к соревнованиям в ноябре.' },
  { full_name: 'Олег Ткаченко', phone: '+380671234505', goal: 'weight_loss', status: 'pause', birth_date: '1985-09-12', notes: 'Пауза до конца месяца, командировка.' },
]

// Программа: день → упражнения → подходы (вес, повторы)
const PROGRAM_TEMPLATE = [
  {
    name: 'День A — Ноги и ягодицы',
    day_of_week: 1,
    exercises: [
      { name: 'Приседания со штангой', comment: 'Спина нейтральная, колени по линии носков', sets: [[40, 12], [50, 10], [55, 8], [55, 8]] },
      { name: 'Румынская тяга', comment: 'Штанга скользит по бедру', sets: [[45, 12], [50, 10], [50, 10]] },
      { name: 'Ягодичный мост', comment: '', sets: [[60, 15], [70, 12], [70, 12]] },
      { name: 'Выпады с гантелями', comment: 'По 12 на каждую ногу', sets: [[14, 12], [16, 10], [16, 10]] },
    ],
  },
  {
    name: 'День B — Верх тела',
    day_of_week: 3,
    exercises: [
      { name: 'Жим гантелей лёжа', comment: '', sets: [[20, 12], [24, 10], [26, 8]] },
      { name: 'Тяга верхнего блока', comment: 'Лопатки вниз, не тянем бицепсом', sets: [[35, 12], [40, 10], [45, 8]] },
      { name: 'Жим стоя', comment: '', sets: [[25, 10], [30, 8], [30, 8]] },
      { name: 'Тяга гантели в наклоне', comment: '', sets: [[18, 12], [20, 10], [20, 10]] },
    ],
  },
  {
    name: 'День C — Полное тело',
    day_of_week: 5,
    exercises: [
      { name: 'Становая тяга', comment: 'Разминочный подход обязателен', sets: [[60, 8], [70, 6], [80, 5]] },
      { name: 'Подтягивания', comment: 'С резинкой при необходимости', sets: [[0, 8], [0, 6], [0, 6]] },
      { name: 'Планка', comment: '60 секунд', sets: [[0, 1], [0, 1], [0, 1]] },
    ],
  },
]

// ── Утилиты ───────────────────────────────────────────────────

async function wipeExisting() {
  const { data } = await db.auth.admin.listUsers()
  const existing = data?.users?.find(u => u.email === DEMO_EMAIL)
  if (existing) {
    await db.auth.admin.deleteUser(existing.id)
    console.log('— прежний демо-аккаунт удалён')
  }
}

async function createTrainer() {
  const { data, error } = await db.auth.admin.createUser({
    email: DEMO_EMAIL,
    password: DEMO_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: DEMO_NAME, role: 'trainer' },
  })
  if (error) throw error

  // Триггер handle_new_user создаёт профиль сам; убеждаемся в роли
  await db.from('profiles')
    .update({ role: 'trainer', full_name: DEMO_NAME, phone: '+380671230000' })
    .eq('id', data.user.id)

  return data.user.id
}

async function seed() {
  await wipeExisting()
  const trainerId = await createTrainer()
  console.log('— тренер создан:', DEMO_EMAIL)

  const { data: clients, error: clientErr } = await db
    .from('clients')
    .insert(CLIENTS.map(c => ({ ...c, trainer_id: trainerId })))
    .select()
  if (clientErr) throw clientErr
  console.log(`— клиентов: ${clients.length}`)

  let programCount = 0
  let sessionCount = 0
  let paymentCount = 0

  for (const [index, client] of clients.entries()) {
    // ── Программа
    const { data: program } = await db
      .from('training_programs')
      .insert({
        client_id: client.id,
        trainer_id: trainerId,
        name: `Программа ${client.full_name.split(' ')[0]} — блок ${index + 1}`,
        start_date: dateOnly(-30),
        end_date: dateOnly(30),
        sessions_per_week: 3,
        is_active: true,
        notes: 'Прогрессия по весу каждые две недели.',
      })
      .select()
      .single()
    programCount++

    const workoutIds = []
    for (const [wIndex, tpl] of PROGRAM_TEMPLATE.entries()) {
      const { data: workout } = await db
        .from('workouts')
        .insert({
          program_id: program.id,
          name: tpl.name,
          day_of_week: tpl.day_of_week,
          order_index: wIndex,
        })
        .select()
        .single()
      workoutIds.push(workout.id)

      for (const [eIndex, ex] of tpl.exercises.entries()) {
        const { data: exercise } = await db
          .from('exercises')
          .insert({
            workout_id: workout.id,
            name: ex.name,
            order_index: eIndex,
            trainer_comment: ex.comment,
          })
          .select()
          .single()

        await db.from('exercise_sets').insert(
          ex.sets.map(([weight, reps], i) => ({
            exercise_id: exercise.id,
            set_number: i + 1,
            planned_weight: weight || null,
            planned_reps: reps,
          })),
        )
      }
    }

    // ── Расписание: месяц назад и две недели вперёд
    const offsets = [-28, -25, -21, -18, -14, -11, -7, -4, -1, 2, 5, 9, 12]
    for (const [i, offset] of offsets.entries()) {
      const past = offset < 0
      await db.from('schedule').insert({
        client_id: client.id,
        trainer_id: trainerId,
        workout_id: workoutIds[i % workoutIds.length],
        scheduled_at: at(offset, 9 + (index % 8)),
        duration_minutes: 60,
        status: past ? (i % 7 === 3 ? 'missed' : 'completed') : 'planned',
        trainer_comment: past && i % 5 === 0 ? 'Хорошая работа, прибавили в тяге.' : null,
      })
      sessionCount++
    }

    // ── Оплаты: закрытый пакет и текущий
    await db.from('payments').insert([
      {
        client_id: client.id,
        trainer_id: trainerId,
        amount: 4800,
        package_size: 8,
        sessions_used: 8,
        payment_date: dateOnly(-45),
        status: 'paid',
        notes: 'Пакет 8 занятий',
      },
      {
        client_id: client.id,
        trainer_id: trainerId,
        amount: 6600,
        package_size: 12,
        sessions_used: [9, 10, 6, 4, 11][index],
        payment_date: dateOnly(-12),
        status: 'paid',
        notes: 'Пакет 12 занятий',
      },
    ])
    paymentCount += 2
  }

  console.log(`— программ: ${programCount}, занятий: ${sessionCount}, оплат: ${paymentCount}`)

  console.log(`
────────────────────────────────────────
Демо-аккаунт готов. В App Store Connect →
App Review Information → Sign-In Required:

  Username: ${DEMO_EMAIL}
  Password: ${DEMO_PASSWORD}
────────────────────────────────────────`)
}

seed().catch(e => {
  console.error('Ошибка:', e.message || e)
  process.exit(1)
})
