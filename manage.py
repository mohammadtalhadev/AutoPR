#!/usr/bin/env python
import os
import subprocess
import sys


def main():
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')
    if (
        len(sys.argv) > 1
        and sys.argv[1] == 'runserver'
        and os.environ.get('RUN_MAIN') != 'true'
        and not ({'-h', '--help'} & set(sys.argv))
    ):
        from config.frontend import ensure_frontend_build

        try:
            ensure_frontend_build()
        except (RuntimeError, subprocess.CalledProcessError) as exc:
            print(f"Frontend build failed: {exc}", file=sys.stderr)
            sys.exit(getattr(exc, 'returncode', 1) or 1)
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:
        raise ImportError(
            "Couldn't import Django. Are you sure it's installed and "
            "available on your PYTHONPATH environment variable? Did you "
            "forget to activate a virtual environment?"
        ) from exc
    execute_from_command_line(sys.argv)


if __name__ == '__main__':
    main()
