# Telegram-бот — этап 1: посещаемость

## Что делает бот

- **Клиент** получает в карточке CRM ссылку и привязывается к боту в один клик.
- За 2 часа до тренировки клиенту приходит напоминание с кнопками «✅ Буду / 🔁 Перенести / ❌ Отменить».
  - Ответ сохраняется в расписание. В карточке клиента рядом со статусом появляется бейдж.
  - Тренер сразу получает уведомление об ответе.
- **Тренер** каждый день в 8:00 по Киеву получает план на день с отметками ответов. В дни без тренировок сводка не приходит.
- Команды тренера: `/today` — тренировки сегодня, `/tomorrow` — завтра.
- Команда клиента: `/next` — ближайшая тренировка.
- Всё, что клиент пишет боту (текст, фото, голосовые), пересылается тренеру. Через это же работает «Перенести»: клиент пишет, когда ему удобно.

## Файлы

| Файл | Что это |
|---|---|
| `sql/03_telegram_bot.sql` | Колонки для привязки и подтверждений, триггер сброса напоминания при переносе, задачи pg_cron |
| `supabase/functions/_shared/telegram.ts` | Bot API, время по Киеву, текст сводки |
| `supabase/functions/tg-bot/index.ts` | Вебхук: `/start`, кнопки, команды, пересылка |
| `supabase/functions/tg-cron/index.ts` | Напоминания и утренняя сводка |
| `src/components/clients/TelegramLinkButton.js` | Новая кнопка «Ссылка на бота» |
| `src/pages/ClientDetailPage.js` | + кнопка в шапке карточки |
| `src/pages/SettingsPage.js` | + «Подключить Telegram-бота» (ручной ввод Chat ID оставлен) |
| `src/components/schedule/ScheduleTab.js` | + бейдж ответа клиента |

## Установка (из папки проекта)

```bash
# 1. Секреты. Токен бота, если уже задан, не трогай
WH=$(openssl rand -hex 32); CRON=$(openssl rand -hex 32)
echo "webhook: $WH"; echo "cron: $CRON"   # сохрани оба, понадобятся в шагах 3 и 4
supabase secrets set TG_WEBHOOK_SECRET=$WH TG_CRON_SECRET=$CRON

# 2. Деплой. Без JWT: Telegram и pg_cron его не передают, защита идёт через секреты
supabase functions deploy tg-bot  --no-verify-jwt
supabase functions deploy tg-cron --no-verify-jwt

# 3. SQL. В sql/03_telegram_bot.sql замени <PROJECT_REF> и <CRON_SECRET>,
#    потом выполни файл в Supabase → SQL Editor

# 4. Вебхук: подставь токен бота, ref проекта и TG_WEBHOOK_SECRET
curl -s "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d url="https://<PROJECT_REF>.supabase.co/functions/v1/tg-bot" \
  -d secret_token="<TG_WEBHOOK_SECRET>" \
  -d 'allowed_updates=["message","callback_query"]'

# 5. Меню команд в боте (необязательно)
curl -s "https://api.telegram.org/bot<TOKEN>/setMyCommands" -H 'Content-Type: application/json' \
  -d '{"commands":[{"command":"today","description":"Тренировки сегодня"},{"command":"tomorrow","description":"Тренировки завтра"},{"command":"next","description":"Моя ближайшая тренировка"}]}'

# 6. Фронт: username бота без @
echo "REACT_APP_TG_BOT_USERNAME=имя_бота" >> .env
#    То же значение добавь в Vercel → Settings → Environment Variables и сделай redeploy
```

## Проверка

1. CRM → Настройки → «Подключить Telegram-бота» → Start. Должен прийти ответ «Чат привязан».
2. Отправь `/today` — придёт список на сегодня.
3. Карточка клиента → «Ссылка на бота». Открой ссылку со второго аккаунта: тренеру придёт «подключился к боту».
4. Поставь этому клиенту тренировку через 1,5 часа. Напоминание придёт в течение 10 минут.
5. Сводку можно проверить без ожидания утра:
   ```bash
   curl -s "https://<PROJECT_REF>.supabase.co/functions/v1/tg-cron?job=morning&force=1" -H "x-cron-secret: <CRON_SECRET>"
   ```

## Настройки (секреты, необязательно)

- `TG_REMIND_BEFORE_MIN`: за сколько минут до тренировки напоминать (по умолчанию 120).
- `TG_MORNING_HOUR`: час утренней сводки по Киеву (по умолчанию 8).

## Важно

- Если в pg_cron уже есть задача, которая вызывает `smooth-action` с `upcoming_sessions`, сводки будут приходить дважды. Посмотреть задачи: `SELECT jobname, schedule FROM cron.job;`. Лишнюю задачу отключи: `SELECT cron.unschedule('имя');`.
- Когда тренер меняет время тренировки, напоминание и ответ клиента сбрасываются. Это делает триггер, и клиенту придёт новое напоминание.
- Если клиент заблокировал бота, его привязка снимается. В сводке он будет с 🔕.
