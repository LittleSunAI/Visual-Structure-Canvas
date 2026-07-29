# Model Execution CLI

Просмотр:

```text
python -B scripts/model_profile.py templates
python -B scripts/model_profile.py profiles --include-builtins
python -B scripts/model_profile.py effective
python -B scripts/model_profile.py effective --task-id TASK-123
```

Preview и Apply:

```text
python -B scripts/model_profile.py preview --input change.json
python -B scripts/model_profile.py apply --plan-id <sha256>
```

Profiles:

```text
python -B scripts/model_profile.py save --input profile.json
python -B scripts/model_profile.py save --input profile.json --replace
python -B scripts/model_profile.py delete --profile-id my-profile
```

Генерация и проверки:

```text
python -B scripts/generate_execution_slots.py --check
python -B scripts/model_execution_self_test.py
python -B scripts/model_execution_migration_test.py
node scripts/model_execution_ui_test.mjs
```

Native workflow-команды перечислены в `CODEX-COMMANDS-RU.md`.

## Project Lifecycle v2

```text
python -B scripts/project_lifecycle.py --action inspect --project <PROJECT>
python -B scripts/install_control_plane.py --preview --project <PROJECT>
python -B scripts/project_lifecycle.py --project <PROJECT> --apply-plan plan.json
python -B scripts/lifecycle_self_test.py
python -B scripts/lifecycle_security_self_test.py
node scripts/project_lifecycle_ui_test.mjs
```

Для cleanup/reset request передаётся typed JSON через `--request-json`.
Frontend никогда не формирует delete list. Baseline создаётся только для exact
planned paths через `scripts/create_task_baseline.py`.
