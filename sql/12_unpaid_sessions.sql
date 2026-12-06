-- ============================================================
-- Миграция 12 — проведённые, но не оплаченные тренировки
--
-- client_session_balance дополняется:
--   sessions_unpaid   — проведено сверх оплаченного (зал и онлайн-тренировки;
--                       у онлайн-ведения помесячная оплата, там всегда 0)
--   price_per_session — цена тренировки из последней оплаты
--   debt_amount       — долг в гривнах по этой цене (NULL, если оплат не было)
--   client_type, trainer_id, status — для фильтров
-- Следующая оплата пакета сначала покрывает долг: остаток = куплено − проведено.
-- Повторный запуск безопасен.
-- ============================================================

CREATE OR REPLACE VIEW client_session_balance WITH (security_invoker = on) AS
SELECT
  c.id AS client_id,
  c.full_name,
  b.purchased AS total_purchased,
  b.used AS total_used,
  GREATEST(0::bigint, b.purchased - b.used) AS sessions_remaining,
  CASE WHEN coalesce(c.client_type, 'gym') = 'online_coaching' THEN 0::bigint
       ELSE GREATEST(0::bigint, b.used - b.purchased) END AS sessions_unpaid,
  lp.price AS price_per_session,
  CASE WHEN coalesce(c.client_type, 'gym') = 'online_coaching' OR lp.price IS NULL THEN NULL
       ELSE round(GREATEST(0::bigint, b.used - b.purchased) * lp.price) END AS debt_amount,
  coalesce(c.client_type, 'gym') AS client_type,
  c.trainer_id,
  c.status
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

SELECT count(*) FILTER (WHERE sessions_unpaid > 0) AS clients_with_debt,
       coalesce(sum(sessions_unpaid), 0) AS unpaid_sessions,
       coalesce(sum(debt_amount), 0) AS debt_uah
  FROM client_session_balance;
