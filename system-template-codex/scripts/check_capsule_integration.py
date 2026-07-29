from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CONTRACT_PATH = ROOT / "capsule-app.integration.json"
CONTEXT_PATH = ROOT / "CAPSULE-APP-CODEX-CONTEXT-RU.md"
README_PATH = ROOT / "README-RU.md"


def fail(errors: list[str], message: str) -> None:
    errors.append(message)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Проверяет контракт интеграции Visual Structure Canvas и Codex."
    )
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()
    errors: list[str] = []

    if not CONTRACT_PATH.is_file():
        fail(errors, "Не найден capsule-app.integration.json")
        config: dict[str, object] = {}
    else:
        try:
            config = json.loads(CONTRACT_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            fail(errors, f"Некорректный JSON контракта: {exc}")
            config = {}

    if config.get("schema_version") != 1:
        fail(errors, "schema_version должен быть равен 1")
    if config.get("integration_id") != "visual-structure-canvas":
        fail(errors, "Неверный integration_id")

    layout = config.get("project_layout")
    if not isinstance(layout, dict):
        fail(errors, "Не задан project_layout")
        layout = {}
    expected_layout = {
        "memory_system_folder": "Система памяти и управления",
        "capsules_folder": "capsules",
        "capsule_documents_folder": "capsules/documents",
        "capsule_index_file": "capsules/project.json",
    }
    for key, expected in expected_layout.items():
        if layout.get(key) != expected:
            fail(errors, f"{key} должен быть равен {expected!r}")

    initialization = config.get("initialization")
    if not isinstance(initialization, dict):
        fail(errors, "Не задан initialization")
        initialization = {}
    expected_initialization = {
        "install_memory_system": "copy-missing",
        "preserve_existing_memory_system": True,
        "create_capsules_folder": True,
        "create_capsule_documents_folder": True,
        "create_capsule_index_file": False,
        "create_capsule_files": False,
        "import_capsules_from_project_files": False,
    }
    for key, expected in expected_initialization.items():
        if initialization.get(key) != expected:
            fail(errors, f"initialization.{key} должен быть равен {expected!r}")

    codex = config.get("codex")
    if not isinstance(codex, dict):
        fail(errors, "Не задан блок codex")
        codex = {}
    if codex.get("execution") != "internal-to-visual-structure-canvas":
        fail(errors, "Codex должен работать внутри Visual Structure Canvas")
    if codex.get("nested_system_context") != "explicit_prompt":
        fail(errors, "Вложенный контекст системы должен передаваться явно")

    task_modes = config.get("task_modes")
    if not isinstance(task_modes, dict):
        fail(errors, "Не заданы режимы задач")
        task_modes = {}
    simple = task_modes.get("simple") if isinstance(task_modes, dict) else None
    complex_task = task_modes.get("complex") if isinstance(task_modes, dict) else None
    if not isinstance(simple, dict) or simple.get("requires_full_workflow") is not False:
        fail(errors, "Лёгкая задача не должна требовать полный workflow")
    if not isinstance(complex_task, dict) or complex_task.get("requires_full_workflow") is not True:
        fail(errors, "Сложная задача должна требовать полный workflow")

    for required_path in (CONTEXT_PATH, README_PATH):
        if not required_path.is_file():
            fail(errors, f"Не найден обязательный файл {required_path.name}")

    if args.strict and CONTEXT_PATH.is_file() and README_PATH.is_file():
        context = CONTEXT_PATH.read_text(encoding="utf-8")
        readme = README_PATH.read_text(encoding="utf-8")
        for phrase in ("Не создавай капсулы автоматически", "Лёгкая задача", "Сложная задача"):
            if phrase not in context:
                fail(errors, f"В контексте отсутствует правило: {phrase}")
        for phrase in ("Интеграция с приложением капсул", "capsule-app.integration.json"):
            if phrase not in readme:
                fail(errors, f"В README отсутствует раздел или ссылка: {phrase}")

    if errors:
        print("CAPSULE_INTEGRATION_CHECK_FAILED", file=sys.stderr)
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1

    print("CAPSULE_INTEGRATION_CHECK_PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
