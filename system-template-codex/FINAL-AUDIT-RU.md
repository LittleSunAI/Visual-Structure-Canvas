# Финальный аудит 2.1.0-codex

Модель исполнения и Project Lifecycle внедрены project-local и не меняют
глобальную конфигурацию Codex. Отчёты:
`docs/model-policy/MODEL-EXECUTION-FINAL-REPORT.md` и
`docs/project-lifecycle/PROJECT-LIFECYCLE-FINAL-REPORT.md`.

Проверяются точные матрицы Simple/Ordinary/Complex, Custom-профили, 15 ролевых
контрактов, 36 generated execution slots, Preview/Apply, приоритеты scope,
upward-only escalation, `current-chat-only`, миграция/rollback, runtime
provenance, полный workflow, security negatives и package layout.

`current-chat-only` намеренно записывает `receiver_id` и фактически наблюдённую
модель как `null`, если runtime не предоставил метаданные. В `agent-routing`
requested route не выдаётся за observed runtime: отсутствие реального receiver
или model metadata блокирует финальный verdict fail-closed.

Интеграционный UI поставляется как Web Component с host API adapter. В этом
репозитории нет исходников самого Agent Control Center, поэтому проверены
компонент, store и API-контракт, но не произведён визуальный smoke внутри
реального host-приложения. Реальный CLI probe также зависит от внешней
авторизации. Эти ограничения явно отражены в финальном отчёте и не заменены
симуляцией.
