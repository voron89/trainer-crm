-- ============================================================
-- Миграция 18 — защита рассылок smooth-action (этап 0)
--
-- 1. app_secrets: секрет для плановых рассылок. Создаётся здесь же случайным,
--    копировать его никуда не нужно: функция читает его из базы сама.
-- 2. take_rate_slot(): ограничение частоты для публичной формы заявки.
-- 3. Задачи pg_cron, которые вызывают smooth-action, начинают передавать секрет.
--
-- Выполнять в Supabase SQL Editor целиком, ДО деплоя новой smooth-action.
-- Повторный запуск безопасен.
-- ============================================================


-- ── Секрет ───────────────────────────────────────────────────
-- RLS включён, политик нет: читают только service_role и владелец базы (pg_cron).

CREATE TABLE IF NOT EXISTS app_secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE app_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_secrets FROM PUBLIC, anon, authenticated;
GRANT SELECT ON app_secrets TO service_role;

INSERT INTO app_secrets (name, value)
VALUES ('cron_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT (name) DO NOTHING;


-- ── Ограничение частоты ──────────────────────────────────────

CREATE TABLE IF NOT EXISTS rate_slots (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS rate_slots_key_idx ON rate_slots(key, created_at);
ALTER TABLE rate_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rate_slots FROM PUBLIC, anon, authenticated;

-- true — место есть и оно занято этим вызовом, false — лимит исчерпан
CREATE OR REPLACE FUNCTION take_rate_slot(p_key TEXT, p_max INT, p_window_sec INT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Одновременные вызовы с одним ключом идут по очереди
  PERFORM pg_advisory_xact_lock(hashtext(p_key));
  DELETE FROM rate_slots WHERE created_at < NOW() - INTERVAL '1 day';
  IF (SELECT count(*) FROM rate_slots
       WHERE key = p_key AND created_at > NOW() - make_interval(secs => p_window_sec)) >= p_max THEN
    RETURN FALSE;
  END IF;
  INSERT INTO rate_slots (key) VALUES (p_key);
  RETURN TRUE;
END;
$$;
REVOKE ALL ON FUNCTION take_rate_slot(TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION take_rate_slot(TEXT, INT, INT) TO service_role;


-- ── Задачи pg_cron ───────────────────────────────────────────
-- Адрес, тип рассылки и прежний ключ Authorization берутся из самой задачи,
-- расписание не меняется. Задачи с другим содержанием не трогаем:
-- их покажет проверка внизу.

DO $$
DECLARE
  j RECORD;
  v_url TEXT;
  v_type TEXT;
  v_bearer TEXT;
BEGIN
  FOR j IN SELECT jobid, command FROM cron.job
            WHERE command LIKE '%/smooth-action%' AND command NOT LIKE '%x-cron-secret%'
  LOOP
    v_url := substring(j.command FROM 'https://[A-Za-z0-9.-]+/functions/v1/smooth-action');
    v_type := substring(j.command FROM '(upcoming_sessions|low_balance|remind_all_clients)');
    v_bearer := substring(j.command FROM 'Bearer ([A-Za-z0-9._-]+)');
    CONTINUE WHEN v_url IS NULL OR v_type IS NULL;

    PERFORM cron.alter_job(j.jobid, command := format(
      $cmd$
  SELECT net.http_post(
    url := %L,
    headers := jsonb_strip_nulls(jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', %L::text,
      'x-cron-secret', (SELECT value FROM public.app_secrets WHERE name = 'cron_secret'))),
    body := jsonb_build_object('type', %L::text)
  );
$cmd$, v_url, 'Bearer ' || v_bearer, v_type));
  END LOOP;
END;
$$;


-- ── Проверка ─────────────────────────────────────────────────

SELECT
  (SELECT count(*) FROM app_secrets WHERE name = 'cron_secret') AS cron_secret,               -- должно быть 1
  (SELECT count(*) FROM cron.job WHERE command LIKE '%/smooth-action%') AS smooth_action_jobs, -- сколько задач всего
  (SELECT count(*) FROM cron.job WHERE command LIKE '%/smooth-action%'
      AND command NOT LIKE '%x-cron-secret%') AS jobs_without_secret;                          -- должно быть 0
