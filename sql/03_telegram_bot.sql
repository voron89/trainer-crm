-- ============================================================
-- Миграция 03 — Telegram-бот, этап 1 (посещаемость)
-- Выполнять в Supabase SQL Editor целиком. Повторный запуск безопасен.
-- ============================================================


-- ── Привязка клиентов к боту ─────────────────────────────────
-- Клиент открывает ссылку t.me/<бот>?start=c_<код>, бот по коду
-- находит карточку и сохраняет chat_id. Код случайный, по id клиента
-- привязку не угадать.

ALTER TABLE clients ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS tg_link_code TEXT;

UPDATE clients SET tg_link_code = replace(gen_random_uuid()::text, '-', '')
WHERE tg_link_code IS NULL;

ALTER TABLE clients ALTER COLUMN tg_link_code
  SET DEFAULT replace(gen_random_uuid()::text, '-', '');

CREATE UNIQUE INDEX IF NOT EXISTS clients_tg_link_code_idx ON clients(tg_link_code);
CREATE INDEX IF NOT EXISTS clients_tg_chat_idx ON clients(telegram_chat_id);


-- ── Привязка тренера ─────────────────────────────────────────
-- Вместо ручного ввода chat_id: кнопка в настройках → t.me/<бот>?start=t_<код>

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS notify_telegram BOOLEAN DEFAULT TRUE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS tg_link_code TEXT;

UPDATE profiles SET tg_link_code = replace(gen_random_uuid()::text, '-', '')
WHERE tg_link_code IS NULL AND role = 'trainer';

ALTER TABLE profiles ALTER COLUMN tg_link_code
  SET DEFAULT replace(gen_random_uuid()::text, '-', '');

CREATE UNIQUE INDEX IF NOT EXISTS profiles_tg_link_code_idx ON profiles(tg_link_code);


-- ── Подтверждение тренировок ─────────────────────────────────

ALTER TABLE schedule ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;
ALTER TABLE schedule ADD COLUMN IF NOT EXISTS client_response TEXT
  CHECK (client_response IN ('confirmed', 'reschedule', 'cancelled'));
ALTER TABLE schedule ADD COLUMN IF NOT EXISTS client_responded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS schedule_reminder_idx
  ON schedule(scheduled_at) WHERE status = 'planned' AND reminder_sent_at IS NULL;

-- Тренер перенёс тренировку — напоминание и ответ клиента сбрасываются,
-- иначе по новому времени клиент не получит напоминание.
CREATE OR REPLACE FUNCTION schedule_reset_reminder()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at THEN
    NEW.reminder_sent_at := NULL;
    NEW.client_response := NULL;
    NEW.client_responded_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS schedule_reset_reminder_trg ON schedule;
CREATE TRIGGER schedule_reset_reminder_trg
  BEFORE UPDATE OF scheduled_at ON schedule
  FOR EACH ROW EXECUTE FUNCTION schedule_reset_reminder();


-- ── Расписание задач (pg_cron + pg_net) ──────────────────────
-- Перед запуском замени две вещи:
--   <PROJECT_REF>   — id проекта из URL (xxxx.supabase.co)
--   <CRON_SECRET>   — то же значение, что в `supabase secrets set TG_CRON_SECRET=...`

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- Повторный запуск не плодит дубли
SELECT cron.unschedule(jobname) FROM cron.job
WHERE jobname IN ('tg-reminders', 'tg-morning');

-- Напоминания клиентам: каждые 10 минут ищем тренировки в ближайшие 2 часа
SELECT cron.schedule('tg-reminders', '*/10 * * * *', $$
  SELECT net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/tg-cron?job=reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '<CRON_SECRET>'),
    body := '{}'::jsonb
  );
$$);

-- Утренняя сводка тренеру: запуск каждый час, функция сама шлёт только в 8:00 по Киеву.
-- Так не ломается при переходе на летнее время.
SELECT cron.schedule('tg-morning', '0 * * * *', $$
  SELECT net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/tg-cron?job=morning',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '<CRON_SECRET>'),
    body := '{}'::jsonb
  );
$$);


-- ── Проверка ─────────────────────────────────────────────────

SELECT
  (SELECT COUNT(*) FROM clients WHERE tg_link_code IS NULL) AS clients_without_code,  -- должно быть 0
  (SELECT COUNT(*) FROM cron.job WHERE jobname LIKE 'tg-%') AS tg_cron_jobs;           -- должно быть 2
