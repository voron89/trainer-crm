-- ============================================================
-- Миграция 06 — любое количество тренировок в оплате
--
-- В таблице payments стояла проверка package_size IN (4, 8, 12, 16):
-- пакет на 10 или 20 тренировок не сохранялся. Убираем её (имя
-- ограничения могло меняться — ищем по содержимому) и оставляем
-- только «больше нуля». Повторный запуск безопасен.
-- ============================================================

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%package_size%'
  LOOP
    EXECUTE format('ALTER TABLE public.payments DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_package_size_positive CHECK (package_size > 0);

-- Проверка: должна остаться одна строка с «package_size > 0»
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'public.payments'::regclass AND contype = 'c';
