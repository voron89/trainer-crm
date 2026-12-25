// src/lib/attention.js
//
// Условия «требует внимания». Один модуль на все экраны, чтобы списки
// на разных страницах не расходились.

export const LOW_BALANCE_LIMIT = 2

// Заканчивается пакет. b — строка представления client_session_balance.
// У клиентов «без оплаты» sessions_remaining = NULL, а в JavaScript
// null <= 2 и null >= 0 истинны, поэтому null проверяется отдельно.
export function isLowBalance(b) {
  return b.status === 'active'
    && b.client_type !== 'online_coaching'   // ведение помесячное, остатка тренировок нет
    && b.sessions_remaining != null
    && b.sessions_remaining >= 0
    && b.sessions_remaining <= LOW_BALANCE_LIMIT
    && !(b.sessions_unpaid > 0)              // должники показаны отдельно
}
