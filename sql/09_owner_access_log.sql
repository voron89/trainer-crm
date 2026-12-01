-- ============================================================
-- Миграция 09 — журнал просмотров владельца
--
-- Каждый раз, когда владелец открывает статистику тренера, список его
-- клиентов, карточку клиента или выгружает базу, сюда пишется строка.
-- Тренер видит записи о себе в «Профиль → Мои данные».
-- Из приложения записи не меняются и не удаляются (политик на это нет).
-- Повторный запуск безопасен.
-- ============================================================

CREATE TABLE IF NOT EXISTS owner_access_log (
  id BIGSERIAL PRIMARY KEY,
  owner_id UUID NOT NULL,
  trainer_id UUID NOT NULL,
  client_id UUID,
  action TEXT NOT NULL CHECK (action IN ('stats', 'clients', 'client_card', 'export')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS owner_access_log_trainer_idx ON owner_access_log(trainer_id, created_at DESC);

ALTER TABLE owner_access_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON owner_access_log FROM anon, authenticated;
GRANT SELECT ON owner_access_log TO authenticated;

DROP POLICY IF EXISTS "Trainer reads own log" ON owner_access_log;
CREATE POLICY "Trainer reads own log" ON owner_access_log
  FOR SELECT TO authenticated USING (trainer_id = auth.uid());

DROP POLICY IF EXISTS "Owner reads log" ON owner_access_log;
CREATE POLICY "Owner reads log" ON owner_access_log
  FOR SELECT TO authenticated USING (is_owner());
-- INSERT/UPDATE/DELETE политик нет: пишет только функция ниже

-- Запись просмотра. Свои данные владельца не логируются; один и тот же
-- просмотр чаще раза в 30 минут не дублируется (кроме выгрузки).
CREATE OR REPLACE FUNCTION log_owner_view(p_action TEXT, p_trainers UUID[], p_client UUID DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t UUID;
BEGIN
  IF NOT is_owner() THEN RETURN; END IF;
  FOREACH t IN ARRAY coalesce(p_trainers, '{}') LOOP
    CONTINUE WHEN t IS NULL OR t = auth.uid();
    CONTINUE WHEN p_action <> 'export' AND EXISTS (
      SELECT 1 FROM owner_access_log
       WHERE trainer_id = t AND action = p_action
         AND client_id IS NOT DISTINCT FROM p_client
         AND created_at > NOW() - INTERVAL '30 minutes');
    INSERT INTO owner_access_log (owner_id, trainer_id, client_id, action)
    VALUES (auth.uid(), t, p_client, p_action);
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION log_owner_view(TEXT, UUID[], UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION log_owner_view(TEXT, UUID[], UUID) TO authenticated;

SELECT count(*) AS log_rows FROM owner_access_log;
