-- ============================================================
-- Миграция 02 — пуш-уведомления и отвязка от одного тренера
-- Выполнять в Supabase SQL Editor целиком.
-- ============================================================


-- ── Токены устройств для APNs ────────────────────────────────

CREATE TABLE IF NOT EXISTS push_tokens (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  token TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL DEFAULT 'ios' CHECK (platform IN ('ios', 'android', 'web')),
  device_name TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens(user_id);

ALTER TABLE push_tokens ENABLE ROW LEVEL SECURITY;

-- Пользователь распоряжается только своими устройствами.
-- Рассылку делает Edge Function под service_role, RLS её не касается.
DROP POLICY IF EXISTS "Users manage own push tokens" ON push_tokens;
CREATE POLICY "Users manage own push tokens"
  ON push_tokens FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());


-- ── Telegram-чат теперь у каждого свой ───────────────────────
-- Раньше chat_id был константой в коде Edge Function: уведомления
-- всех тренеров ушли бы в один чат. Для продажи продукта это блокер.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT;

COMMENT ON COLUMN profiles.telegram_chat_id IS
  'Chat ID в Telegram. Пусто — уведомления идут только пушем.';


-- ── Настройки уведомлений ────────────────────────────────────

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS notify_push BOOLEAN DEFAULT TRUE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS notify_telegram BOOLEAN DEFAULT TRUE;


-- ── Клиенту нужен profile_id в напоминаниях ──────────────────
-- Функция шлёт пуш по user_id, поэтому клиентские напоминания
-- должны знать profile_id, а не только chat_id.
-- Проверить, что связь заполнена, можно так:

-- SELECT c.full_name, c.profile_id IS NULL AS no_account
-- FROM clients c WHERE c.trainer_id = auth.uid();


-- ── Проверка ─────────────────────────────────────────────────

SELECT
  (SELECT COUNT(*) FROM pg_tables WHERE tablename = 'push_tokens') AS push_tokens_created,
  (SELECT COUNT(*) FROM pg_policies WHERE tablename = 'push_tokens') AS push_tokens_policies,
  (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_name = 'profiles' AND column_name = 'telegram_chat_id') AS chat_id_column;
