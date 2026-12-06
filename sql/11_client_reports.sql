-- ============================================================
-- Миграция 11 — отчёты клиентов на онлайн-ведении
--
--  • client_reports — отчёты по питанию (фото) и тренировкам (текст)
--      питание: один отчёт на клиента в день, фото дописываются в него
--      тренировка: каждый присланный текст — отдельный отчёт
--  • фото — в приватном бакете client-reports, папка = id клиента
--  • тренер отмечает «просмотрено» и комментирует; клиент видит комментарий
--  • напоминание клиенту, если нет отчётов N дней (clients.report_remind_days)
-- Повторный запуск безопасен.
-- ============================================================


-- ── Таблица ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS client_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  trainer_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('nutrition', 'workout')),
  report_date DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Europe/Kyiv')::date,
  text TEXT,
  photos TEXT[] NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'bot')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at TIMESTAMPTZ,                 -- тренер открыл
  trainer_comment TEXT,
  comment_at TIMESTAMPTZ,
  comment_sent_at TIMESTAMPTZ,         -- комментарий отправлен клиенту в бот
  trainer_notified_at TIMESTAMPTZ      -- тренеру ушло уведомление в Telegram
);

CREATE INDEX IF NOT EXISTS client_reports_client_idx ON client_reports(client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS client_reports_unseen_idx ON client_reports(trainer_id) WHERE seen_at IS NULL;
CREATE INDEX IF NOT EXISTS client_reports_notify_idx ON client_reports(created_at) WHERE trainer_notified_at IS NULL;
CREATE INDEX IF NOT EXISTS client_reports_comment_idx ON client_reports(comment_at) WHERE comment_sent_at IS NULL AND comment_at IS NOT NULL;
-- Питание: один отчёт в день, фото альбома дописываются в него
CREATE UNIQUE INDEX IF NOT EXISTS client_reports_nutrition_day
  ON client_reports(client_id, report_date) WHERE kind = 'nutrition';

-- Напоминание клиенту: через сколько дней без отчётов (NULL — не напоминать)
ALTER TABLE clients ADD COLUMN IF NOT EXISTS report_remind_days INT DEFAULT 2;
ALTER TABLE clients DROP CONSTRAINT IF EXISTS clients_report_remind_days_check;
ALTER TABLE clients ADD CONSTRAINT clients_report_remind_days_check
  CHECK (report_remind_days IS NULL OR report_remind_days BETWEEN 1 AND 14);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS report_reminded_at TIMESTAMPTZ;


-- ── Доступ ──────────────────────────────────────────────────

-- Карточки клиента, привязанные к текущему пользователю
CREATE OR REPLACE FUNCTION my_client_ids()
RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM clients WHERE profile_id = auth.uid()
$$;
REVOKE ALL ON FUNCTION my_client_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION my_client_ids() TO authenticated;

ALTER TABLE client_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_reports FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON client_reports TO authenticated;

DROP POLICY IF EXISTS "Client reads own reports" ON client_reports;
CREATE POLICY "Client reads own reports" ON client_reports
  FOR SELECT TO authenticated USING (client_id IN (SELECT my_client_ids()));

DROP POLICY IF EXISTS "Client adds reports" ON client_reports;
CREATE POLICY "Client adds reports" ON client_reports
  FOR INSERT TO authenticated WITH CHECK (client_id IN (SELECT my_client_ids()));

DROP POLICY IF EXISTS "Client edits own reports" ON client_reports;
CREATE POLICY "Client edits own reports" ON client_reports
  FOR UPDATE TO authenticated
  USING (client_id IN (SELECT my_client_ids())) WITH CHECK (client_id IN (SELECT my_client_ids()));

DROP POLICY IF EXISTS "Client deletes own reports" ON client_reports;
CREATE POLICY "Client deletes own reports" ON client_reports
  FOR DELETE TO authenticated USING (client_id IN (SELECT my_client_ids()));

DROP POLICY IF EXISTS "Trainer reads reports" ON client_reports;
CREATE POLICY "Trainer reads reports" ON client_reports
  FOR SELECT TO authenticated USING (trainer_id = auth.uid());

DROP POLICY IF EXISTS "Trainer reviews reports" ON client_reports;
CREATE POLICY "Trainer reviews reports" ON client_reports
  FOR UPDATE TO authenticated USING (trainer_id = auth.uid()) WITH CHECK (trainer_id = auth.uid());

DROP POLICY IF EXISTS "Trainer deletes reports" ON client_reports;
CREATE POLICY "Trainer deletes reports" ON client_reports
  FOR DELETE TO authenticated USING (trainer_id = auth.uid());


-- Кто что может менять: клиент — содержимое, тренер — просмотр и комментарий.
-- Сервер (бот, рассылки) работает без auth.uid() и меняет всё.
CREATE OR REPLACE FUNCTION client_reports_guard()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT trainer_id INTO NEW.trainer_id FROM clients WHERE id = NEW.client_id;
    IF NEW.trainer_id IS NULL THEN
      RAISE EXCEPTION 'Клиент не найден';
    END IF;
    IF auth.uid() IS NOT NULL THEN
      NEW.source := 'app';
      NEW.seen_at := NULL;
      NEW.trainer_comment := NULL;
      NEW.comment_at := NULL;
      NEW.comment_sent_at := NULL;
      NEW.trainer_notified_at := NULL;
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  NEW.client_id := OLD.client_id;
  NEW.trainer_id := OLD.trainer_id;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();

  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF auth.uid() = OLD.trainer_id THEN
    NEW.kind := OLD.kind;
    NEW.report_date := OLD.report_date;
    NEW.text := OLD.text;
    NEW.photos := OLD.photos;
    NEW.source := OLD.source;
    NEW.trainer_notified_at := OLD.trainer_notified_at;
    NEW.trainer_comment := nullif(btrim(NEW.trainer_comment), '');
    IF NEW.trainer_comment IS DISTINCT FROM OLD.trainer_comment THEN
      NEW.comment_at := CASE WHEN NEW.trainer_comment IS NULL THEN NULL ELSE now() END;
      NEW.comment_sent_at := NULL;
      NEW.seen_at := coalesce(NEW.seen_at, now());
    ELSE
      NEW.comment_at := OLD.comment_at;
      NEW.comment_sent_at := OLD.comment_sent_at;
    END IF;
  ELSE
    -- клиент: изменил содержимое — тренер увидит отчёт как новый
    NEW.kind := OLD.kind;
    NEW.source := OLD.source;
    NEW.seen_at := CASE WHEN NEW.text IS DISTINCT FROM OLD.text OR NEW.photos IS DISTINCT FROM OLD.photos
                        THEN NULL ELSE OLD.seen_at END;
    NEW.trainer_comment := OLD.trainer_comment;
    NEW.comment_at := OLD.comment_at;
    NEW.comment_sent_at := OLD.comment_sent_at;
    NEW.trainer_notified_at := OLD.trainer_notified_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS client_reports_guard_trg ON client_reports;
CREATE TRIGGER client_reports_guard_trg
  BEFORE INSERT OR UPDATE ON client_reports
  FOR EACH ROW EXECUTE FUNCTION client_reports_guard();


-- Фото к отчёту по питанию за день: создаёт отчёт или дописывает в него.
-- Вызывают клиент (кабинет) и бот (сервер). Альбом из Telegram приходит
-- несколькими запросами сразу — ON CONFLICT не даёт создать два отчёта.
CREATE OR REPLACE FUNCTION add_nutrition_photos(p_client UUID, p_paths TEXT[], p_text TEXT DEFAULT NULL,
                                                p_date DATE DEFAULT NULL, p_source TEXT DEFAULT 'app')
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r client_reports;
  existed BOOLEAN;
  d DATE := coalesce(p_date, (now() AT TIME ZONE 'Europe/Kyiv')::date);
  t TEXT := nullif(btrim(p_text), '');
BEGIN
  IF auth.uid() IS NOT NULL AND p_client NOT IN (SELECT my_client_ids()) THEN
    RAISE EXCEPTION 'Нет доступа';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(coalesce(p_paths, '{}')) x WHERE x NOT LIKE p_client::text || '/%') THEN
    RAISE EXCEPTION 'Неверный путь к фото';
  END IF;

  existed := EXISTS (SELECT 1 FROM client_reports WHERE client_id = p_client AND report_date = d AND kind = 'nutrition');

  INSERT INTO client_reports (client_id, trainer_id, kind, report_date, text, photos, source)
  VALUES (p_client, '00000000-0000-0000-0000-000000000000', 'nutrition', d, t, coalesce(p_paths, '{}'),
          CASE WHEN auth.uid() IS NULL AND p_source = 'bot' THEN 'bot' ELSE 'app' END)
  ON CONFLICT (client_id, report_date) WHERE kind = 'nutrition' DO UPDATE
    SET photos = client_reports.photos || EXCLUDED.photos,
        text = CASE WHEN EXCLUDED.text IS NULL THEN client_reports.text
                    WHEN client_reports.text IS NULL THEN EXCLUDED.text
                    ELSE client_reports.text || E'\n' || EXCLUDED.text END,
        seen_at = NULL,
        updated_at = now()
  RETURNING * INTO r;

  RETURN jsonb_build_object('id', r.id, 'created', NOT existed, 'photos', cardinality(r.photos),
                            'trainer_notified_at', r.trainer_notified_at);
