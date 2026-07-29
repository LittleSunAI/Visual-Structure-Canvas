# Безопасная оптимизация контекста

- `AGENTS.md` содержит только постоянные инварианты.
- Skills раскрываются по необходимости; подробности лежат в `references/`.
- Каждая роль получает отдельный context pack с source anchors.
- Весь SPEC/репозиторий читается только по записанной причине.
- Полные redacted stdout/stderr сохраняются в files; в основной контекст
  попадает компактное summary или ограниченный failure tail.
- Adversarial Reviewer не получает prose первого reviewer.
- Subagents используются для полезной изоляции, а не каждой мелкой операции.
- Tests выполняются в полных временных копиях внутри `artifacts/test-runs/`.

Оптимизация никогда не удаляет required checks, не снижает verification и не
ослабляет final verifier.

