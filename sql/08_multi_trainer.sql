-- ============================================================
-- Миграция 08 — несколько тренеров и владелец
--
--  • profiles.is_owner — владелец сети (видит всё, только чтение)
--  • приглашения: тренер регистрируется только по коду от владельца
--  • архив владельца: копия клиентов, оплат, расписания и программ всех
--    тренеров; тренерам недоступен, при удалении запись остаётся
--  • представления (views) считают с учётом RLS
-- Повторный запуск безопасен.
-- ============================================================


-- ── Владелец ────────────────────────────────────────────────

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT FALSE;

-- Пока тренер один — он и есть владелец
UPDATE profiles SET is_owner = TRUE
WHERE role = 'trainer'
  AND (SELECT count(*) FROM profiles WHERE role = 'trainer') = 1
  AND NOT EXISTS (SELECT 1 FROM profiles WHERE is_owner);

CREATE OR REPLACE FUNCTION is_owner()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT is_owner FROM profiles WHERE id = auth.uid()), FALSE)
$$;

-- Роль и флаг владельца меняются только сервером
CREATE OR REPLACE FUNCTION profiles_guard_role()
RETURNS TRIGGER AS $$
BEGIN
  IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.is_owner IS DISTINCT FROM OLD.is_owner)
     AND coalesce(auth.role(), '') NOT IN ('service_role', 'supabase_admin')
     AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Роль меняется только администратором';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS profiles_guard_role_trg ON profiles;
CREATE TRIGGER profiles_guard_role_trg
  BEFORE UPDATE OF role, is_owner ON profiles
  FOR EACH ROW EXECUTE FUNCTION profiles_guard_role();


-- ── Владелец видит всё (только SELECT — изменить ничего не может) ──

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles', 'clients', 'schedule', 'payments', 'gym_rent', 'client_requests',
    'training_programs', 'workouts', 'exercises', 'exercise_sets', 'set_logs', 'workout_logs'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "Owner reads all" ON public.%I', t);
      EXECUTE format('CREATE POLICY "Owner reads all" ON public.%I FOR SELECT TO authenticated USING (is_owner())', t);
    END IF;
  END LOOP;
END $$;

-- Представления по умолчанию работают с правами создателя и обходят RLS:
-- client_session_balance показывал остатки всех тренеров любому. Включаем
-- security_invoker — теперь представление видит то же, что и пользователь.
DO $$
DECLARE v RECORD;
BEGIN
  FOR v IN SELECT viewname FROM pg_views WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = on)', v.viewname);
  END LOOP;
END $$;


-- ── Приглашения тренеров ────────────────────────────────────

CREATE TABLE IF NOT EXISTS trainer_invites (
  code TEXT PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', ''),
  note TEXT,                               -- кому выдано (для себя)
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '14 days',
  used_by UUID,                            -- без FK: метится до создания профиля
  used_at TIMESTAMPTZ,
  revoked BOOLEAN NOT NULL DEFAULT FALSE
);

ALTER TABLE trainer_invites DROP CONSTRAINT IF EXISTS trainer_invites_used_by_fkey;
ALTER TABLE trainer_invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owner manages invites" ON trainer_invites;
CREATE POLICY "Owner manages invites" ON trainer_invites
  FOR ALL TO authenticated USING (is_owner()) WITH CHECK (is_owner());

-- Проверка кода до регистрации (форма показывает понятную ошибку)
CREATE OR REPLACE FUNCTION check_trainer_invite(invite TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM trainer_invites
    WHERE code = invite AND NOT revoked AND used_by IS NULL AND expires_at > NOW()
  )
$$;
GRANT EXECUTE ON FUNCTION check_trainer_invite(TEXT) TO anon, authenticated;

-- Профиль тренера создаётся только по действующему приглашению.
-- Код берётся из метаданных регистрации (options.data.invite_code).
CREATE OR REPLACE FUNCTION profiles_require_invite()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  invite TEXT;
BEGIN
  IF NEW.role IS DISTINCT FROM 'trainer' OR NEW.is_owner THEN
    RETURN NEW;
  END IF;

  SELECT raw_user_meta_data->>'invite_code' INTO invite FROM auth.users WHERE id = NEW.id;

  UPDATE trainer_invites
     SET used_by = NEW.id, used_at = NOW()
   WHERE code = invite AND NOT revoked AND used_by IS NULL AND expires_at > NOW();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Регистрация тренера только по приглашению владельца';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_require_invite_trg ON profiles;
