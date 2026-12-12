# HANDOFF (читать первым делом при новой сессии)

Проект: SUGD.TJ (бывш. GlassMarket) — Node-сервер `server.js` (GitHub Actions + Supabase) + нативный Android-WebView (`android-src/`).
Репо: somontj5/server.js, ветка main. Рабочая папка в песочнице: /home/user/flutter_app (это и есть репо).

## Задача пользователя
1. Заменить иконку (кривая/некрасивая).
2. Модерация объявлений через ИИ (Gemini); если ИИ не справился/нет лимита -> очередь админу в админ-APK.
3. Админ-APK: создать магазин (номер WhatsApp, адрес, название) -> залить экспорт чата WhatsApp-группы (zip) ->
   Gemini постепенно смотрит фото+текст и создаёт объявления от имени магазина. Много магазинов (по аккаунту на канал).
   Форматы экспорта у разных групп могут отличаться -> парсер должен быть терпимым.
4. Устойчивость: при падении сервера очередь НЕ начинается заново (состояние в db -> Supabase), учитывать лимиты Gemini.
5. Готовые APK класть в GitHub (apk/ + push). Работать частями, после каждой части: коммит+push и обновить этот файл.

## План / статус (отметка [x] когда сделано И запушено)
- [x] Часть 1: новая иконка (tools/make_icon.py main|admin <res>) (android-src/res/mipmap-*, drawable foreground)
- [x] Часть 2+3 (сделаны вместе): admin-core.js (квоты Gemini, модерация, импорт, /admin/*), тесты test-admin.js (все 77 тестов зелёные; `npm test` + test-admin.js)
- [ ] Часть 4: админ-APK (android-admin/, пакет ru.glassmarket.admin): парсер zip/чата в JS, UI
- [ ] Часть 5: основное приложение: статус «на проверке» у продавца; сборка обоих APK, подпись, push

## Заметки
- Тестовый чат: /home/user/chat_zip/chat/ (2 фото IMG-...WA0005/6.jpg + txt, формат "дд.мм.гггг, чч:мм - автор: текст", подпись фото на строке ПОСЛЕ "(файл добавлен)").
- Сборка: python3 build-native.py (нужен ANDROID_HOME, build-tools 35.0.0). Подпись — см. ниже.

## Архитектура (решено в сессии 1)
- Новый серверный модуль `admin-core.js` (init(ctx) из server.js): квоты Gemini (персистентно в db.aiQuota), модерация листингов,
  воркер импорта чатов, admin-API `/admin/*`. Gemini вызывается ПРЯМО из процесса сервера (GEMINI_API_KEY уже есть в env workflow).
- Новые данные: db.shops{}, db.posts{} (шардируются в gm_metadata строками `shops:<id>`/`posts:<id>` — SQL-миграция НЕ нужна), db.aiQuota.
- Листинг: l.modState = undefined|'ok' (публичен) | 'pending' (ждёт ИИ) | 'review' (ждёт админа) | 'rejected'. Публичен: !archived && (!modState||'ok').
- Пост импорта: status new|processing|done|skipped|failed|review; processing при старте сервера сбрасывается в new (resume без повтора done).
- Идемпотентность: id поста = хэш(shop+дата+имена файлов+текст); клиент спрашивает /admin/shops/:id/posts/check и не заливает уже загруженное.
- Админ-доступ БЕЗ новых секретов (workflow править нельзя): бот-команда `/admin <BOT_TOKEN>` (сообщение удаляется) делает tg-пользователя админом;
  дополнительно env ADMIN_KEY / ADMIN_TG_IDS если владелец добавит. Вход в админ-APK через Telegram (/auth/start) + /admin/me.
- Workflow-файлы в .github/workflows пушить нельзя (нет прав) — изменения только через *.workflow.yml в корне и сообщить владельцу.
- Админ-APK: android-admin/ (пакет ru.glassmarket.admin), чистый WebView, zip парсится в JS (DecompressionStream), фото сжимаются canvas -> JPEG.
- Подпись APK: ключ в репо не хранится; существующие APK подписаны "SUGD.TJ Release 9.24" (ключа в песочнице нет!) => новые APK подпишу НОВЫМ ключом (gm_key.pem/sign.py, тот же способ что был). Обновление поверх старого может не пройти — предупредить пользователя.

## Сделано на сервере (admin-core.js) — API для админ-APK
- POST /admin/login {key}  (key = ADMIN_KEY или BOT_TOKEN) -> {token}. Заголовок Authorization: Bearer как у обычных сессий.
- GET /admin/status | POST /admin/ai/unblock
- GET/POST /admin/shops, PUT/DELETE(?confirm=1) /admin/shops/:id  {name,phone,bazaar,sector,row,shopNum,about,paused}
- POST /admin/shops/:id/posts/check {ids:[cid..]} -> {known:[..]}; POST /admin/shops/:id/posts {posts:[{id(hex 8-64),ts,author,text,photos:[dataURL]}]} (до 6 за раз)
- GET /admin/shops/:id/posts?status=&offset=; GET /admin/posts/:id; POST /admin/posts/:id/retry|skip; POST /admin/shops/:id/retry-failed
- GET /admin/review?state=review|rejected|pending; POST /admin/listings/:id/approve|reject{reason}; PUT/DELETE /admin/listings/:id; GET /admin/listings?shop=&state=
- Env: GEMINI_API_KEY, GEMINI_MODELS (по умолч. gemini-3.1-flash-lite,gemini-2.5-flash-lite,gemini-2.5-flash), GEMINI_DAILY_BUDGET(400), MODERATION=off отключает.
- Модерация: новое/изменённое объявление не-админа -> pending -> ИИ (approve/reject/unsure). unsure/ошибки/нет ИИ >10 мин -> 'review' (очередь админа). Старые объявления остаются публичными.