END;
$$;
REVOKE ALL ON FUNCTION add_nutrition_photos(UUID, TEXT[], TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION add_nutrition_photos(UUID, TEXT[], TEXT, DATE, TEXT) TO authenticated, service_role;


-- Клиенты, которым пора напомнить про отчёт (для tg-cron)
CREATE OR REPLACE FUNCTION clients_due_report_reminder()
RETURNS TABLE (id UUID, full_name TEXT, telegram_chat_id TEXT, days INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.full_name, c.telegram_chat_id, c.report_remind_days
    FROM clients c
   WHERE c.client_type = 'online_coaching'
     AND c.status = 'active'
     AND c.telegram_chat_id IS NOT NULL
     AND c.report_remind_days IS NOT NULL
     AND c.created_at < now() - make_interval(days => c.report_remind_days)
     AND (c.report_reminded_at IS NULL OR c.report_reminded_at < now() - make_interval(days => c.report_remind_days) + INTERVAL '2 hours')
     AND NOT EXISTS (SELECT 1 FROM client_reports r
                      WHERE r.client_id = c.id
                        AND r.created_at > now() - make_interval(days => c.report_remind_days))
$$;
REVOKE ALL ON FUNCTION clients_due_report_reminder() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION clients_due_report_reminder() TO service_role;


-- ── Архив владельца ─────────────────────────────────────────

DROP TRIGGER IF EXISTS archive_trg ON client_reports;
CREATE TRIGGER archive_trg AFTER INSERT OR UPDATE OR DELETE ON client_reports
  FOR EACH ROW EXECUTE FUNCTION archive_row();


-- ── Фото: приватный бакет, папка = id клиента ───────────────

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('client-reports', 'client-reports', FALSE, 10485760,
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
ON CONFLICT (id) DO UPDATE
  SET public = FALSE, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Reports photos: client uploads" ON storage.objects;
CREATE POLICY "Reports photos: client uploads" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'client-reports'
              AND (storage.foldername(name))[1] IN (SELECT x::text FROM my_client_ids() x));

DROP POLICY IF EXISTS "Reports photos: read" ON storage.objects;
CREATE POLICY "Reports photos: read" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'client-reports'
         AND ((storage.foldername(name))[1] IN (SELECT x::text FROM my_client_ids() x)
              OR (storage.foldername(name))[1] IN (SELECT id::text FROM clients WHERE trainer_id = auth.uid())));

DROP POLICY IF EXISTS "Reports photos: client deletes" ON storage.objects;
CREATE POLICY "Reports photos: client deletes" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'client-reports'
         AND (storage.foldername(name))[1] IN (SELECT x::text FROM my_client_ids() x));


-- ── Проверка ─────────────────────────────────────────────────

SELECT
  (SELECT count(*) FROM client_reports) AS reports,
  (SELECT count(*) FROM storage.buckets WHERE id = 'client-reports') AS bucket,           -- 1
  (SELECT count(*) FROM clients WHERE client_type = 'online_coaching') AS coaching_clients;
