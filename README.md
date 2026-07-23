# Visual Structure Canvas

Универсальный визуальный конструктор структур, капсул, файлов и связей на Electron.

## Запуск для разработки

1. Установите [Node.js](https://nodejs.org/).
2. В папке проекта выполните:

   ```powershell
   npm install
   npm start
   ```

После `npm install` можно также открыть `Запустить приложение.cmd`.

## Сборка Windows-приложения

```powershell
npm run dist
```

Готовый файл появится в папке `dist`. Его лучше публиковать в GitHub Releases, а не добавлять в исходный код репозитория.

## Что хранится в репозитории

Исходный код, `package.json` и `package-lock.json`. Папка `node_modules`, готовые `.exe`, архивы и пользовательские проекты игнорируются через `.gitignore`.
