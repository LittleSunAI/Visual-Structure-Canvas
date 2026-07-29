# TEST AND QUALITY AUDITOR — аудит до миграции

Статус: `CODEX_NATIVE_CHANGES_REQUIRED`. Отдельный read-only audit; tests не
запускались, потому что часть старых suites меняет live project.

## Блокеры

- `system_audit.py --strict` игнорирует флаг и проверяет только старую VS Code
  структуру и Python syntax.
- `TEST-REPORT-RU.md` и `FINAL-AUDIT-RU.md` устарели и содержат утверждения, не
  подтверждённые сценариями.
- `optimization_self_test.py` использует фиксированные live paths `SPEC-990` и
  `TASK-990`, удаляет их и меняет live config/history.
- Ни один suite не запускает полный checks → reviews → `final_verify.py` flow.

## Требуемое покрытие

- Structural: malformed config/agent/skill, duplicates, missing fields,
  запрещённая active legacy dependency.
- Models: Luna→Terra, Terra→Sol, Sol→BLOCKED, weaker observed model rejected.
- Boundaries: `../`, absolute, Windows drive/UNC, symlink/junction.
- Commands/secrets: injection rejected; canary secret не попадает в outputs.
- Migration: missing/tampered backup, changed contract/reference, corrupted
  lock, rollback on injected failure, completed work byte-identical.
- Evidence: changed source/log/manual artifact/screenshot invalidates verdict.
- Reviews: Standard требует Technical, Full требует independent Adversarial,
  wrong role/model/level rejected.
- Positive E2E: Quick, Standard, Full with Terra implementation, Full Sol,
  safe lock migration and rollback/retry.

Все suites должны работать в полной временной копии внутри project root и
доказывать, что source workspace не изменился.

