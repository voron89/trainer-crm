// src/lib/attention.js
//
// Условия «требует внимания». Один модуль на все экраны, чтобы списки
// на разных страницах не расходились. Те же пороги для утренней сводки
// бота лежат в supabase/functions/_shared/telegram.ts: меняешь здесь — меняй там.
//
// b везде — строка представления client_session_balance.
import { differenceInCalendarDays, format } from 'date-fns'
import { ru } from 'date-fns/locale'

export const LOW_BALANCE_LIMIT = 2
export const COACHING_DAYS_LIMIT = 5

const isActive = b => b.status === 'active'
const isCoaching = b => b.client_type === 'online_coaching'
const byName = (a, b) => String(a.full_name).localeCompare(String(b.full_name), 'ru')

// Проведено, но не оплачено. У «без оплаты» и ведения sessions_unpaid = 0 уже в базе.
export const hasDebt = b => b.sessions_unpaid > 0 && !isCoaching(b)
export const isDebtor = b => isActive(b) && hasDebt(b)

export const sortDebtors = list => [...list].sort((a, b) =>
  (b.debt_amount || 0) - (a.debt_amount || 0) || b.sessions_unpaid - a.sessions_unpaid)

// Заканчивается пакет.
// У клиентов «без оплаты» sessions_remaining = NULL, а в JavaScript
// null <= 2 и null >= 0 истинны, поэтому null проверяется отдельно.
export function isLowBalance(b) {
  return isActive(b)
    && !isCoaching(b)                        // ведение помесячное, остатка тренировок нет
    && b.sessions_remaining != null
    && b.sessions_remaining >= 0
    && b.sessions_remaining <= LOW_BALANCE_LIMIT
    && !(b.sessions_unpaid > 0)              // должники показаны отдельно
}

// Есть оплаченные тренировки, но ни одной запланированной впереди.
export const lacksSchedule = (b, clientsWithFuture) =>
  isActive(b) && !isCoaching(b) && b.sessions_remaining > 0 && !clientsWithFuture.has(b.client_id)

// Онлайн-ведение не оплачено, закончилось или заканчивается.
// payments — оплаты с period_end; until — последний оплаченный день, left — сколько дней осталось.
export function coachingEnding(balances, payments, today = new Date()) {
  return balances
    .filter(b => isActive(b) && isCoaching(b) && !b.free_of_charge)
    .map(b => {
      const until = payments
        .filter(p => p.client_id === b.client_id && p.period_end && (p.status ?? 'paid') === 'paid')
        .map(p => p.period_end).sort().pop()
      return { ...b, until, left: until ? differenceInCalendarDays(new Date(until + 'T00:00:00'), today) : null }
    })
    .filter(b => b.left == null || b.left <= COACHING_DAYS_LIMIT)
    .sort((a, b) => (a.left ?? -Infinity) - (b.left ?? -Infinity) || byName(a, b))
}

export function coachingLabel({ until, left }) {
  if (left == null) return 'не оплачено'
  const day = format(new Date(until + 'T00:00:00'), 'dd.MM')
  if (left < 0) return `закончилось ${day}`
  return left === 0 ? 'сегодня последний день' : `до ${day} (${left} дн.)`
}

export const debtLabel = b =>
  `${b.sessions_unpaid} тр.${b.debt_amount ? ` · ${Number(b.debt_amount).toLocaleString('ru-RU')} грн` : ''}`

/**
 * Группы блока «Требуют внимания» на главной, пустые не возвращаются.
 * reschedules — будущие тренировки planned с ответом «перенести»;
 * clientsWithFuture — Set id клиентов, у которых есть planned впереди.
 */
export function buildAttention({ balances, payments, reschedules, clientsWithFuture, now = new Date() }) {
  const byId = new Map(balances.map(b => [b.client_id, b]))
  const row = (b, note, key = b.client_id) => ({ key, clientId: b.client_id, name: b.full_name, note })

  return [
    {
      id: 'debt', title: 'Не оплачено', tone: 'danger', action: 'Оплата', query: 'tab=payments',
      items: sortDebtors(balances.filter(isDebtor)).map(b => row(b, debtLabel(b))),
    },
    {
      id: 'coaching', title: 'Ведение закончилось или заканчивается', tone: 'warning', action: 'Оплата', query: 'tab=payments',
      items: coachingEnding(balances, payments, now).map(b => row(b, coachingLabel(b))),
    },
    {
      id: 'low', title: 'Заканчивается пакет', tone: 'warning', action: 'Оплата', query: 'tab=payments',
      items: balances.filter(isLowBalance)
        .sort((a, b) => a.sessions_remaining - b.sessions_remaining || byName(a, b))
        .map(b => row(b, b.sessions_remaining > 0 ? `осталось ${b.sessions_remaining} тр.` : 'тренировок не осталось')),
    },
    {
      id: 'reschedule', title: 'Просит перенос', tone: 'accent', action: 'Расписание', query: 'tab=schedule',
      items: reschedules
        .filter(s => {
          const b = byId.get(s.client_id)
          return b && isActive(b) && !isCoaching(b) && new Date(s.scheduled_at) > now
        })
        .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))
        .map(s => row(byId.get(s.client_id), format(new Date(s.scheduled_at), 'EEEEEE d MMM, HH:mm', { locale: ru }), s.id)),
    },
    {
      id: 'empty', title: 'Нет будущих тренировок', tone: 'muted', action: 'Добавить серию', query: 'tab=schedule&series=1',
      items: balances.filter(b => lacksSchedule(b, clientsWithFuture)).sort(byName)
        .map(b => row(b, `оплачено ещё ${b.sessions_remaining} тр.`)),
    },
  ].filter(g => g.items.length)
}
