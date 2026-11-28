-- ============================================================
-- Миграция 04 — включение RLS на profiles, schedule, client_requests
-- Повторный запуск безопасен.
--
-- До этой миграции RLS на трёх таблицах был выключен. anon key лежит в
-- JS-бандле сайта, поэтому любой мог читать и менять профили,
-- расписание и заявки (включая выданные клиентам пароли).
-- Политики на этих таблицах уже были, просто не действовали.
-- Edge Functions работают под service_role — RLS их не касается.
-- ============================================================


-- ── profiles ────────────────────────────────────────────────

DROP POLICY IF EXISTS "Users can view own profile" ON profiles;
CREATE POLICY "Users can view own profile" ON profiles
  FOR SELECT USING (auth.uid() = id);

DROP POLICY IF EXISTS "Users can update own profile" ON profiles;
CREATE POLICY "Users can update own profile" ON profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can insert own profile" ON profiles;
CREATE POLICY "Users can insert own profile" ON profiles
  FOR INSERT WITH CHECK (auth.uid() = id);

-- Роль меняется только сервером: иначе клиент сам себе ставит role = 'trainer'
CREATE OR REPLACE FUNCTION profiles_guard_role()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
     AND coalesce(auth.role(), '') NOT IN ('service_role', 'supabase_admin')
     AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Роль меняется только администратором';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS profiles_guard_role_trg ON profiles;
CREATE TRIGGER profiles_guard_role_trg
  BEFORE UPDATE OF role ON profiles
  FOR EACH ROW EXECUTE FUNCTION profiles_guard_role();

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;


-- ── schedule ────────────────────────────────────────────────

DROP POLICY IF EXISTS "Trainer manages schedule" ON schedule;
CREATE POLICY "Trainer manages schedule" ON schedule
  FOR ALL USING (trainer_id = auth.uid()) WITH CHECK (trainer_id = auth.uid());

DROP POLICY IF EXISTS "Client views own schedule" ON schedule;
CREATE POLICY "Client views own schedule" ON schedule
  FOR SELECT USING (client_id IN (SELECT id FROM clients WHERE profile_id = auth.uid()));

DROP POLICY IF EXISTS "Client updates own session comment" ON schedule;
CREATE POLICY "Client updates own session comment" ON schedule
  FOR UPDATE USING (client_id IN (SELECT id FROM clients WHERE profile_id = auth.uid()))
  WITH CHECK (client_id IN (SELECT id FROM clients WHERE profile_id = auth.uid()));

-- Клиенту можно менять только свой комментарий — не время, статус или тренера
CREATE OR REPLACE FUNCTION schedule_guard_client_update()
RETURNS TRIGGER AS $$
BEGIN
  IF auth.role() = 'authenticated' AND OLD.trainer_id IS DISTINCT FROM auth.uid() THEN
    IF (to_jsonb(NEW) - 'client_comment') IS DISTINCT FROM (to_jsonb(OLD) - 'client_comment') THEN
      RAISE EXCEPTION 'Клиент может менять только комментарий';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS schedule_guard_client_update_trg ON schedule;
CREATE TRIGGER schedule_guard_client_update_trg
  BEFORE UPDATE ON schedule
  FOR EACH ROW EXECUTE FUNCTION schedule_guard_client_update();

ALTER TABLE schedule ENABLE ROW LEVEL SECURITY;


-- ── client_requests ─────────────────────────────────────────

-- Публичная форма: вставить можно только новую заявку, без выданных доступов
DROP POLICY IF EXISTS "Anyone can submit request" ON client_requests;
CREATE POLICY "Anyone can submit request" ON client_requests
  FOR INSERT TO anon, authenticated
  WITH CHECK (status = 'pending' AND login_password IS NULL AND login_email IS NULL);

DROP POLICY IF EXISTS "Trainer sees own requests" ON client_requests;
CREATE POLICY "Trainer sees own requests" ON client_requests
  FOR ALL TO authenticated
  USING (trainer_id = auth.uid()) WITH CHECK (trainer_id = auth.uid());

-- Форма открыта без /register/<trainer_id> — заявка ушла бы в никуда.
-- Пока тренер один, отдаём её ему.
CREATE OR REPLACE FUNCTION client_requests_default_trainer()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.trainer_id IS NULL
     AND (SELECT count(*) FROM profiles WHERE role = 'trainer') = 1 THEN
    SELECT id INTO NEW.trainer_id FROM profiles WHERE role = 'trainer';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS client_requests_default_trainer_trg ON client_requests;
CREATE TRIGGER client_requests_default_trainer_trg
  BEFORE INSERT ON client_requests
  FOR EACH ROW EXECUTE FUNCTION client_requests_default_trainer();

ALTER TABLE client_requests ENABLE ROW LEVEL SECURITY;


-- ── Проверка ─────────────────────────────────────────────────

SELECT tablename, rowsecurity FROM pg_tables
WHERE schemaname = 'public' AND tablename IN ('profiles', 'schedule', 'client_requests');
