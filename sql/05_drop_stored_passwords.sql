-- ============================================================
-- Миграция 05 — пароли клиентов больше не хранятся в базе
--
-- Фронт перестал писать login_password (см. BulkCreatePage, ClientRequestsPage).
-- Триггер дополнительно обнуляет поле при любой записи — на случай старой
-- закэшированной версии сайта. Существующие пароли стираются: сами аккаунты
-- клиентов продолжают работать, просто копии паролей в CRM больше нет.
-- Новый пароль выдаётся кнопкой «Новый пароль» в разделе «Доступы».
-- ============================================================

CREATE OR REPLACE FUNCTION strip_login_password()
RETURNS TRIGGER AS $$
BEGIN
  NEW.login_password := NULL;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS clients_strip_password_trg ON clients;
CREATE TRIGGER clients_strip_password_trg
  BEFORE INSERT OR UPDATE ON clients
  FOR EACH ROW EXECUTE FUNCTION strip_login_password();

DROP TRIGGER IF EXISTS client_requests_strip_password_trg ON client_requests;
CREATE TRIGGER client_requests_strip_password_trg
  BEFORE INSERT OR UPDATE ON client_requests
  FOR EACH ROW EXECUTE FUNCTION strip_login_password();

UPDATE clients SET login_password = NULL WHERE login_password IS NOT NULL;
UPDATE client_requests SET login_password = NULL WHERE login_password IS NOT NULL;

SELECT
  (SELECT count(*) FROM clients WHERE login_password IS NOT NULL) AS clients_with_password,          -- 0
  (SELECT count(*) FROM client_requests WHERE login_password IS NOT NULL) AS requests_with_password; -- 0