CREATE TRIGGER profiles_require_invite_trg
  BEFORE INSERT ON profiles
  FOR EACH ROW EXECUTE FUNCTION profiles_require_invite();


-- ── Заявки без тренера → владельцу ──────────────────────────

CREATE OR REPLACE FUNCTION client_requests_default_trainer()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.trainer_id IS NULL THEN
    SELECT id INTO NEW.trainer_id FROM profiles WHERE is_owner LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;


-- ── Архив владельца ─────────────────────────────────────────
-- Снимок каждой строки клиентов, оплат, расписания и программ.
-- Пишется триггерами; при удалении у тренера строка остаётся с deleted_at.

CREATE TABLE IF NOT EXISTS owner_archive (
  entity TEXT NOT NULL,          -- имя таблицы
  entity_id UUID NOT NULL,
  trainer_id UUID,
  client_id UUID,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (entity, entity_id)
);

CREATE INDEX IF NOT EXISTS owner_archive_client_idx ON owner_archive(client_id);
CREATE INDEX IF NOT EXISTS owner_archive_trainer_idx ON owner_archive(trainer_id);

ALTER TABLE owner_archive ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owner reads archive" ON owner_archive;
CREATE POLICY "Owner reads archive" ON owner_archive
  FOR SELECT TO authenticated USING (is_owner());
-- Политик на запись нет: пишут только триггеры (SECURITY DEFINER)

-- Клиент и тренер для строки любой из архивируемых таблиц
CREATE OR REPLACE FUNCTION archive_owner_ids(r JSONB, OUT cid UUID, OUT tid UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE pid UUID;
BEGIN
  cid := nullif(r->>'client_id', '')::uuid;
  tid := nullif(r->>'trainer_id', '')::uuid;

  IF cid IS NULL THEN
    IF r ? 'program_id' THEN
      pid := (r->>'program_id')::uuid;
    ELSIF r ? 'workout_id' THEN
      SELECT program_id INTO pid FROM workouts WHERE id = (r->>'workout_id')::uuid;
    ELSIF r ? 'exercise_id' THEN
      SELECT w.program_id INTO pid FROM exercises e JOIN workouts w ON w.id = e.workout_id
       WHERE e.id = (r->>'exercise_id')::uuid;
    ELSIF r ? 'exercise_set_id' THEN
      SELECT w.program_id INTO pid FROM exercise_sets s
        JOIN exercises e ON e.id = s.exercise_id JOIN workouts w ON w.id = e.workout_id
       WHERE s.id = (r->>'exercise_set_id')::uuid;
    ELSIF r ? 'schedule_id' THEN
      SELECT client_id, trainer_id INTO cid, tid FROM schedule WHERE id = (r->>'schedule_id')::uuid;
    END IF;
    IF pid IS NOT NULL THEN
      SELECT client_id, trainer_id INTO cid, tid FROM training_programs WHERE id = pid;
    END IF;
  END IF;

  IF tid IS NULL AND cid IS NOT NULL THEN
    SELECT trainer_id INTO tid FROM clients WHERE id = cid;
  END IF;
EXCEPTION WHEN undefined_table OR undefined_column THEN
  -- таблицы нет в этой базе — оставляем то, что нашли
END;
$$;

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

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'clients', 'payments', 'schedule', 'gym_rent',
    'training_programs', 'workouts', 'exercises', 'exercise_sets', 'set_logs'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS archive_trg ON public.%I', t);
      EXECUTE format('CREATE TRIGGER archive_trg AFTER INSERT OR UPDATE OR DELETE ON public.%I
                      FOR EACH ROW EXECUTE FUNCTION archive_row()', t);

      -- Заполняем архив тем, что уже есть
      EXECUTE format($q$
        INSERT INTO owner_archive (entity, entity_id, trainer_id, client_id, data)
        SELECT %L, x.id, (archive_owner_ids(j)).tid,
               CASE WHEN %L = 'clients' THEN x.id ELSE (archive_owner_ids(j)).cid END, j
          FROM (SELECT t.id, to_jsonb(t) - 'login_password' - 'tg_link_code' AS j FROM public.%I t) x
        ON CONFLICT (entity, entity_id) DO NOTHING
      $q$, t, t, t);
    END IF;
  END LOOP;
END $$;


-- ── Проверка ─────────────────────────────────────────────────

SELECT
  (SELECT count(*) FROM profiles WHERE is_owner) AS owners,                 -- 1
  (SELECT count(*) FROM owner_archive WHERE entity = 'clients') AS archived_clients,
  (SELECT count(*) FROM owner_archive) AS archived_rows;
