# Подключение экрана «Модели и выполнение»

`model-execution-settings.mjs` — framework-neutral Web Component. Он не запускает
отдельное приложение и не хранит project state в браузере или LocalAppData.

Хост Agent Control Center передаёт адаптер с методами `get(path)` и
`post(path, body)`:

```js
const element = document.querySelector("model-execution-settings");
await element.connect(apiClient);
```

Apply всегда выполняет backend preview и показывает host-событие
`model-execution-preview`. Save отделён от Apply и публикует
`save-profile-requested`; диалог имени профиля остаётся в дизайн-системе
существующего приложения.
