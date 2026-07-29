# SECURITY AND MIGRATION AUDITOR — аудит до миграции

Статус: `CODEX_NATIVE_CHANGES_REQUIRED`. Аудит выполнен только на чтение.

## Critical

- Большинство write-capable scripts принимает произвольные TASK/SPEC paths и
  может писать за пределами project root.
- Symlink/Windows junction escape не проверяется единообразно; recursive cleanup
  может пройти через reparse point.
- `run_checks.py` выполняет contract/config commands через `shell=True`, что
  допускает shell injection.

## High

- Миграция не транзакционна; partial failure не выполняет automatic rollback.
- Cleanup не требует verified backup и плана, связанного digest.
- stdout/stderr и произвольные review/manual fields могут сохранить secrets.
- `protected_paths` декларативны и не являются write boundary.
- Manual artifacts и сохранённые log files не перепроверяются по hash в final
  verifier; stale final verdict может отображаться как текущий.
- Lock-embedded paths не проходят строгую schema/path/hash validation.

## Обязательные меры

1. Central root/active TASK/SPEC resolver с запретом absolute, `..`, drive/UNC,
   ADS, symlink и junction escape.
2. `shell=False`, argv parsing и отклонение shell metacharacters/wrappers.
3. Atomic JSON writes, verified backup manifest и apply-plan digest.
4. Central secret redaction до записи logs/receipts/reports.
5. Hash manual artifacts и stored logs; перепроверять в final verifier.
6. Negative tests для traversal, junction, injection, corrupted locks, stale
   evidence, backup tampering и partial rollback.

