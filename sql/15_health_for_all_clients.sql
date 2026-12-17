-- ============================================================
-- Миграция 15 — «Здоровье» iPhone для всех клиентов
--
-- Миграция 14 пускала только онлайн-ведение. Здесь те же две функции без этого
-- ограничения: подключить «Здоровье» может любой клиент, и только к своей карточке.
--
-- Нужна миграция 14. Таблицы и данные не меняет. Повторный запуск безопасен.
-- ============================================================

CREATE OR REPLACE FUNCTION health_connect(p_client UUID)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_code TEXT := 'VL' || replace(gen_random_uuid()::text, '-', '');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = p_client AND profile_id = auth.uid()) THEN
    RAISE EXCEPTION 'Нет доступа к этой карточке клиента';
  END IF;
  INSERT INTO client_health_links (client_id, code_hash)
  VALUES (p_client, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'))
  ON CONFLICT (client_id) DO UPDATE
    SET code_hash = excluded.code_hash, created_at = now(), last_sync_at = NULL;
  RETURN v_code;
END $$;
REVOKE ALL ON FUNCTION health_connect(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION health_connect(UUID) TO authenticated;

-- Приём данных — как в миграции 14, без проверки типа клиента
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
    FROM client_health_links l
   WHERE l.code_hash = encode(sha256(convert_to(btrim(coalesce(p_code, ''), E' \n\r\t'), 'UTF8')), 'hex');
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

NOTIFY pgrst, 'reload schema';

-- ── Проверка: должно быть 2 и 0 ─────────────────────────────
SELECT count(*) AS functions,
       count(*) FILTER (WHERE prosrc LIKE '%online_coaching%') AS old_versions
  FROM pg_proc WHERE proname IN ('health_connect', 'health_ingest');
