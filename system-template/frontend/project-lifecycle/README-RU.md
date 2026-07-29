# Интеграция Project Lifecycle

`project-management.mjs` — Web Component раздела
`Проект → Управление проектом`. Он не является отдельным приложением и не
хранит project state в браузере.

Host Agent Control Center:

1. обрабатывает `project-folder-requested` native folder picker;
2. вызывает `component.selectProject(canonicalFolder)`;
3. обрабатывает `lifecycle-api-request` через backend
   `ProjectLifecycleApi`;
4. хранит recent projects только в локальном app storage.

Frontend никогда не передаёт delete list. Apply содержит только `plan_id` и
`plan_sha256`, полученные от Preview.
