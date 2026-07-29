from __future__ import annotations

import json
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
NAME_RE = re.compile(r'^[a-z0-9-]{1,64}$')


def metadata(path: Path) -> tuple[dict[str, str], str]:
    text = path.read_text(encoding='utf-8')
    if not text.startswith('---\n'):
        raise ValueError('missing opening delimiter')
    end = text.find('\n---\n', 4)
    if end < 0:
        raise ValueError('missing closing delimiter')
    fields = {}
    for line in text[4:end].splitlines():
        if not line.strip():
            continue
        if ':' not in line:
            raise ValueError(f'invalid frontmatter line: {line}')
        key, value = line.split(':', 1)
        key = key.strip()
        raw = value.strip()
        if key in fields:
            raise ValueError(f'duplicate frontmatter key: {key}')
        if raw.startswith('"'):
            try:
                parsed = json.loads(raw)
            except Exception as exc:
                raise ValueError(f'invalid quoted YAML scalar: {raw}') from exc
            if not isinstance(parsed, str):
                raise ValueError('frontmatter values must be strings')
            raw = parsed
        elif raw.startswith("'"):
            if len(raw) < 2 or not raw.endswith("'"):
                raise ValueError(f'unmatched quote in frontmatter: {raw}')
            raw = raw[1:-1].replace("''", "'")
        elif '"' in raw or "'" in raw:
            raise ValueError(f'unmatched quote in frontmatter: {raw}')
        fields[key] = raw
    return fields, text[end + 5:]


def ui_metadata(path: Path) -> dict[str, str]:
    lines = path.read_text(encoding='utf-8').splitlines()
    if not lines or lines[0].strip() != 'interface:':
        raise ValueError('openai.yaml must contain one interface mapping')
    fields: dict[str, str] = {}
    for line in lines[1:]:
        if not line.strip():
            continue
        match = re.fullmatch(r'  ([a-z_]+):\s*"([^"\r\n]+)"', line)
        if not match:
            raise ValueError(f'invalid openai.yaml line: {line}')
        key, value = match.groups()
        if key in fields:
            raise ValueError(f'duplicate openai.yaml key: {key}')
        fields[key] = value
    required = {'display_name', 'short_description', 'default_prompt'}
    if set(fields) != required:
        raise ValueError('openai.yaml interface fields do not match schema')
    return fields


def main() -> int:
    errors = []
    names = set()
    paths = sorted((ROOT / '.agents/skills').glob('*/SKILL.md'))
    for path in paths:
        rel = path.relative_to(ROOT).as_posix()
        try:
            fields, body = metadata(path)
            if set(fields) != {'name', 'description'}:
                errors.append(f'{rel}: frontmatter must contain only name/description')
            name = fields.get('name', '')
            if not NAME_RE.fullmatch(name):
                errors.append(f'{rel}: invalid skill name')
            if name != path.parent.name:
                errors.append(f'{rel}: folder/name mismatch')
            if name in names:
                errors.append(f'{rel}: duplicate skill name {name}')
            names.add(name)
            if len(fields.get('description', '').strip()) < 40:
                errors.append(f'{rel}: description is too vague')
            if not body.strip() or 'TODO' in body:
                errors.append(f'{rel}: body is empty or contains TODO')
            if name != 'agent-dev-help':
                reference = path.parent / 'references/workflow.md'
                if not reference.is_file():
                    errors.append(f'{rel}: references/workflow.md is missing')
                if 'references/workflow.md' not in body:
                    errors.append(f'{rel}: workflow reference is not linked')
            ui = path.parent / 'agents/openai.yaml'
            if not ui.exists():
                errors.append(f'{rel}: agents/openai.yaml is missing')
            else:
                ui_fields = ui_metadata(ui)
                if f'${name}' not in ui_fields['default_prompt']:
                    errors.append(
                        f'{rel}: default prompt does not mention ${name}'
                    )
        except Exception as exc:
            errors.append(f'{rel}: {exc}')
    payload = {
        'verdict': 'PASSED' if not errors else 'FAILED',
        'skills': len(paths),
        'unique_names': len(names),
        'errors': errors,
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == '__main__':
    raise SystemExit(main())
