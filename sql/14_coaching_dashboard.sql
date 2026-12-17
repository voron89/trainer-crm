-- ============================================================
-- Миграция 14 — кабинет клиента на онлайн-ведении
--
-- client_daily    — день клиента: КБЖУ, вода, шаги, сон, вес, замеры, фото прогресса.
--                   Заполняет клиент, тренер только смотрит.
-- client_targets  — цели клиента. Задаёт тренер, клиент только смотрит.
-- client_health_links — подключение «Здоровья» iPhone: команда на телефоне клиента
--                   присылает КБЖУ, вес, шаги и сон по личному коду.
--
-- Нужна миграция 11 (функция my_client_ids и бакет client-reports).
-- Существующие таблицы и данные не меняет. Повторный запуск безопасен.
-- ============================================================

CREATE TABLE IF NOT EXISTS client_daily (
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  kcal INT CHECK (kcal BETWEEN 0 AND 20000),
  protein NUMERIC(6,1) CHECK (protein BETWEEN 0 AND 2000),
  fat NUMERIC(6,1) CHECK (fat BETWEEN 0 AND 2000),
  carbs NUMERIC(6,1) CHECK (carbs BETWEEN 0 AND 3000),
  water_ml INT CHECK (water_ml BETWEEN 0 AND 20000),
  steps INT CHECK (steps BETWEEN 0 AND 200000),
  sleep_h NUMERIC(4,1) CHECK (sleep_h BETWEEN 0 AND 24),
  energy INT CHECK (energy BETWEEN 1 AND 5),
  weight NUMERIC(5,1) CHECK (weight BETWEEN 20 AND 400),
  waist NUMERIC(5,1) CHECK (waist BETWEEN 20 AND 300),
  chest NUMERIC(5,1) CHECK (chest BETWEEN 20 AND 300),
  hips NUMERIC(5,1) CHECK (hips BETWEEN 20 AND 300),
  photos TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, day)
);

