# ZvenFit autotests

Новый проект e2e-автотестов для [zvenfit.ru](https://zvenfit.ru) на TypeScript и Playwright.

По умолчанию Playwright раздаёт свежую сборку соседнего `../zvenfit-frontend/dist` на `http://127.0.0.1:43987` встроенным локальным сервером в режиме read-only. Соседний репозиторий не пересобирается и не изменяется. Маршруты автоматически читаются из актуального `dist/sitemap.xml`, поэтому новые страницы попадают в контрактный набор без ручного списка.

Функциональные тесты формы и расписания подменяют runtime-конфиги и перехватывают API-запросы в браузере: заявки не создаются, YDB/Fitbase не используются. Production-набор остаётся строго read-only.

На всех 40 URL из sitemap работает реестр интерактивных элементов. Он инвентаризирует ссылки, кнопки, submit, меню, слайдеры, карусели и кастомные контролы, проверяет их назначение и падает при появлении неизвестного action-класса. Поведение каждого класса проверяется отдельным сценарием; одинаковые CTA на десятках страниц не прокликиваются по одному, а проходят единый контракт.

## Требования

- Node.js 22.6+
- установленный соседний репозиторий `../zvenfit-frontend`
- в соседнем frontend существует актуальный `dist/` после `npm run build`

## Быстрый старт

```bash
npm install
npx playwright install chromium
npm test
```

Основные команды:

```bash
npm run typecheck     # строгая проверка TypeScript
npm run test:contracts # sitemap, SEO и актуальные продуктовые блоки
npm run test:features  # форма и расписание с локальными API mocks
npm run test:headed   # браузер с интерфейсом
npm run test:ui       # Playwright UI mode
npm run test:prod     # read-only проверка https://zvenfit.ru
npm run test:staging  # protected staging smoke; нужны только Basic Auth env
npm run report        # открыть последний HTML-отчёт
```

## Локальные проверки настроек cookie

Для fixture соберите соседний frontend командой `NODE_ENV=development COOKIE_FIXTURE_ORIGIN=http://127.0.0.1:43987 npm run build`. Подготовьте в локальном каталоге `normalize.min.css`, `webflow.min.css`, `jquery-3.5.1.min.js` и `webflow.js` по адресам из HTML этой сборки. Передайте каталог в `ZVENFIT_COOKIE_WEBFLOW_ASSETS` при запуске `ZVENFIT_COOKIE_E2E_PROFILE=fixture npm test -- --project=chromium-desktop`. Сценарии локально обслуживают Webflow, перехватывают POST формы, запросы fixture и технические просмотры. Оставьте для этой сборки стандартный `TRAFFIC_API_URL` (`http://localhost:3000/traffic`). Проверяем один технический просмотр при загрузке документа, отсутствие повторов после нажатия кнопок и отсутствие запросов на 404 и без JavaScript.

Для проверки Back/Forward Cache запустите `ZVENFIT_COOKIE_E2E_PROFILE=bfcache npm test -- --project=chromium-bfcache` с той же loopback-сборкой и установленным полным Chromium (`npx playwright install chromium`). `ZVENFIT_FRONTEND_PATH` может указать каталог, содержащий `dist`.

Для проверки переключения сборок запустите `ZVENFIT_COOKIE_E2E_PROFILE=disabled PLAYWRIGHT_BASE_URL=https://zvenfit.ru npm test -- --project=chromium-desktop`. Укажите пути к четырём каталогам `dist` через `ZVENFIT_COOKIE_PRODUCTION_OFF_DIST`, `ZVENFIT_COOKIE_PRODUCTION_ON_DIST`, `ZVENFIT_COOKIE_STAGING_FIXTURE_DIST` и `ZVENFIT_COOKIE_STAGING_REAL_DIST`. Тесты обслуживают эти сборки на канонических origin через перехват. Для обеих production-сборок задайте `TRAFFIC_API_URL=https://example.invalid/traffic`, для staging — `https://staging.zvenfit.ru/api/traffic`. Для включённых production и staging используйте синтетические ID `90123451` и `90123452`. Для обеих staging-сборок используйте `COOKIE_CONSENT_VERSION=review` и одинаковый TTL.

`npm run test:staging` запускает fixture-сценарии вместе с защищённым smoke. Сценарии cookie перехватывают технические просмотры. Smoke проверяет POST браузера к `/api/traffic` при загрузке главной и ответ 204. Запись `site_page_view` и агрегацию в Monium сверяют отдельно. Для отдельно выбранного `metrika` запустите `ZVENFIT_COOKIE_E2E_PROFILE=staging-metrika ZVENFIT_COOKIE_EXPECTED_STAGING_ID=<тестовый-ID> npm run test:staging`. Оба прогона используют действующие Basic Auth credentials стенда. Проверка профиля `metrika` подменяет SDK и запрос просмотра.

## Мобильные замеры страниц

Измеритель запускает Chromium из `package-lock.json`. Для каждого URL из
`dist/sitemap.xml` и для `/404.html` он выполняет три холодных открытия в профиле
Pixel 7. Можно передать один или несколько путей для точечной проверки.
В `ZVENFIT_FRONTEND_PATH` укажите каталог сборки фронтенда, содержащий `dist/`.
Для локальной сборки используйте `PLAYWRIGHT_BASE_URL=http://localhost:4173`:
этот origin разрешён для шрифтов в бакете ZvenFit.
Замер production запускайте по согласованию с владельцем. В `BEFORE_SHA` и
`AFTER_SHA` укажите полные SHA опубликованных версий. В `FRONTEND_BEFORE` и
`FRONTEND_AFTER` укажите каталоги соответствующих локальных сборок.

```bash
npm ci
npx playwright install chromium
EXPECTED_DEPLOYED_SHA="${BEFORE_SHA:?}" PLAYWRIGHT_BASE_URL=https://zvenfit.ru \
  ZVENFIT_FRONTEND_PATH="${FRONTEND_BEFORE:?}" node scripts/measure-mobile-pages.cjs > before.jsonl
node scripts/compare-mobile-pages.cjs --medians before.jsonl > before.json
# После выкладки повторите измерение с соответствующей версией sitemap.
EXPECTED_DEPLOYED_SHA="${AFTER_SHA:?}" PLAYWRIGHT_BASE_URL=https://zvenfit.ru \
  ZVENFIT_FRONTEND_PATH="${FRONTEND_AFTER:?}" node scripts/measure-mobile-pages.cjs > after.jsonl
node scripts/compare-mobile-pages.cjs before.json after.jsonl
```

Команда сравнения принимает полную серию JSONL или JSON с точными медианами.
Она считает разницы до округления и показывает обе версии каждой страницы.
Прочерк означает, что для этой стороны нет замера. Сохраните исходные прогоны
вне репозитория автотестов. Неполную серию с ошибками измеритель завершает
ненулевым кодом. Для production он сверяет SHA каждого HTML-ответа и сохраняет
его в серии. Редирект ресурса делает серию непригодной для сравнения. В журнале
появятся страница, номер повтора и причина. Сравнение проверяет браузер, origin
и отпечаток измерителя. Для проверенной базы v3.4.1 в плане фронтенда указан
отпечаток исходной версии. Исторический JSONL без отпечатка можно пересчитать
в медианы; для парного сравнения используйте базу с проверенным происхождением.

### Ручной замер production в CI

Перед замером согласуйте его с владельцем. В Actions выберите **Mobile page metrics → Run workflow** и укажите полный SHA опубликованного фронтенда в `frontend_sha`. Первый запуск выполняют до выбранного релиза. После выкладки повторите запуск с новым SHA и укажите в поле `before` номер серии из первого запуска в формате `run_id/attempt`. Каждый запуск инициируется вручную, отдельно от релиза.

Замер охватывает все HTML-страницы сборки. Измеритель проверяет совпадение маршрутов sitemap плюс 404 с файлами в `dist/`, а в CI также сверяет SHA ответа при каждом открытии. В Actions сохраняются точные медианы по URL на 30 дней. Сводка парного запуска содержит оба SHA и таблицы изменения объёма и скорости. Для долгого хранения скачайте файл медиан. Сравнивайте прогоны одной версии измерителя и браузера. GitHub выделяет виртуальную машину для каждого запуска, поэтому небольшие различия времени могут зависеть от раннера.

## Автоматические проверки

По умолчанию GitHub Actions проверяет текущий `zvenfit-autotests` с
`zvenfit-frontend/main`. Для связанного PR в этом репозитории добавьте
в описание отдельную строку `Frontend-PR: N`, где N — номер PR фронта
в `zvenfit/zvenfit-frontend`. Пока он открыт, CI проверяет подготовленный
GitHub коммит слияния с `main` и выводит его SHA в лог. После слияния
используется `main`. Если фронт менялся отдельно, перезапустите проверку
тестов перед слиянием. Для форков, запуска вручную и push действует `main`.

Для двух связанных черновиков поверх ещё открытого PR используйте
`Frontend-PR: 164 on 150`. В этом примере CI проверяет слияние #164 с
веткой #150. Родительский PR должен быть открыт в том же репозитории
фронта и направлен в `main`. После смены базы #164 на `main` оставьте
только `Frontend-PR: 164`.

Frontend собирается в development-режиме, после чего
запускаются TypeScript и весь локальный Playwright suite. Workflow, которые
собирают frontend, берут последний патч Node 22 (`check-latest`): сборке нужен
свежий 22.x, а в кэше раннера он может быть старше.

- **Playwright quality** — на каждый PR и push в `master`;
- **Production read-only smoke** — ежедневно и вручную, только
  `tests/contracts` + `tests/journeys` против `https://zvenfit.ru`.
- **Staging smoke** — reusable workflow, который вызывает
  `zvenfit-frontend` после успешного staging deploy. Frontend передаёт только
  staging Basic Auth secrets, а autotests revision закрепляется commit SHA.

Quality и production CI не получают secrets. Staging job получает только Basic
Auth от вызывающего frontend workflow. Ни один CI job не загружает artifacts;
HTML report, trace, screenshots и video отключены. Production browser requests
помечаются заголовком `X-Zvenfit-Test-Run: playwright-read-only`, staging —
`playwright-staging-read-only`; внешние analytics/media запросы блокируются до
отправки.

Если frontend расположен в другом месте:

```bash
ZVENFIT_FRONTEND_PATH=/absolute/path/to/zvenfit-frontend npm test
```

Для другого уже запущенного стенда запускайте только read-only каталоги:

```bash
PLAYWRIGHT_BASE_URL=https://example.test npx playwright test tests/contracts tests/journeys
```

Staging suite нельзя перенаправить на другой origin: отдельный config принимает
только точный `https://staging.zvenfit.ru` и требует
`STAGING_BASIC_AUTH_USERNAME`/`STAGING_BASIC_AUTH_PASSWORD`.

Браузер и проверка 401 ходят на staging через локальный CONNECT-прокси
(`scripts/connect-retry-proxy.ts`, конфиг поднимает его как `webServer`): если
TCP handshake к origin не отвечен за 1 с, прокси перенабирает соединение
новым сокетом, до 15 попыток. TLS сквозной, прокси туннелирует только точный
authority `staging.zvenfit.ru:443`, число попыток и время набора видны в логе
прогона. Разрешённые ресурсы с `storage.yandexcloud.net`, `fonts.bunny.net` и
`cdn.jsdelivr.net` (список в `tests/support/network.ts`) идут мимо прокси
напрямую: они не за проблемным ingress, а туннель их не пропустил бы. С
`cdn.jsdelivr.net` разрешены только файлы шрифтов из `/fontsource/fonts/`: на
них ссылается таблица стилей Bunny Fonts.

| Переменная | По умолчанию | Назначение |
| --- | --- | --- |
| `STAGING_CONNECT_RETRY` | `1` | `0` отключает прокси и возвращает прямые соединения |
| `STAGING_PROXY_PORT` | `43989` | порт прокси на 127.0.0.1 |
| `STAGING_PROXY_ALLOWED_HOST` | `staging.zvenfit.ru` | единственный хост, который туннелируется (порт всегда 443) |
| `STAGING_PROXY_ATTEMPTS` | `15` | попыток TCP-соединения на один туннель (1–20) |
| `STAGING_PROXY_CONNECT_TIMEOUT_MS` | `1000` | ожидание handshake на одну попытку (100–30000) |

Полный `npm test` предназначен для локального frontend: только feature-тесты формы выполняют submit, и их API всегда подменён через `page.route()`.

## Структура

```text
pages/                 page objects и устойчивые локаторы
scripts/               локальный static server и CONNECT-прокси для staging
tests/contracts/       все sitemap-страницы, SEO и продуктовые блоки
tests/journeys/        read-only пользовательские переходы
tests/features/        форма и расписание с локальными API mocks
tests/staging/         authenticated read-only smoke изолированного staging
tests/support/         sitemap loader, network helpers и API fixtures
playwright.config.ts   окружение, webServer и браузерные профили
playwright.staging.config.ts  fail-closed конфиг только для staging
```

## Как тестируется заявка без спама

Текущий и основной режим — полностью локальный mock:

1. Перед загрузкой формы Playwright подменяет `/js/lead-config.js`.
2. Форма получает endpoint `https://api.local.test/lead`.
3. `page.route()` перехватывает запрос внутри браузера, проверяет payload и возвращает нужный ответ (`200`, `429` или `503`).
4. Если запрос не был перехвачен, тест падает; реальный production endpoint не используется.

Так проверяются native validation, Telegram, UTM, UUID, повторная отправка и обработка ошибок без единой реальной заявки.

Если позже понадобится проверять серверную интеграцию, безопасные варианты такие:

- отдельный staging endpoint с отдельной БД;
- backend `dry-run`, который валидирует запрос, но не пишет заявку;
- специальный test tenant/sink, полностью отделённый от рабочих уведомлений и CRM.

Production canary с созданием и последующим удалением заявки здесь не используется: он всё равно создаёт шум и требует доступа к рабочим данным.

## Ветки и безопасность

Используем `feature/*`, `bugfix/*`, `hotfix/*`, `refactor/*`, `test/*`, `chore/*`. Префикс `codex` запрещён.

Исходный код и документация хранятся в публичном
[`zvenfit/zvenfit-autotests`](https://github.com/zvenfit/zvenfit-autotests).
Стефания, её память и синхронизация базы знаний здесь не используются. Не
добавляйте в Git `.env`, реальные данные клиентов, storage state, отчёты,
trace, screenshot и video. Локальные browser artifacts не публикуются в GitHub
Actions и внешние хранилища.

Документация:

- [текущее тестовое покрытие](docs/test-plan.md);
- [целевая архитектура полноценной экосистемы и roadmap](docs/target-architecture.md).
