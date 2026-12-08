"""Official Python SDK + CLI for WatchFor — uptime & infrastructure monitoring.

See https://watchfor.io/docs/api for guides and the OpenAPI spec.
"""

from ._version import __version__
from .client import DEFAULT_BASE_URL, ORGANIZATION_HEADER, WatchFor, WatchForError

__all__ = [
    "WatchFor",
    "WatchForError",
    "DEFAULT_BASE_URL",
    "ORGANIZATION_HEADER",
    "__version__",
]
