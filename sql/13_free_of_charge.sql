-- ============================================================
-- Миграция 13 — клиенты «без оплаты»
--
-- clients.free_of_charge: тренировки не оплачиваются (друзья, бартер, тест).
-- Для таких клиентов в client_session_balance:
--   sessions_unpaid = 0, debt_amount = NULL — не попадают в долги;
--   sessions_remaining = NULL — не попадают в «заканчиваются тренировки»
--   (и в CRM, и в Telegram-уведомлениях: там фильтр sessions_remaining <= 2).
-- Повторный запуск безопасен.
-- ============================================================

ALTER TABLE clients ADD COLUMN IF NOT EXISTS free_of_charge BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE VIEW client_session_balance WITH (security_invoker = on) AS
SELECT
  c.id AS client_id,
  c.full_name,
  b.purchased AS total_purchased,
  b.used AS total_used,
  CASE WHEN c.free_of_charge THEN NULL::bigint
       ELSE GREATEST(0::bigint, b.purchased - b.used) END AS sessions_remaining,
  CASE WHEN coalesce(c.client_type, 'gym') = 'online_coaching' OR c.free_of_charge THEN 0::bigint
       ELSE GREATEST(0::bigint, b.used - b.purchased) END AS sessions_unpaid,
  lp.price AS price_per_session,
  CASE WHEN coalesce(c.client_type, 'gym') = 'online_coaching' OR c.free_of_charge OR lp.price IS NULL THEN NULL
       ELSE round(GREATEST(0::bigint, b.used - b.purchased) * lp.price) END AS debt_amount,
  coalesce(c.client_type, 'gym') AS client_type,
  c.trainer_id,
  c.status,
  c.free_of_charge
FROM clients c
CROSS JOIN LATERAL (
  SELECT
    coalesce((SELECT sum(p.package_size) FROM payments p WHERE p.client_id = c.id AND p.status = 'paid'), 0)::bigint AS purchased,
    (SELECT count(*) FROM schedule s WHERE s.client_id = c.id AND s.status = 'completed')::bigint AS used
) b
LEFT JOIN LATERAL (
  SELECT coalesce(p.price_per_session, p.amount / nullif(p.package_size, 0))::numeric AS price
    FROM payments p
   WHERE p.client_id = c.id AND p.status = 'paid' AND coalesce(p.package_size, 0) > 0
   ORDER BY p.payment_date DESC, p.created_at DESC
   LIMIT 1
) lp ON TRUE;



-- ── Проверка ─────────────────────────────────────────────────

SELECT count(*) FILTER (WHERE free_of_charge) AS free_clients,
       count(*) FILTER (WHERE sessions_unpaid > 0) AS clients_with_debt
  FROM client_session_balance;
