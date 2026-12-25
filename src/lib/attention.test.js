import { isLowBalance } from './attention'

const row = over => ({ status: 'active', client_type: 'gym', sessions_remaining: 2, sessions_unpaid: 0, ...over })

test('заканчивается пакет: остаток 0–2 у активного клиента', () => {
  expect([0, 1, 2, 3].map(n => isLowBalance(row({ sessions_remaining: n })))).toEqual([true, true, true, false])
  expect(isLowBalance(row({ client_type: 'online_training' }))).toBe(true)
})

test('клиент «без оплаты» в список не попадает', () => {
  expect(isLowBalance(row({ sessions_remaining: null }))).toBe(false)
  expect(isLowBalance(row({ sessions_remaining: undefined }))).toBe(false)
})

test('пауза, завершившие и личная карточка тренера не попадают', () => {
  for (const status of ['pause', 'finished', 'self']) expect(isLowBalance(row({ status }))).toBe(false)
})

test('должники и онлайн-ведение не попадают', () => {
  expect(isLowBalance(row({ sessions_remaining: 0, sessions_unpaid: 3 }))).toBe(false)
  expect(isLowBalance(row({ client_type: 'online_coaching', sessions_remaining: 0 }))).toBe(false)
})
