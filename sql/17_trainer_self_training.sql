-- ============================================================
-- Миграция 17 — «Мои тренировки»: личные программы тренера
--
-- Личные тренировки тренера хранятся как карточка клиента со статусом
-- 'self' (по одной на тренера). Так работают те же программы, режим
-- тренировки и статистика прогресса, что и у клиентов.
-- Карточка 'self' не видна:
--   • в списке клиентов, расписании, оплатах, долгах, рассылках бота
--     (фильтры по status = 'active' и в CRM);
--   • владельцу сети — ни в «Тренерах» (owner_network), ни в архиве;
--   • в чатах.
-- Повторный запуск безопасен.
-- ============================================================

-- Статус 'self' разрешён
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.clients'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%status%' LOOP
    EXECUTE format('ALTER TABLE clients DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE clients ADD CONSTRAINT clients_status_check
  CHECK (status IN ('active', 'pause', 'finished', 'self'));

-- Одна личная карточка на тренера
CREATE UNIQUE INDEX IF NOT EXISTS clients_one_self_per_trainer ON clients(trainer_id) WHERE status = 'self';


-- ── Владелец не видит личные тренировки тренера ─────────────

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
                               FROM clients c WHERE c.trainer_id = t.id AND c.status <> 'self'), '[]'),
        'payments', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                 'amount', p.amount, 'payment_date', p.payment_date,
                                 'rent', CASE WHEN coalesce(c.client_type, 'gym') = 'gym'
                                              THEN coalesce(p.package_size, 0) * coalesce(r.price_per_session, 0) ELSE 0 END))
                               FROM payments p
                               LEFT JOIN clients c ON c.id = p.client_id
                               LEFT JOIN LATERAL (SELECT price_per_session FROM gym_rent g
                                                   WHERE g.client_id = p.client_id ORDER BY g.updated_at DESC NULLS LAST LIMIT 1) r ON TRUE
                              WHERE p.trainer_id = t.id AND p.status = 'paid' AND p.payment_date >= pay_from
                                AND coalesce(c.status, '') <> 'self'), '[]'),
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
        FROM clients c WHERE c.trainer_id = t.id AND c.status <> 'self';
    END IF;

    out := out || jsonb_build_array(jsonb_build_object(
      'id', t.id, 'full_name', t.full_name, 'is_owner', t.is_owner, 'created_at', t.created_at,
      'bot', t.telegram_chat_id IS NOT NULL, 'visible', ok, 'stats', st, 'clients', cl));
  END LOOP;

  RETURN out;
END;
$$;


-- ── Архив: личные тренировки не копируются ─────────────────

CREATE OR REPLACE FUNCTION archive_row()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r JSONB;
  ids RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE owner_archive SET deleted_at = NOW()
     WHERE entity = TG_TABLE_NAME AND entity_id = OLD.id;
    RETURN OLD;
  END IF;

  r := to_jsonb(NEW);
  -- Пароли и служебные коды в архив не попадают
  r := r - 'login_password' - 'tg_link_code';
  ids := archive_owner_ids(r);
  IF TG_TABLE_NAME = 'clients' THEN ids.cid := NEW.id; END IF;

  -- Личные тренировки тренера («Мои тренировки») — не данные клиентов, в архив не идут
  IF EXISTS (SELECT 1 FROM clients WHERE id = ids.cid AND status = 'self') THEN
    RETURN NEW;
  END IF;

  INSERT INTO owner_archive (entity, entity_id, trainer_id, client_id, data)
  VALUES (TG_TABLE_NAME, NEW.id, ids.tid, ids.cid, r)
  ON CONFLICT (entity, entity_id) DO UPDATE
    SET data = EXCLUDED.data,
        trainer_id = coalesce(EXCLUDED.trainer_id, owner_archive.trainer_id),
        client_id = coalesce(EXCLUDED.client_id, owner_archive.client_id),
        updated_at = NOW(),
        deleted_at = NULL;
  RETURN NEW;
END;
$$;


-- На случай, если личная карточка уже успела попасть в архив
DELETE FROM owner_archive a
 USING clients c
 WHERE a.client_id = c.id AND c.status = 'self';


-- ── Чаты: без личной карточки ──────────────────────────────

CREATE OR REPLACE FUNCTION chat_threads()
RETURNS TABLE (client_id UUID, full_name TEXT, status TEXT, has_app BOOLEAN, has_bot BOOLEAN,
               last_body TEXT, last_photos INT, last_sender TEXT, last_at TIMESTAMPTZ, unread INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.full_name, c.status::text, c.profile_id IS NOT NULL, c.telegram_chat_id IS NOT NULL,
         left(m.body, 140), cardinality(m.photos), m.sender, m.created_at,
         (SELECT count(*)::int FROM chat_messages u WHERE u.client_id = c.id AND u.sender = 'client' AND u.read_at IS NULL)
    FROM clients c
    LEFT JOIN LATERAL (SELECT * FROM chat_messages x WHERE x.client_id = c.id ORDER BY x.created_at DESC LIMIT 1) m ON TRUE
   WHERE c.trainer_id = auth.uid() AND c.status <> 'self'
   ORDER BY m.created_at DESC NULLS LAST, c.full_name
$$;


-- ── Проверка ─────────────────────────────────────────────────

SELECT (SELECT count(*) FROM clients WHERE status = 'self') AS self_cards,
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'clients_status_check') AS status_check;
