import { format } from 'date-fns'
import { isLowBalance, buildAttention, coachingEnding, coachingLabel } from './attention'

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

// ── Блок «Требуют внимания» ──────────────────────────────────
const NOW = new Date(2026, 11, 25, 12, 0)
let n = 0
const client = over => { n++; return row({ client_id: `c${n}`, full_name: `Клиент ${n}`, sessions_remaining: 10, free_of_charge: false, ...over }) }
const build = (balances, extra = {}) => buildAttention({
  balances, payments: [], reschedules: [], clientsWithFuture: new Set(balances.map(b => b.client_id)), now: NOW, ...extra,
})
const ids = groups => groups.map(g => g.id)

test('пустые группы скрыты, всё в порядке — пустой список', () => {
  expect(build([client()])).toEqual([])
})

test('остаток 2 попадает в «Заканчивается пакет», остаток 3 нет', () => {
  const groups = build([client({ full_name: 'Два', sessions_remaining: 2 }), client({ full_name: 'Три', sessions_remaining: 3 }), client({ full_name: 'Ноль', sessions_remaining: 0 })])
  expect(ids(groups)).toEqual(['low'])
  expect(groups[0].items.map(i => i.name)).toEqual(['Ноль', 'Два'])
})

test('порядок групп и ссылки кнопок как в ТЗ', () => {
  const debt = client({ sessions_remaining: 0, sessions_unpaid: 2, debt_amount: 1000 })
  const coaching = client({ client_type: 'online_coaching', sessions_remaining: 0 })
  const low = client({ sessions_remaining: 1 })
  const asks = client()
  const empty = client()
  const groups = build([empty, asks, low, coaching, debt], {
    clientsWithFuture: new Set([asks.client_id, low.client_id]),
    reschedules: [{ id: 's1', client_id: asks.client_id, scheduled_at: new Date(2026, 11, 28, 19).toISOString() }],
  })
  expect(groups.map(g => [g.id, g.query, g.items.length])).toEqual([
    ['debt', 'tab=payments', 1], ['coaching', 'tab=payments', 1], ['low', 'tab=payments', 1],
    ['reschedule', 'tab=schedule', 1], ['empty', 'tab=schedule&series=1', 1],
  ])
  expect(groups[4].items[0].clientId).toBe(empty.client_id)
})

test('ведение: порог 5 дней, берётся последний оплаченный период', () => {
  const c = days => client({ client_type: 'online_coaching', sessions_remaining: 0, full_name: String(days) })
  const list = [5, 6, 0, -1].map(c)
  const day = d => format(new Date(2026, 11, 25 + d), 'yyyy-MM-dd')
  const payments = list.flatMap(b => [
    { client_id: b.client_id, period_end: '2026-10-01' }, { client_id: b.client_id, period_end: day(Number(b.full_name)) }])
  const never = client({ client_type: 'online_coaching', sessions_remaining: 0, full_name: 'никогда' })
  const free = client({ client_type: 'online_coaching', sessions_remaining: null, free_of_charge: true })
  const found = coachingEnding([...list, never, free], payments, NOW)
  expect(found.map(b => b.full_name)).toEqual(['никогда', '-1', '0', '5'])
  expect(found.map(coachingLabel)).toEqual(['не оплачено', 'закончилось 24.12', 'сегодня последний день', 'до 30.12 (5 дн.)'])
  // неоплаченный (pending) период не продлевает ведение
  expect(coachingEnding([list[0]], [{ client_id: list[0].client_id, period_end: '2027-03-01', status: 'pending' }], NOW)[0].left).toBe(null)
})

test('пауза, завершившие и личная карточка не попадают ни в одну группу', () => {
  for (const status of ['pause', 'finished', 'self']) {
    const list = [
      client({ status, sessions_unpaid: 2 }), client({ status, client_type: 'online_coaching' }),
      client({ status, sessions_remaining: 1 }), client({ status }),
    ]
    const reschedules = list.map(b => ({ id: b.client_id, client_id: b.client_id, scheduled_at: '2027-01-01T10:00:00Z' }))
    expect(build(list, { clientsWithFuture: new Set(), reschedules })).toEqual([])
  }
})

test('«без оплаты» и ведение не попадают в пакеты и «Нет будущих тренировок»', () => {
  const free = client({ sessions_remaining: null, free_of_charge: true })
  const coaching = client({ client_type: 'online_coaching', sessions_remaining: 5, free_of_charge: true })
  expect(build([free, coaching], { clientsWithFuture: new Set() })).toEqual([])
})

test('перенос: прошедшая тренировка и чужой клиент не показываются', () => {
  const c = client()
  const at = h => new Date(2026, 11, 25, h).toISOString()
  const groups = build([c], { reschedules: [
    { id: 'past', client_id: c.client_id, scheduled_at: at(11) },
    { id: 'later', client_id: c.client_id, scheduled_at: at(20) },
    { id: 'soon', client_id: c.client_id, scheduled_at: at(18) },
    { id: 'alien', client_id: 'x', scheduled_at: at(18) },
  ] })
  expect(groups[0].items.map(i => i.key)).toEqual(['soon', 'later'])
})
