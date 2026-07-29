from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

from agentlib import ROOT, load_config, write_json


def add(
    items: list[dict],
    cid: str,
    name: str,
    command: str,
    required: bool = True,
    minimum_level: str = 'standard',
) -> None:
    if command and not any(x.get('id') == cid for x in items):
        items.append({
            'id': cid,
            'name': name,
            'command': command,
            'required': required,
            'minimum_level': minimum_level,
            'source': 'auto',
        })


def add_run(items: list[dict], cid: str, command: str) -> None:
    if command and not any(x.get('id') == cid for x in items):
        items.append({'id': cid, 'command': command, 'source': 'auto'})


def package_manager() -> str:
    if (ROOT / 'pnpm-lock.yaml').exists():
        return 'pnpm'
    if (ROOT / 'yarn.lock').exists():
        return 'yarn'
    if (ROOT / 'bun.lock').exists() or (ROOT / 'bun.lockb').exists():
        return 'bun'
    return 'npm'


def run_script(pm: str, name: str) -> str:
    if pm == 'yarn':
        return f'yarn {name}'
    if pm == 'bun':
        return f'bun run {name}'
    return f'{pm} run {name}'


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--inspect-only', action='store_true')
    args = parser.parse_args()
    config = load_config()
    previous = config.get('detected', {}) if isinstance(config.get('detected'), dict) else {}
    old_auto_checks = set(previous.get('generated_check_ids', []))
    old_auto_runs = set(previous.get('generated_run_ids', []))
    checks = [
        x for x in config.get('checks', [])
        if x.get('source') != 'auto' and x.get('id') not in old_auto_checks
    ]
    run_commands = [
        x for x in config.get('run_commands', [])
        if x.get('source') != 'auto' and x.get('id') not in old_auto_runs
    ]
    detected = {}
    project_name = ROOT.name

    package = ROOT / 'package.json'
    if package.exists():
        data = json.loads(package.read_text(encoding='utf-8'))
        project_name = data.get('name') or project_name
        scripts = data.get('scripts', {})
        pm = package_manager()
        detected['javascript_package_manager'] = pm
        script_levels = {
            'lint': 'quick',
            'typecheck': 'quick',
            'test': 'standard',
            'build': 'standard',
        }
        for key, cid in [
            ('lint', 'lint'),
            ('typecheck', 'typecheck'),
            ('test', 'tests'),
            ('build', 'build'),
        ]:
            if key in scripts:
                add(
                    checks,
                    cid,
                    f'{pm} {key}',
                    run_script(pm, key),
                    minimum_level=script_levels[key],
                )
        for key in ('dev', 'start', 'serve', 'preview'):
            if key in scripts:
                add_run(run_commands, key, run_script(pm, key))
                break

    python_markers = [
        ROOT / 'pyproject.toml',
        ROOT / 'setup.py',
        ROOT / 'setup.cfg',
        ROOT / 'requirements.txt',
        ROOT / 'Pipfile',
    ]
    has_python = any(p.exists() for p in python_markers) or any(ROOT.glob('*.py'))
    if has_python:
        detected['python'] = True
        text = '\n'.join(
            p.read_text(encoding='utf-8', errors='ignore')
            for p in python_markers if p.exists()
        )
        if (ROOT / 'pytest.ini').exists() or 'pytest' in text.lower():
            add(
                checks,
                'python-tests',
                'Python tests',
                'python -m pytest',
                minimum_level='standard',
            )
        elif (ROOT / 'tests').exists() and any((ROOT / 'tests').rglob('test_*.py')):
            add(
                checks,
                'python-tests',
                'Python tests',
                'python -m unittest discover -s tests -p "test_*.py"',
                minimum_level='standard',
            )
        for candidate in ('main.py', 'app.py', 'manage.py'):
            if (ROOT / candidate).exists():
                add_run(run_commands, 'python-run', f'python {candidate}')
                break

    if list(ROOT.glob('*.sln')) or list(ROOT.glob('*.csproj')):
        detected['dotnet'] = True
        add(
            checks,
            'dotnet-test',
            '.NET tests',
            'dotnet test',
            minimum_level='standard',
        )
        add(
            checks,
            'dotnet-build',
            '.NET build',
            'dotnet build',
            minimum_level='standard',
        )

    if (ROOT / 'project.godot').exists():
        detected['godot'] = True
        add(
            checks,
            'godot-parse',
            'Godot headless project check',
            'godot --headless --path . --quit',
            minimum_level='quick',
        )
        add_run(run_commands, 'godot-run', 'godot --path .')

    if (ROOT / 'Assets').exists() and (ROOT / 'ProjectSettings').exists():
        detected['unity_project'] = True
        detected['unity_note'] = (
            'Configure the Unity executable plus EditMode/PlayMode test commands '
            'for this machine.'
        )

    # Existing manually configured checks default to standard unless the project
    # owner explicitly marks them quick or full.
    for check in checks:
        if check.get('minimum_level') not in {'quick', 'standard', 'full'}:
            check['minimum_level'] = 'standard'

    detected['generated_check_ids'] = [
        x['id'] for x in checks if x.get('source') == 'auto'
    ]
    detected['generated_run_ids'] = [
        x['id'] for x in run_commands if x.get('source') == 'auto'
    ]
    config['version'] = max(int(config.get('version', 0)), 13)
    config['project_name'] = project_name
    config['checks'] = checks
    config['run_commands'] = run_commands
    config['detected'] = detected
    config['environment'] = {
        'python_command_available': bool(
            shutil.which('python') or shutil.which('py') or shutil.which('python3')
        )
    }
    if args.inspect_only:
        print(json.dumps({
            'project_name': project_name,
            'checks': checks,
            'run_commands': run_commands,
            'detected': detected,
            'writes': [],
        }, ensure_ascii=False, indent=2))
        return 0
    write_json(ROOT / 'agent-system.config.json', config)

    print(
        f'Detected {len(checks)} checks and {len(run_commands)} run commands '
        f'for {project_name}.'
    )
    for check in checks:
        print(
            f"- check {check['id']}: {check['command']} "
            f"[{check.get('minimum_level', 'standard')}] "
            f"({check.get('source', 'manual')})"
        )
    for command in run_commands:
        print(
            f"- run {command['id']}: {command['command']} "
            f"({command.get('source', 'manual')})"
        )
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
