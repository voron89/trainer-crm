-- ============================================================
-- Миграция 16 — чат тренера с клиентом
--
--  • chat_messages — переписка. Клиент видит и пишет только в свой чат,
--    тренер — только в чаты своих клиентов. Владелец сети чужие чаты
--    не видит, в архив владельца переписка не попадает.
--  • отправленное сообщение нельзя изменить; «прочитано» ставит chat_mark_read()
--  • фото лежат в приватном бакете client-reports, папка = id клиента
--  • клиент удалил аккаунт — его переписка удаляется
--
-- Нужна миграция 11 (my_client_ids и бакет client-reports).
-- Существующие таблицы и данные не меняет. Повторный запуск безопасен.
-- ============================================================

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('client', 'trainer')),
  body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000),
  photos TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(photos) <= 10),
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'bot')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ,          -- прочитал собеседник
  notified_at TIMESTAMPTZ,      -- собеседнику ушло уведомление в Telegram
  CHECK (btrim(body) <> '' OR cardinality(photos) > 0)
);

CREATE INDEX IF NOT EXISTS chat_messages_client_idx ON chat_messages(client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS chat_messages_unread_idx ON chat_messages(client_id, sender) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_messages_notify_idx ON chat_messages(created_at) WHERE notified_at IS NULL;


-- ── Доступ ──────────────────────────────────────────────────

ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON chat_messages FROM anon, authenticated;
GRANT SELECT, INSERT ON chat_messages TO authenticated;
GRANT ALL ON chat_messages TO service_role;

-- Чаты, в которых участвует текущий пользователь
CREATE OR REPLACE FUNCTION my_chat_ids()
RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM clients WHERE profile_id = auth.uid() OR trainer_id = auth.uid()
$$;
REVOKE ALL ON FUNCTION my_chat_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION my_chat_ids() TO authenticated;

DROP POLICY IF EXISTS "Chat: read own" ON chat_messages;
CREATE POLICY "Chat: read own" ON chat_messages
  FOR SELECT TO authenticated USING (client_id IN (SELECT my_chat_ids()));

DROP POLICY IF EXISTS "Chat: write own" ON chat_messages;
CREATE POLICY "Chat: write own" ON chat_messages
  FOR INSERT TO authenticated WITH CHECK (client_id IN (SELECT my_chat_ids()));

-- Кто отправитель и когда — решает база, а не браузер.
-- Сервер (бот) работает без auth.uid() и задаёт поля сам.
CREATE OR REPLACE FUNCTION chat_messages_guard()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.sender := CASE WHEN EXISTS (SELECT 1 FROM clients WHERE id = NEW.client_id AND trainer_id = auth.uid())
                       THEN 'trainer' ELSE 'client' END;
    NEW.source := 'app';
    NEW.read_at := NULL;
    NEW.notified_at := NULL;
  END IF;
  NEW.created_at := clock_timestamp();
  IF EXISTS (SELECT 1 FROM unnest(NEW.photos) p WHERE p NOT LIKE NEW.client_id::text || '/%') THEN
    RAISE EXCEPTION 'Неверный путь к фото';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS chat_messages_guard_trg ON chat_messages;
CREATE TRIGGER chat_messages_guard_trg
  BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_messages_guard();

-- Отметить прочитанным то, что написал собеседник, — до последнего увиденного
CREATE OR REPLACE FUNCTION chat_mark_read(p_client UUID, p_upto TIMESTAMPTZ)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  other TEXT;
  n INT;
BEGIN
  SELECT CASE WHEN trainer_id = auth.uid() THEN 'client' WHEN profile_id = auth.uid() THEN 'trainer' END
    INTO other FROM clients WHERE id = p_client;
  IF other IS NULL THEN
    RAISE EXCEPTION 'Нет доступа';
  END IF;
  UPDATE chat_messages SET read_at = now()
   WHERE client_id = p_client AND sender = other AND read_at IS NULL AND created_at <= p_upto;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION chat_mark_read(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION chat_mark_read(UUID, TIMESTAMPTZ) TO authenticated;

-- Список чатов тренера: последнее сообщение и сколько не прочитано
CREATE OR REPLACE FUNCTION chat_threads()
RETURNS TABLE (client_id UUID, full_name TEXT, status TEXT, has_app BOOLEAN, has_bot BOOLEAN,
               last_body TEXT, last_photos INT, last_sender TEXT, last_at TIMESTAMPTZ, unread INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.full_name, c.status::text, c.profile_id IS NOT NULL, c.telegram_chat_id IS NOT NULL,
         left(m.body, 140), cardinality(m.photos), m.sender, m.created_at,
         (SELECT count(*)::int FROM chat_messages u WHERE u.client_id = c.id AND u.sender = 'client' AND u.read_at IS NULL)
    FROM clients c
    LEFT JOIN LATERAL (SELECT * FROM chat_messages x WHERE x.client_id = c.id ORDER BY x.created_at DESC LIMIT 1) m ON TRUE
   WHERE c.trainer_id = auth.uid()
   ORDER BY m.created_at DESC NULLS LAST, c.full_name
$$;
REVOKE ALL ON FUNCTION chat_threads() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION chat_threads() TO authenticated;


-- ── Фото от тренера (клиент загружать уже может, миграция 11) ──

DROP POLICY IF EXISTS "Chat photos: trainer uploads" ON storage.objects;
CREATE POLICY "Chat photos: trainer uploads" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'client-reports'
              AND (storage.foldername(name))[1] IN (SELECT id::text FROM clients WHERE trainer_id = auth.uid()));


-- ── Клиент удалил аккаунт ───────────────────────────────────
-- delete-account обезличивает карточку; переписка — личные данные, её стираем

CREATE OR REPLACE FUNCTION chat_forget_client()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM chat_messages WHERE client_id = NEW.id;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS chat_forget_client_trg ON clients;
CREATE TRIGGER chat_forget_client_trg
  AFTER UPDATE OF profile_id ON clients FOR EACH ROW
  WHEN (OLD.profile_id IS NOT NULL AND NEW.profile_id IS NULL AND NEW.full_name = 'Удалённый пользователь')
  EXECUTE FUNCTION chat_forget_client();

NOTIFY pgrst, 'reload schema';

-- ── Проверка: должно быть 1, 2, 4 ───────────────────────────
SELECT
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename = 'chat_messages' AND rowsecurity) AS tables,
  (SELECT count(*) FROM pg_policies WHERE tablename = 'chat_messages') AS policies,
  (SELECT count(*) FROM pg_proc WHERE proname IN ('my_chat_ids', 'chat_messages_guard', 'chat_mark_read', 'chat_threads')) AS functions;
