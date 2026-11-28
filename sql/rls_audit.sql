-- ============================================================
-- Аудит RLS — выполнять в Supabase SQL Editor
--
-- Зачем: anon key лежит в JS-бандле и виден любому, кто откроет
-- DevTools. Единственное, что отделяет чужого человека от базы
-- клиентов — политики RLS. Их надо проверять, а не предполагать.
-- ============================================================


-- 1. Таблицы, где RLS вообще выключен. Здесь должно быть пусто.
SELECT schemaname, tablename
FROM pg_tables
WHERE schemaname = 'public'
  AND NOT rowsecurity
ORDER BY tablename;


-- 2. RLS включён, но ни одной политики нет.
--    Такая таблица недоступна вообще никому, кроме service_role, —
--    обычно это забытая настройка, а не задумка.
SELECT t.tablename, COUNT(p.policyname) AS policies
FROM pg_tables t
LEFT JOIN pg_policies p
  ON p.schemaname = t.schemaname AND p.tablename = t.tablename
WHERE t.schemaname = 'public' AND t.rowsecurity
GROUP BY t.tablename
HAVING COUNT(p.policyname) = 0;


-- 3. Полная карта политик — глазами пройтись по USING/WITH CHECK.
SELECT tablename, policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;


-- 4. Политики, открытые роли anon (неавторизованным).
--    Легитимна здесь только публичная форма записи клиента.
SELECT tablename, policyname, cmd, qual
FROM pg_policies
WHERE schemaname = 'public'
  AND 'anon' = ANY(roles);


-- ============================================================
-- ВАЖНО: client_requests и gym_rent
--
-- Обе таблицы используются в коде (ClientRequestsPage, PaymentsTab),
-- но их нет ни в supabase_schema.sql, ни в supabase_schema_v2.sql.
-- Значит, они создавались руками через интерфейс Supabase и в git
-- не попали: при развёртывании нового окружения приложение сломается,
-- а их политики никто ни разу не ревьюил.
--
-- Что сделать:
--   1) выгрузить их DDL (запрос ниже) и положить в репозиторий;
--   2) проверить политики шаблонами из блока после этого.
-- ============================================================

-- DDL по колонкам
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('client_requests', 'gym_rent')
ORDER BY table_name, ordinal_position;


-- ── Шаблон политик для client_requests ──────────────────────
-- Раскомментировать после сверки с реальной структурой таблицы.
--
-- ALTER TABLE client_requests ENABLE ROW LEVEL SECURITY;
--
-- -- Публичная форма /register/:trainerId: аноним может только вставлять.
-- -- USING здесь не нужен, INSERT проверяется через WITH CHECK.
-- CREATE POLICY "Anyone can submit a request"
--   ON client_requests FOR INSERT TO anon, authenticated
--   WITH CHECK (true);
--
-- -- Читать и обрабатывать заявки может только адресат.
-- CREATE POLICY "Trainer reads own requests"
--   ON client_requests FOR SELECT TO authenticated
--   USING (trainer_id = auth.uid());
--
-- CREATE POLICY "Trainer updates own requests"
--   ON client_requests FOR UPDATE TO authenticated
--   USING (trainer_id = auth.uid()) WITH CHECK (trainer_id = auth.uid());
--
-- CREATE POLICY "Trainer deletes own requests"
--   ON client_requests FOR DELETE TO authenticated
--   USING (trainer_id = auth.uid());


-- ── Шаблон политик для gym_rent ─────────────────────────────
-- ALTER TABLE gym_rent ENABLE ROW LEVEL SECURITY;
--
-- CREATE POLICY "Trainer manages own gym rent"
--   ON gym_rent FOR ALL TO authenticated
--   USING (trainer_id = auth.uid()) WITH CHECK (trainer_id = auth.uid());


-- ============================================================
-- Отдельно к сведению по текущей схеме
--
-- handle_new_user() берёт роль из raw_user_meta_data->>'role', то есть
-- её задаёт сам клиент при регистрации. Любой может зарегистрироваться
-- тренером. Пока тренеры регистрируются свободно — это и есть замысел.
-- Как только появится платная подписка, роль надо будет выдавать
-- сервером после оплаты, иначе тариф обходится одной строкой в консоли.
-- ============================================================
