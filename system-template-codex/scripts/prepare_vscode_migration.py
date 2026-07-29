"""Deprecated compatibility entrypoint; use prepare_codex_migration.py."""

from prepare_codex_migration import main


if __name__ == '__main__':
    raise SystemExit(main())
