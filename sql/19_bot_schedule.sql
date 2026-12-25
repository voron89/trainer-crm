-- ============================================================
-- Миграция 19 — расписание через бота (этап 2)
--
-- 1. bot_drafts: черновики команд тренера. Бот ничего не пишет в расписание,
--    пока тренер не нажмёт кнопку под черновиком.
-- 2. schedule_conflicts(): пересечения серии с расписанием тренера. Одна функция
--    и для показа, и для добавления, чтобы они не расходились.
-- 3. apply_schedule_draft(): добавление серии одной транзакцией.
--
-- Выполнять в Supabase SQL Editor целиком, ДО деплоя новой tg-bot.
-- Повторный запуск безопасен.
-- ============================================================


-- ── Черновики ────────────────────────────────────────────────
-- RLS включён, политик нет: читает и пишет только бот (service_role).

CREATE TABLE IF NOT EXISTS bot_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trainer_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  message_id BIGINT NOT NULL,
  kind TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'applied', 'cancelled')),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '1 day',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Telegram может прислать одно сообщение дважды: второй черновик не создастся
  UNIQUE (chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS bot_drafts_trainer_idx ON bot_drafts(trainer_id, created_at);
ALTER TABLE bot_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bot_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON bot_drafts TO service_role;


-- ── Пересечения ──────────────────────────────────────────────
-- Как в окне «Серия тренировок»: по интервалам, отменённые не считаются.

CREATE OR REPLACE FUNCTION schedule_conflicts(p_trainer UUID, p_slots TIMESTAMPTZ[], p_duration INT)
RETURNS TABLE (slot TIMESTAMPTZ, busy_at TIMESTAMPTZ, full_name TEXT)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT DISTINCT ON (t.slot) t.slot, s.scheduled_at, c.full_name
    FROM unnest(p_slots) AS t(slot)
    JOIN schedule s
      ON s.trainer_id = p_trainer
     AND s.status <> 'cancelled'
     AND s.scheduled_at < t.slot + make_interval(mins => p_duration)
     AND t.slot < s.scheduled_at + make_interval(mins => coalesce(s.duration_minutes, 60))
    LEFT JOIN clients c ON c.id = s.client_id
   ORDER BY t.slot, s.scheduled_at;
$$;
REVOKE ALL ON FUNCTION schedule_conflicts(UUID, TIMESTAMPTZ[], INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION schedule_conflicts(UUID, TIMESTAMPTZ[], INT) TO service_role;


-- ── Добавление серии ─────────────────────────────────────────
-- payload черновика: client_id, duration, slots[], conflicts[] (что было показано тренеру).
-- p_skip: true — «Без пересечений», false — «Добавить всё».
-- result: applied | already | gone | client | past | conflicts.
-- Всё, кроме applied, ничего не меняет.

CREATE OR REPLACE FUNCTION apply_schedule_draft(p_draft UUID, p_trainer UUID, p_skip BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d bot_drafts%ROWTYPE;
  v_client UUID;
  v_duration INT;
  v_shown TIMESTAMPTZ[];
  v_slots TIMESTAMPTZ[];
  v_added INT;
BEGIN
  -- Два черновика одного тренера добавляются по очереди
  PERFORM pg_advisory_xact_lock(hashtext('bot_drafts:' || p_trainer::text));

  SELECT * INTO d FROM bot_drafts
   WHERE id = p_draft AND trainer_id = p_trainer AND kind = 'series' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  IF d.status = 'applied' THEN RETURN jsonb_build_object('result', 'already'); END IF;
  IF d.status <> 'draft' OR d.expires_at < NOW() OR d.payload->>'step' IS DISTINCT FROM 'confirm' THEN
    RETURN jsonb_build_object('result', 'gone');
  END IF;

  v_client := (d.payload->>'client_id')::uuid;
  v_duration := (d.payload->>'duration')::int;
  SELECT coalesce(array_agg(x::timestamptz), '{}') INTO v_shown
    FROM jsonb_array_elements_text(d.payload->'conflicts') AS x;
  SELECT coalesce(array_agg(x::timestamptz ORDER BY x::timestamptz), '{}') INTO v_slots
    FROM jsonb_array_elements_text(d.payload->'slots') AS x
   WHERE NOT (p_skip AND x::timestamptz = ANY (v_shown));

  -- С момента показа клиента могли удалить, завершить или перевести на ведение
  PERFORM 1 FROM clients
   WHERE id = v_client AND trainer_id = p_trainer AND status IN ('active', 'pause')
     AND coalesce(client_type, 'gym') <> 'online_coaching';
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'client'); END IF;

  IF cardinality(v_slots) = 0 THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  IF v_slots[1] <= NOW() THEN RETURN jsonb_build_object('result', 'past'); END IF;

  -- Появились пересечения, которых тренер не видел
  IF EXISTS (SELECT 1 FROM schedule_conflicts(p_trainer, v_slots, v_duration) c
              WHERE NOT (c.slot = ANY (v_shown))) THEN
    RETURN jsonb_build_object('result', 'conflicts');
  END IF;

  INSERT INTO schedule (client_id, trainer_id, scheduled_at, duration_minutes, status)
  SELECT v_client, p_trainer, s, v_duration, 'planned' FROM unnest(v_slots) AS s;
  GET DIAGNOSTICS v_added = ROW_COUNT;

  UPDATE bot_drafts SET status = 'applied' WHERE id = d.id;
  RETURN jsonb_build_object('result', 'applied', 'added', v_added);
END;
$$;
REVOKE ALL ON FUNCTION apply_schedule_draft(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION apply_schedule_draft(UUID, UUID, BOOLEAN) TO service_role;


-- ── Проверка ─────────────────────────────────────────────────

SELECT
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.bot_drafts'::regclass) AS drafts_rls,          -- true
  has_table_privilege('authenticated', 'public.bot_drafts', 'SELECT') AS drafts_open,                     -- false
  has_function_privilege('authenticated', 'public.apply_schedule_draft(uuid,uuid,boolean)', 'EXECUTE') AS apply_open,  -- false
  has_function_privilege('service_role', 'public.apply_schedule_draft(uuid,uuid,boolean)', 'EXECUTE') AS bot_can_apply; -- true
