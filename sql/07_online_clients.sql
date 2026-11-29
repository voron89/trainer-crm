-- ============================================================
-- Миграция 07 — онлайн-клиенты
--
-- clients.client_type:
--   gym              — тренировки в зале, пакетами, с арендой зала
--   online_coaching  — онлайн-ведение, оплата помесячно (период в payments)
--   online_training  — онлайн-тренировки по видеосвязи, пакетами, без аренды
-- clients.meeting_link — ссылка на созвон для онлайн-тренировок
-- payments.period_start / period_end — оплаченный период ведения
-- Повторный запуск безопасен.
-- ============================================================

ALTER TABLE clients ADD COLUMN IF NOT EXISTS client_type TEXT NOT NULL DEFAULT 'gym';
ALTER TABLE clients ADD COLUMN IF NOT EXISTS meeting_link TEXT;

ALTER TABLE clients DROP CONSTRAINT IF EXISTS clients_client_type_check;
ALTER TABLE clients ADD CONSTRAINT clients_client_type_check
  CHECK (client_type IN ('gym', 'online_coaching', 'online_training'));

ALTER TABLE payments ADD COLUMN IF NOT EXISTS period_start DATE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS period_end DATE;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_period_check;
ALTER TABLE payments ADD CONSTRAINT payments_period_check
  CHECK (period_end IS NULL OR period_start IS NULL OR period_end >= period_start);

-- У оплаты ведения нет количества тренировок и цены за тренировку
ALTER TABLE payments ALTER COLUMN package_size DROP NOT NULL;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'payments' AND column_name = 'price_per_session') THEN
    ALTER TABLE payments ALTER COLUMN price_per_session DROP NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS payments_period_end_idx ON payments(client_id, period_end)
  WHERE period_end IS NOT NULL;

-- Проверка
SELECT client_type, count(*) FROM clients GROUP BY client_type;
