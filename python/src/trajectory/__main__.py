"""Allow running the CLI via ``python -m trajectory``."""

from ._cli import main

raise SystemExit(main())
