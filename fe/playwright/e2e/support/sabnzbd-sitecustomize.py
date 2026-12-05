"""Emit a bounded thread snapshot when a real-client fixture takes unusually long."""

import faulthandler
import sys

print('SAB E2E thread diagnostics enabled', file=sys.stderr, flush=True)
faulthandler.dump_traceback_later(45, repeat=False)