-- Что последним пришло из «Здоровья». По нему отличаем ручной ввод:
-- если значение дня не совпадает с присланным, клиент поправил его сам — не трогаем.
ALTER TABLE client_daily ADD COLUMN IF NOT EXISTS health JSONB NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS client_targets (
  client_id UUID PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  kcal INT CHECK (kcal BETWEEN 500 AND 10000),
  protein INT CHECK (protein BETWEEN 0 AND 1000),
  fat INT CHECK (fat BETWEEN 0 AND 1000),
  carbs INT CHECK (carbs BETWEEN 0 AND 2000),
  water_ml INT CHECK (water_ml BETWEEN 0 AND 10000),
  steps INT CHECK (steps BETWEEN 0 AND 100000),
  sleep_h NUMERIC(3,1) CHECK (sleep_h BETWEEN 0 AND 14),
  weight NUMERIC(5,1) CHECK (weight BETWEEN 20 AND 400),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Доступ ──────────────────────────────────────────────────

ALTER TABLE client_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_daily, client_targets FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON client_daily, client_targets TO authenticated;

DROP POLICY IF EXISTS "Client manages own days" ON client_daily;
CREATE POLICY "Client manages own days" ON client_daily
  FOR ALL TO authenticated
  USING (client_id IN (SELECT my_client_ids()))
  WITH CHECK (client_id IN (SELECT my_client_ids()));

DROP POLICY IF EXISTS "Trainer reads client days" ON client_daily;
CREATE POLICY "Trainer reads client days" ON client_daily
  FOR SELECT TO authenticated
  USING (client_id IN (SELECT id FROM clients WHERE trainer_id = auth.uid()));

DROP POLICY IF EXISTS "Client reads own targets" ON client_targets;
CREATE POLICY "Client reads own targets" ON client_targets
  FOR SELECT TO authenticated
  USING (client_id IN (SELECT my_client_ids()));

DROP POLICY IF EXISTS "Trainer manages targets" ON client_targets;
CREATE POLICY "Trainer manages targets" ON client_targets
  FOR ALL TO authenticated
  USING (client_id IN (SELECT id FROM clients WHERE trainer_id = auth.uid()))
  WITH CHECK (client_id IN (SELECT id FROM clients WHERE trainer_id = auth.uid()));

-- ── «Здоровье» iPhone ───────────────────────────────────────
-- Личный код хранится только в виде отпечатка: прочитать его из базы нельзя,
-- код показывается клиенту один раз при подключении.

CREATE TABLE IF NOT EXISTS client_health_links (
  client_id UUID PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sync_at TIMESTAMPTZ
);
ALTER TABLE client_health_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_health_links FROM anon, authenticated;
GRANT SELECT (client_id, created_at, last_sync_at), DELETE ON client_health_links TO authenticated;

DROP POLICY IF EXISTS "Client sees own health link" ON client_health_links;
CREATE POLICY "Client sees own health link" ON client_health_links
  FOR SELECT TO authenticated USING (client_id IN (SELECT my_client_ids()));
DROP POLICY IF EXISTS "Client removes own health link" ON client_health_links;
CREATE POLICY "Client removes own health link" ON client_health_links
  FOR DELETE TO authenticated USING (client_id IN (SELECT my_client_ids()));
DROP POLICY IF EXISTS "Trainer sees health link" ON client_health_links;
CREATE POLICY "Trainer sees health link" ON client_health_links
  FOR SELECT TO authenticated
  USING (client_id IN (SELECT id FROM clients WHERE trainer_id = auth.uid()));

-- Новый личный код. Прежний сразу перестаёт работать.
CREATE OR REPLACE FUNCTION health_connect(p_client UUID)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_code TEXT := 'VL' || replace(gen_random_uuid()::text, '-', '');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = p_client AND profile_id = auth.uid() AND client_type = 'online_coaching') THEN
    RAISE EXCEPTION 'Подключение доступно клиентам на онлайн-ведении';
  END IF;
  INSERT INTO client_health_links (client_id, code_hash)
  VALUES (p_client, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'))
  ON CONFLICT (client_id) DO UPDATE
    SET code_hash = excluded.code_hash, created_at = now(), last_sync_at = NULL;
  RETURN v_code;
END $$;
REVOKE ALL ON FUNCTION health_connect(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION health_connect(UUID) TO authenticated;

-- Число так, как его пишет телефон: «72,4», «1 850», «8,123.5»
CREATE OR REPLACE FUNCTION health_num(p TEXT)
RETURNS NUMERIC
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE s TEXT := regexp_replace(coalesce(p, ''), '[^0-9.,]', '', 'g');
BEGIN
  IF s ~ ',.*\.' THEN s := replace(s, ',', '');
  ELSIF s ~ '\..*,' THEN s := replace(replace(s, '.', ''), ',', '.');
  ELSE s := replace(s, ',', '.');
  END IF;
  RETURN CASE WHEN s ~ '^[0-9]+(\.[0-9]*)?$' THEN s::numeric END;
END $$;
REVOKE ALL ON FUNCTION health_num(TEXT) FROM PUBLIC, anon, authenticated;

-- Приём данных от команды iPhone. Вход без логина, только по коду; функция
-- ничего не отдаёт из базы, лишь пишет дни владельца кода.
--
-- p_data — текст из блоков:  #steps ⏎ даты ⏎ = ⏎ значения ⏎ = ⏎ единицы
-- сон:                       #sleep ⏎ начала ⏎ = ⏎ концы ⏎ = ⏎ стадии
-- #now — время телефона, чтобы «сегодня» было по часам клиента.
CREATE OR REPLACE FUNCTION health_ingest(p_code TEXT, p_data TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client UUID;
  v_data TEXT := replace(coalesce(p_data, ''), E'\r', '');
  v_today DATE;
  v_now TEXT;
  v_block TEXT;
  v_name TEXT;
  v_cols TEXT[];
  a TEXT[]; b TEXT[]; c TEXT[];
  v_days JSONB := '{}';
  r RECORD;
  v_old client_daily;
  v_new client_daily;
  v_n INT := 0;
  ts CONSTANT TEXT := '^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$';
BEGIN
  SELECT l.client_id INTO v_client
    FROM client_health_links l JOIN clients cl ON cl.id = l.client_id
   WHERE l.code_hash = encode(sha256(convert_to(btrim(coalesce(p_code, ''), E' \n\r\t'), 'UTF8')), 'hex')
     AND cl.client_type = 'online_coaching';
  IF v_client IS NULL THEN
    RAISE EXCEPTION 'Код не подошёл. Получите новый в кабинете: Здоровье → Новый код';
  END IF;
  IF length(v_data) > 400000 THEN
    RAISE EXCEPTION 'Слишком много данных за один раз';
  END IF;

  v_now := btrim(substring(v_data FROM '#now\n([^\n]*)'));
  v_today := CASE WHEN v_now ~ ts THEN v_now::timestamp::date END;
  IF v_today IS NULL OR abs(v_today - (now() AT TIME ZONE 'UTC')::date) > 1 THEN
    v_today := (now() AT TIME ZONE 'Europe/Kyiv')::date;
  END IF;

  FOREACH v_block IN ARRAY regexp_split_to_array(E'\n' || v_data, E'\n#') LOOP
    v_name := btrim(split_part(v_block, E'\n', 1));
    CONTINUE WHEN v_name NOT IN ('steps', 'kcal', 'protein', 'fat', 'carbs', 'weight', 'sleep');
    v_cols := regexp_split_to_array(substr(v_block, length(split_part(v_block, E'\n', 1)) + 2), E'\n=(?:\n|$)');
    a := string_to_array(btrim(coalesce(v_cols[1], ''), E' \n'), E'\n');
    b := string_to_array(btrim(coalesce(v_cols[2], ''), E' \n'), E'\n');
    c := string_to_array(btrim(coalesce(v_cols[3], ''), E' \n'), E'\n');
    CONTINUE WHEN coalesce(cardinality(a), 0) = 0 OR cardinality(a) IS DISTINCT FROM cardinality(b);

    FOR r IN
      WITH raw AS (
        SELECT btrim(x.t) AS t, btrim(x.v) AS v,
               lower(btrim(coalesce(CASE WHEN cardinality(c) = cardinality(a) THEN x.u ELSE c[1] END, ''))) AS u, x.n
          FROM unnest(a, b, c) WITH ORDINALITY AS x(t, v, u, n)
         WHERE btrim(x.t) ~ ts
      ),
      -- Часы и телефон пишут сон параллельно: склеиваем пересечения, чтобы не считать дважды.
      -- «В кровати» и «бодрствование» — не сон.
      seg AS (
        SELECT t::timestamp AS s, v::timestamp AS e FROM raw
         WHERE v_name = 'sleep' AND v ~ ts AND v > t
           AND u !~ '(bed|awake|кроват|постел|бодр|без сна|ліжк|неспан|не спи)'
      ),
      mark AS (
        SELECT s, e, CASE WHEN s <= max(e) OVER (ORDER BY s, e ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) THEN 0 ELSE 1 END AS fresh FROM seg
      ),
      isl AS (
        SELECT min(s) AS s, max(e) AS e FROM (SELECT s, e, sum(fresh) OVER (ORDER BY s, e) AS g FROM mark) q GROUP BY g
      ),
      val AS (
        SELECT t::timestamp AS at, n, CASE
                 WHEN v_name = 'kcal' AND u ~ '(kj|кдж)' THEN health_num(v) / 4.184
                 WHEN v_name = 'weight' AND u ~ '(lb|фунт|pound)' THEN health_num(v) * 0.45359237
                 ELSE health_num(v) END AS v
          FROM raw WHERE v_name <> 'sleep'
      )
      -- Сон после 18:00 относится к следующему дню — к утру, когда клиент проснулся
      SELECT (s + interval '6 hours')::date AS day, round((sum(extract(epoch FROM e - s)) / 3600)::numeric, 1) AS v FROM isl GROUP BY 1
      UNION ALL
      SELECT at::date, round((array_agg(v ORDER BY at DESC, n DESC))[1], 1) FROM val WHERE v_name = 'weight' AND v IS NOT NULL GROUP BY 1
      UNION ALL
      SELECT at::date, round(sum(v), CASE WHEN v_name IN ('steps', 'kcal') THEN 0 ELSE 1 END) FROM val WHERE v_name <> 'weight' AND v IS NOT NULL GROUP BY 1
    LOOP
      -- Команда берёт данные с запасом; самый старый день неполный, поэтому пишем только три последних
      -- (сон — только последнюю ночь: предыдущая приходит обрезанной)
      CONTINUE WHEN r.day NOT BETWEEN v_today - CASE v_name WHEN 'sleep' THEN 0 ELSE 2 END AND v_today;
      CONTINUE WHEN NOT CASE v_name
        WHEN 'steps' THEN r.v BETWEEN 1 AND 200000
        WHEN 'kcal' THEN r.v BETWEEN 1 AND 20000
        WHEN 'weight' THEN r.v BETWEEN 20 AND 400
        WHEN 'sleep' THEN r.v BETWEEN 0.5 AND 24
        ELSE r.v BETWEEN 0 AND 2000 END;
      v_days := jsonb_set(v_days, ARRAY[r.day::text],
        coalesce(v_days -> r.day::text, '{}') || jsonb_build_object(CASE v_name WHEN 'sleep' THEN 'sleep_h' ELSE v_name END, r.v));
    END LOOP;
  END LOOP;

  FOR r IN SELECT key::date AS day, value AS vals FROM jsonb_each(v_days) ORDER BY 1 LOOP
    INSERT INTO client_daily (client_id, day) VALUES (v_client, r.day) ON CONFLICT DO NOTHING;
    SELECT * INTO v_old FROM client_daily WHERE client_id = v_client AND day = r.day FOR UPDATE;
    -- Берём только пустые поля и те, что сами же и записали в прошлый раз
    v_new := jsonb_populate_record(v_old, coalesce((
      SELECT jsonb_object_agg(k.key, k.value) FROM jsonb_each(r.vals) k
       WHERE coalesce((to_jsonb(v_old) ->> k.key)::numeric = (v_old.health ->> k.key)::numeric,
                      (to_jsonb(v_old) ->> k.key) IS NULL)), '{}'));
    UPDATE client_daily SET
      steps = v_new.steps, kcal = v_new.kcal, protein = v_new.protein, fat = v_new.fat, carbs = v_new.carbs,
      weight = v_new.weight, sleep_h = v_new.sleep_h, health = v_old.health || r.vals, updated_at = now()
     WHERE client_id = v_client AND day = r.day;
    v_n := v_n + 1;
  END LOOP;

  IF v_n = 0 THEN
    RETURN jsonb_build_object('ok', false, 'days', 0,
      'message', 'Данных нет. Разблокируйте iPhone и проверьте доступ команды к «Здоровью»');
  END IF;
  UPDATE client_health_links SET last_sync_at = now() WHERE client_id = v_client;
  RETURN jsonb_build_object('ok', true, 'days', v_n, 'message', 'Готово, данные в кабинете');
END $$;
REVOKE ALL ON FUNCTION health_ingest(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION health_ingest(TEXT, TEXT) TO anon, authenticated;

-- Чтобы API сразу увидел новые таблицы
NOTIFY pgrst, 'reload schema';

-- ── Проверка: должно быть 3, 7 и 2 ──────────────────────────
SELECT
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('client_daily', 'client_targets', 'client_health_links')) AS tables,
  (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('client_daily', 'client_targets', 'client_health_links')) AS policies,
  (SELECT count(*) FROM pg_proc WHERE proname IN ('health_connect', 'health_ingest')) AS functions;
