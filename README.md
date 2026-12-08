# re-kitis-bot

Перед использованием установи postgresql и создай пользователя kitisbot и базу данных kitisbot_db:
```
CREATE USER kitisbot WITH PASSWORD 'qwertyuiop123';
CREATE DATABASE kitisbot_db OWNER kitisbot;
```

Потом скопируй `config/example.yaml` в `config/default.yaml` (для тестов), либо в `config/production.yaml` для прода.
Также для прода установи `NODE_ENV=production` в файле `.env`.

Для запуска используй `bun run src/index.ts`.

## API

Бот работает с неофициальным API КИТиСа. Версия API задаётся в конфиге:

```yaml
api:
  version: v2                      # v1 — старый сайт, v2 — новая разметка сайта
  base_uri: https://api.shkitis.ru # без /v1 или /v2, версия добавляется из api.version
  # updates_uri: wss://api.shkitis.ru/v2/updates # необязательно
  force: true                      # true — запрашивать с сайта, false — только кэш API
```

- `updates_uri` можно не указывать — по умолчанию собирается как `ws(s)://<base_uri>/<version>/updates`.
- Если `base_uri` всё ещё содержит `/v1` или `/v2` (старый формат конфига), версия из него понимается автоматически.
- В v2 расписание приходит сгруппированным по неделям (`weeks`), поэтому бот показывает одну неделю за раз с кнопками ⬅️/➡️.
- При `force: true` расписание запрашивается с сайта, а при ошибке бот откатывается на кэш API.
