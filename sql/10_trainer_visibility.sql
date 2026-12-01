-- ============================================================
-- Миграция 10 — тренер сам решает, что видит владелец
--
--  • profiles.owner_visibility — переключатели тренера:
--      stats     статистика (доход, аренда, тренировки — без имён)
--      clients   список клиентов (имя, статус, тип)
--      contacts  контакты клиентов (телефон, email)
--      notes     цели, заметки, дата рождения
--      payments  оплаты по клиентам
--      schedule  тренировки по клиентам
--      programs  программы тренировок
--  • Владелец больше не читает рабочие таблицы тренеров напрямую.
--    Данные тренеров он получает только через owner_network(),
--    которая отдаёт лишь включённое тренером.
--  • Архив владельца (owner_archive) не меняется и виден владельцу всегда.
-- Повторный запуск безопасен.
-- ============================================================

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS owner_visibility JSONB NOT NULL
  DEFAULT '{"stats":true,"clients":true,"contacts":true,"notes":true,"payments":true,"schedule":true,"programs":true}';


-- ── Прямой доступ владельца к рабочим таблицам убираем ──────
-- (профили тренеров — имя, дата регистрации — владелец по-прежнему видит)

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'clients', 'schedule', 'payments', 'gym_rent', 'client_requests',
    'training_programs', 'workouts', 'exercises', 'exercise_sets', 'set_logs', 'workout_logs'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "Owner reads all" ON public.%I', t);
    END IF;
  END LOOP;
END $$;


-- ── Данные сети для владельца с учётом настроек тренеров ────

CREATE OR REPLACE FUNCTION owner_network()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  out JSONB := '[]'::jsonb;
  t RECORD;
  v JSONB;
  ok JSONB;
  pay_from DATE := least(date_trunc('year', now() AT TIME ZONE 'Europe/Kyiv'),
                         date_trunc('month', now() AT TIME ZONE 'Europe/Kyiv') - INTERVAL '1 month')::date;
  ses_from TIMESTAMPTZ := (date_trunc('month', now() AT TIME ZONE 'Europe/Kyiv') - INTERVAL '1 day') AT TIME ZONE 'Europe/Kyiv';
  st JSONB;
  cl JSONB;
BEGIN
  IF NOT is_owner() THEN
    RAISE EXCEPTION 'Только для владельца';
  END IF;

  FOR t IN SELECT * FROM profiles WHERE role = 'trainer' ORDER BY created_at LOOP
    -- свои данные владелец видит всегда
    v := CASE WHEN t.id = auth.uid()
              THEN '{"stats":true,"clients":true,"contacts":true,"notes":true,"payments":true,"schedule":true,"programs":true}'::jsonb
              ELSE coalesce(t.owner_visibility, '{}'::jsonb) END;
    ok := jsonb_build_object(
      'stats', coalesce((v->>'stats')::boolean, false),
      'clients', coalesce((v->>'clients')::boolean, false),
      'contacts', coalesce((v->>'contacts')::boolean, false),
      'notes', coalesce((v->>'notes')::boolean, false),
      'payments', coalesce((v->>'payments')::boolean, false),
      'schedule', coalesce((v->>'schedule')::boolean, false),
      'programs', coalesce((v->>'programs')::boolean, false));

    -- Статистика: обезличенные строки, без имён и контактов
    st := NULL;
    IF (ok->>'stats')::boolean THEN
      st := jsonb_build_object(
        'clients', coalesce((SELECT jsonb_agg(jsonb_build_object('status', c.status, 'client_type', coalesce(c.client_type, 'gym')))
                               FROM clients c WHERE c.trainer_id = t.id), '[]'),
        'payments', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                 'amount', p.amount, 'payment_date', p.payment_date,
                                 'rent', CASE WHEN coalesce(c.client_type, 'gym') = 'gym'
                                              THEN coalesce(p.package_size, 0) * coalesce(r.price_per_session, 0) ELSE 0 END))
                               FROM payments p
                               LEFT JOIN clients c ON c.id = p.client_id
                               LEFT JOIN LATERAL (SELECT price_per_session FROM gym_rent g
                                                   WHERE g.client_id = p.client_id ORDER BY g.updated_at DESC NULLS LAST LIMIT 1) r ON TRUE
                              WHERE p.trainer_id = t.id AND p.status = 'paid' AND p.payment_date >= pay_from), '[]'),
        'sessions', coalesce((SELECT jsonb_agg(jsonb_build_object('status', s.status, 'scheduled_at', s.scheduled_at))
                               FROM schedule s WHERE s.trainer_id = t.id AND s.scheduled_at >= ses_from), '[]'));
    END IF;

    -- Клиенты: только включённые тренером поля
    cl := NULL;
    IF (ok->>'clients')::boolean THEN
      SELECT coalesce(jsonb_agg(
               jsonb_build_object('id', c.id, 'full_name', c.full_name, 'status', c.status,
                                  'client_type', coalesce(c.client_type, 'gym'), 'created_at', c.created_at)
               || CASE WHEN (ok->>'contacts')::boolean
                       THEN jsonb_build_object('phone', c.phone, 'email', c.email) ELSE '{}' END
               || CASE WHEN (ok->>'notes')::boolean
                       THEN jsonb_build_object('goal', c.goal, 'notes', c.notes, 'birth_date', c.birth_date) ELSE '{}' END
               || CASE WHEN (ok->>'payments')::boolean THEN (
                       SELECT jsonb_build_object('paid', coalesce(sum(p.amount), 0), 'pay_count', count(*),
                                                 'last_payment', max(p.payment_date))
                         FROM payments p WHERE p.client_id = c.id AND p.status = 'paid') ELSE '{}' END
               || CASE WHEN (ok->>'schedule')::boolean THEN (
                       SELECT jsonb_build_object(
                         'done', count(*) FILTER (WHERE s.status = 'completed'),
                         'next_session', min(s.scheduled_at) FILTER (WHERE s.status = 'planned' AND s.scheduled_at >= now()))
                         FROM schedule s WHERE s.client_id = c.id) ELSE '{}' END
               || CASE WHEN (ok->>'programs')::boolean THEN jsonb_build_object('programs', (
                       SELECT coalesce(jsonb_agg(tp.name ORDER BY tp.created_at DESC), '[]')
                         FROM training_programs tp WHERE tp.client_id = c.id)) ELSE '{}' END
               ORDER BY c.full_name), '[]')
        INTO cl
        FROM clients c WHERE c.trainer_id = t.id;
    END IF;

    out := out || jsonb_build_array(jsonb_build_object(
      'id', t.id, 'full_name', t.full_name, 'is_owner', t.is_owner, 'created_at', t.created_at,
      'bot', t.telegram_chat_id IS NOT NULL, 'visible', ok, 'stats', st, 'clients', cl));
  END LOOP;

  RETURN out;
END;
$$;

REVOKE ALL ON FUNCTION owner_network() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION owner_network() TO authenticated;


-- ── Проверка ─────────────────────────────────────────────────

SELECT
  (SELECT count(*) FROM pg_policies WHERE policyname = 'Owner reads all') AS owner_policies_left,  -- 1 (profiles)
  (SELECT count(*) FROM profiles WHERE role = 'trainer' AND owner_visibility IS NOT NULL) AS trainers_with_settings;
